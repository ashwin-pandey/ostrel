import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ManifestSchema,
  MangaPageSchema,
  NovelChapterContentSchema,
  FilterDefSchema,
  PageSchema,
  SChapterSchema,
  SMangaSchema,
  type SManga,
  SettingDefSchema,
  type Manifest,
} from '@ostrel/shared';
import {
  checkStorageKey,
  checkStorageValue,
  createCryptoHost,
  createLogHost,
  hostMatches,
  MAX_STORAGE_BYTES,
  parseStrictUrl,
  storageEntryBytes,
  STORAGE_QUOTA_MESSAGE,
  type LogLine,
} from '@ostrel/core';
import { createRunner, type HostApi, type Runner } from '@ostrel/source-runtime';
import { spawnNodeWorker } from '@ostrel/source-runtime/src/testing/node-worker';
import { z } from 'zod';
import { CliError } from './errors';
import { stageSource } from './source-dir';

export type MethodResult = { method: string; status: 'ok' | 'failed' | 'skipped'; detail?: string; /** What the source logged during a failed method (`level: message`). */ log?: string[] };
export type TestReport = { ok: boolean; results: MethodResult[] };

type Recording = { method?: string; url: string; status?: number; headers?: Record<string, string>; body?: string; json?: unknown };

const NO_METHOD = /source has no method/;

function loadRecordings(srcDir: string): Recording[] {
  const file = join(srcDir, 'fixtures', 'http.json');
  if (!existsSync(file)) return [];
  try {
    const list: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) throw new Error('not a list');
    return list as Recording[];
  } catch (e) {
    throw new CliError(`fixtures/http.json is not a valid list of recordings: ${String(e)}`);
  }
}

/**
 * The host API for one call of a test run: recorded responses only, never the network; `crypto` and `log` exactly as
 * the app builds them; `storage` in memory (kept for the whole run, like the app keeps it between calls) when the
 * manifest asks for it; the manifest's domains matched the way the app matches them. It enforces the shapes, not the
 * runtime limits (no budget, rate, redirects, body caps or cookies).
 */
function recordedHost(manifest: Manifest, recordings: Recording[], store: Map<string, string>, onLog: (line: LogLine) => void): HostApi {
  const host: HostApi = { crypto: createCryptoHost(), log: createLogHost(onLog) };
  if (manifest.permissions.includes('net')) {
    host.http = {
      request: (_ctx, req: { url?: unknown; method?: unknown }) => {
        const url = typeof req?.url === 'string' ? req.url : '';
        const method = typeof req?.method === 'string' ? req.method : 'GET';
        let hostname: string;
        try {
          hostname = parseStrictUrl(url).host; // the app's own parser: https, port 443, no credentials, a real domain name
        } catch (e) {
          throw new Error(e instanceof Error ? e.message : `not a valid https address: ${url}`, { cause: e });
        }
        if (!hostMatches(hostname, manifest.domains)) throw new Error(`${hostname} is not in the manifest domains (${manifest.domains.join(', ')})`);
        const hit = recordings.find((r) => r.url === url && (r.method ?? 'GET') === method);
        if (!hit) throw new Error(`no recorded response for ${method} ${url}; add it to fixtures/http.json`);
        const body = hit.json !== undefined ? JSON.stringify(hit.json) : (hit.body ?? '');
        return { status: hit.status ?? 200, headers: hit.headers ?? {}, body, url };
      },
    };
  }
  if (manifest.permissions.includes('storage')) {
    host.storage = {
      get: (_ctx, key: unknown) => store.get(checkStorageKey(key)) ?? null,
      set: (_ctx, key: unknown, value: unknown) => {
        const k = checkStorageKey(key);
        const v = checkStorageValue(value);
        let others = 0;
        for (const [ek, ev] of store) if (ek !== k) others += storageEntryBytes(ek, ev);
        if (others + storageEntryBytes(k, v) > MAX_STORAGE_BYTES) throw new Error(STORAGE_QUOTA_MESSAGE);
        store.set(k, v);
        return null;
      },
      remove: (_ctx, key: unknown) => {
        store.delete(checkStorageKey(key));
        return null;
      },
    };
  }
  return host;
}

/** Globals a source might expect from a browser or Node, and what to use in the sandbox instead. */
const UNAVAILABLE: Record<string, string> = {
  fetch: 'use http.request (needs the net permission)',
  XMLHttpRequest: 'use http.request (needs the net permission)',
  setTimeout: 'there are no timers: await the host calls instead',
  setInterval: 'there are no timers: await the host calls instead',
  window: 'there is no browser: parse markup with html.parse',
  document: 'there is no DOM: parse markup with html.parse',
  require: 'bundle what you need into index.js; Node modules do not exist',
  process: 'there is no Node here',
  Buffer: 'use crypto.base64Encode and crypto.base64Decode for text',
  localStorage: 'use storage (needs the storage permission)',
  WebAssembly: 'running other code is not allowed',
};

/** Turns the sandbox's bare "'x' is not defined" into a message that says what is available and what to do. */
function explainUnavailable(message: string, permissions: readonly string[]): string | null {
  const name = /^'?([A-Za-z_$][\w$]*)'? is not defined/.exec(message.replace(/^ReferenceError:\s*/, ''))?.[1];
  if (!name) return null;
  if (name === 'http' && !permissions.includes('net')) return `"http" is not available: the manifest needs the net permission (and the domains it may contact)`;
  if (name === 'storage' && !permissions.includes('storage')) return `"storage" is not available: the manifest needs the storage permission`;
  const hint = UNAVAILABLE[name];
  if (hint) return `"${name}" is not available in the sandbox: ${hint}`;
  return `"${name}" is not defined. The sandbox provides only http (net permission), html, crypto, storage (storage permission), log and the language built-ins`;
}

function describeIssues(e: unknown): string {
  if (e instanceof z.ZodError) return e.issues.map((i) => `${i.path.join('.') || '(result)'}: ${i.message}`).join('; ');
  return e instanceof Error ? e.message : String(e);
}

/**
 * Bundles the source in `srcDir` and runs its methods in the real sandbox against the recorded responses in
 * `fixtures/http.json`. Each result is validated with the same schemas the app uses.
 */
export async function testSource(srcDir: string, opts: { runner?: Runner } = {}): Promise<TestReport> {
  let manifest: Manifest;
  try {
    manifest = ManifestSchema.parse(JSON.parse(readFileSync(join(srcDir, 'manifest.json'), 'utf8')));
  } catch (e) {
    throw new CliError(`manifest.json is invalid: ${describeIssues(e)}`);
  }
  const staged = await stageSource(srcDir);
  const code = readFileSync(join(staged.dir, 'index.js'), 'utf8');
  staged.cleanup();

  const runner = opts.runner ?? createRunner(() => spawnNodeWorker(), { watchdogMs: 15_000 });
  const recordings = loadRecordings(srcDir);
  const store = new Map<string, string>();
  const results: MethodResult[] = [];

  async function call<T>(method: string, args: unknown[], schema: z.ZodType<T>, optional = false): Promise<T | undefined> {
    const logs: string[] = [];
    const host = recordedHost(manifest, recordings, store, (l) => logs.push(`${l.level}: ${l.message}`)); // a fresh host per call: the log budget is per call
    try {
      const raw = await runner.call({ code, sourceKey: manifest.sources[0]?.key, method, args, host } as Parameters<Runner['call']>[0]);
      const value = schema.parse(raw);
      results.push({ method, status: 'ok' });
      return value;
    } catch (e) {
      if (optional && e instanceof Error && NO_METHOD.test(e.message)) results.push({ method, status: 'skipped', detail: 'not implemented' });
      else results.push({ method, status: 'failed', detail: (e instanceof Error && explainUnavailable(e.message, manifest.permissions)) || describeIssues(e), ...(logs.length > 0 ? { log: logs } : {}) });
      return undefined;
    }
  }

  try {
    const popular = await call('getPopular', [1], MangaPageSchema);
    await call('getLatest', [1], MangaPageSchema, true);
    await call('search', [1, '', {}], MangaPageSchema);
    await call('getFilters', [], z.array(FilterDefSchema), true);
    await call('settings', [], z.array(SettingDefSchema), true);

    const first: SManga | undefined = popular?.items[0];
    if (!first) {
      for (const m of ['getMangaDetails', 'getChapters', manifest.contentType === 'novel' ? 'getNovelChapter' : 'getPages']) {
        results.push({ method: m, status: 'skipped', detail: 'getPopular returned no series to continue with' });
      }
    } else {
      await call('getMangaDetails', [first], SMangaSchema);
      const chapters = await call('getChapters', [first], z.array(SChapterSchema));
      const chapter = chapters?.[0];
      const chapterMethod = manifest.contentType === 'novel' ? 'getNovelChapter' : 'getPages';
      if (!chapter) results.push({ method: chapterMethod, status: 'skipped', detail: 'getChapters returned no chapter to continue with' });
      else if (manifest.contentType === 'novel') await call('getNovelChapter', [chapter], NovelChapterContentSchema);
      else await call('getPages', [chapter], z.array(PageSchema));
      await call('getMangaUrl', [first], z.string().startsWith('https://'), true);
      if (chapter) await call('getChapterUrl', [chapter], z.string().startsWith('https://'), true);
    }
  } finally {
    if (!opts.runner) runner.dispose();
  }
  return { ok: results.every((r) => r.status !== 'failed'), results };
}

export function formatReport(report: TestReport): string[] {
  const mark = { ok: 'ok     ', failed: 'FAILED ', skipped: 'skipped' } as const;
  const lines = report.results.flatMap((r) => [`${mark[r.status]} ${r.method}${r.detail ? `  ${r.detail}` : ''}`, ...(r.log ?? []).map((l) => `          log ${l.length > 300 ? `${l.slice(0, 300)}…` : l}`)]);
  return [...lines, report.ok ? 'all methods ok' : 'some methods failed'];
}
