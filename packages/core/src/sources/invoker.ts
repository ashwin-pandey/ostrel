import { FilterDefSchema, HttpOrHttpsUrlSchema, MangaPageJvmSchema, MangaPageSchema, NovelChapterContentSchema, PageJvmSchema, PageSchema, SChapterSchema, SMangaJvmSchema, SMangaSchema, SettingDefSchema, type SManga, type SourceBackend } from '@ostrel/shared';
import { SandboxError, SandboxMemory, SandboxTimeout, type Runner } from '@ostrel/source-runtime';
import type { SourceHealth, SourceInfo, SourceMethod, SourceService } from '../core-api';
import type { SourcePkgRow } from '../db/schema';
import { createCallBudget, DEFAULT_BUDGET, JVM_BUDGET, type CallBudget } from '../net/budget';
import type { GatewayError } from '../net/errors';
import { createGateway, type Gateway } from '../net/gateway';
import type { Ports } from '../ports';
import { needsRestart, NoRunnerError, RESTART_NEEDED_CODE, RESTART_NEEDED_MESSAGE, RepoKeyChangedError, SourceDisabledError, SourceError, SourceNotFoundError, SourceResultError, WrongContentTypeError } from './errors';
import type { CallRegistry } from './call-registry';
import { createHostApi, type LogLine } from './host-api';
import type { JvmBridge } from './jvm-bridge';
import type { SourceRefusalCode } from './errors';
import { JvmBusyError, MAX_JVM_CALL_MS } from './jvm-runner';

/** The calls into an Android extension that may page through a whole list (a series' chapter list, a chapter's pages): they get the longest time a call may have. */
const JVM_LONG_METHODS: ReadonlySet<string> = new Set(['getChapters', 'getPages']);
import type { SettingValue } from '../core-api';
import { toSourcePkg } from './rows';

export type InvokerOptions = {
  runner?: Runner;
  /** Runs packages whose backend is `jvm` (Android extensions). Without it such a source fails with NoRunnerError. */
  jvmRunner?: Runner;
  /** Lets the JVM's network requests find the call (budget, abort) they belong to. Needed with `jvmRunner`. */
  jvmBridge?: JvmBridge;
  /**
   * Android extensions only: the stored preferences of a source and an identifier that changes with every JVM launch. The first
   * call of a launch sends the stored values to the extension (it may not keep them itself); a failing push never fails the call.
   */
  jvmPrefs?: { launchKey(): Promise<string>; values(sourceId: number): Promise<[string, SettingValue][]> };
  /** Source calls running at once across all sources (default 4). The runner has its own worker limit; the lower one wins. */
  maxConcurrentCalls?: number;
  gateway?: Gateway;
  /** Where queued and running calls are registered so that revoke, disable and uninstall can cancel them (S1-09). */
  calls?: CallRegistry;
};

const DAY_MS = 24 * 3_600_000;
const MAX_ITEMS = { page: 500, chapters: 10_000, pages: 2_000, filters: 100, settings: 100 } as const;

type Row = SourcePkgRow & { key_changed: number; source_id: number; source_key: string; source_name: string; source_lang: string; source_home_url: string | null; source_message: string | null; source_pinned: number };

/** Item-by-item validation: the valid items are kept in `partial`, anything else is dropped and counted. */
type ItemSchema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

const HttpsOnly = { safeParse: (v: string) => ({ success: v.length <= 2048 && v.startsWith('https://') }) };

function validateList<T>(value: unknown, schema: ItemSchema<T>, max: number, label: string): T[] {
  if (!Array.isArray(value)) throw new SourceResultError(`${label} is not a list`);
  const good: T[] = [];
  let dropped = Math.max(0, value.length - max);
  for (const item of value.slice(0, max)) {
    const parsed = schema.safeParse(item);
    if (parsed.success) good.push(parsed.data);
    else dropped++;
  }
  if (dropped > 0) throw new SourceResultError(`${dropped} of ${value.length} ${label} were invalid and dropped`, good, dropped);
  return good;
}

/** Android extensions group filters; the app's FilterDef has no groups, so a group becomes a header followed by its items. */
function flattenFilterGroups(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.flatMap((f: unknown) => {
    const g = f as { type?: unknown; label?: unknown; items?: unknown } | null;
    if (g && typeof g === 'object' && g.type === 'group' && Array.isArray(g.items)) return [{ type: 'header', label: g.label }, ...g.items];
    return [f];
  });
}

function validateResult(method: SourceMethod, value: unknown, backend: SourceBackend = 'js'): unknown {
  const jvm = backend === 'jvm';
  const MangaSchema = jvm ? SMangaJvmSchema : SMangaSchema;
  switch (method) {
    case 'getPopular':
    case 'getLatest':
    case 'search': {
      if (typeof value !== 'object' || value === null || typeof (value as { hasNext?: unknown }).hasNext !== 'boolean') throw new SourceResultError('the result is not a page of titles');
      const items = validateList((value as { items?: unknown }).items, MangaSchema, MAX_ITEMS.page, 'titles');
      return (jvm ? MangaPageJvmSchema : MangaPageSchema).parse({ items, hasNext: (value as { hasNext: boolean }).hasNext });
    }
    case 'getChapters':
      return validateList(value, SChapterSchema, MAX_ITEMS.chapters, 'chapters');
    case 'getPages':
      return validateList(value, jvm ? PageJvmSchema : PageSchema, MAX_ITEMS.pages, 'pages');
    case 'getFilters':
      return validateList(jvm ? flattenFilterGroups(value) : value, FilterDefSchema, MAX_ITEMS.filters, 'filters');
    case 'settings':
      return validateList(value, SettingDefSchema, MAX_ITEMS.settings, 'settings');
    case 'getMangaDetails': {
      const parsed = MangaSchema.safeParse(value);
      if (!parsed.success) throw new SourceResultError('the result is not a valid title');
      return parsed.data;
    }
    case 'getMangaUrl':
    case 'getChapterUrl':
    case 'getImageUrl': {
      // Same rule as the https url fields in the shared schemas (not exported there): a string up to 2048 characters.
      if (typeof value !== 'string' || !(jvm ? HttpOrHttpsUrlSchema : HttpsOnly).safeParse(value).success) throw new SourceResultError(`${method} did not return ${jvm ? 'an http or https' : 'an https'} address`);
      return value;
    }
    case 'setPreference':
      return null; // nothing comes back; the call only has to succeed
    case 'getNovelChapter': {
      const parsed = NovelChapterContentSchema.safeParse(value);
      if (!parsed.success) throw new SourceResultError('the result is not a valid novel chapter');
      return parsed.data;
    }
  }
}

function createSemaphore(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    /** Waits for a slot. If `signal` aborts while waiting, the wait ends with SourceDisabledError and no slot is taken. */
    async acquire(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) throw new SourceDisabledError();
      if (active >= limit) {
        await new Promise<void>((resolve, reject) => {
          const entry = () => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          };
          const onAbort = () => {
            const i = waiting.indexOf(entry);
            if (i < 0) return; // the slot was handed over already; the caller checks the signal afterwards
            waiting.splice(i, 1);
            reject(new SourceDisabledError());
          };
          waiting.push(entry);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      } else active++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const next = waiting.shift();
        if (next) next();
        else active--;
      };
    },
  };
}

export function createInvoker(ports: Ports, options: InvokerOptions = {}): Pick<SourceService, 'invoke' | 'getMangaUpdate' | 'health'> {
  const { db, files, clock } = ports;
  const gateway = options.gateway ?? createGateway(ports);
  const slots = createSemaphore(Math.max(1, options.maxConcurrentCalls ?? 4));
  /** Sources whose preferences were sent in the current launch (value: the launch key). */
  const pushedIn = new Map<number, string>();

  /** Counts one failure: restarts the 24 h period when it is stale or lies in the future (clock moved back). */
  async function recordError(pkgRowId: number, message: string): Promise<void> {
    const now = clock.now().getTime();
    await db.transaction(async (tx) => {
      const windowKey = `error_window:${pkgRowId}`;
      const start = Number((await tx.query<{ value: string }>('SELECT value FROM app_setting WHERE key = ?', [windowKey]))[0]?.value);
      const fresh = !Number.isFinite(start) || start > now || now - start > DAY_MS;
      const upsert = 'INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
      if (fresh) {
        await tx.exec(upsert, [windowKey, String(now)]);
        await tx.exec('UPDATE source_pkg SET error_count_24h = 1 WHERE id = ?', [pkgRowId]);
      } else {
        await tx.exec('UPDATE source_pkg SET error_count_24h = error_count_24h + 1 WHERE id = ?', [pkgRowId]);
      }
      await tx.exec(upsert, [`last_error:${pkgRowId}`, JSON.stringify({ message: message.slice(0, 500), at: now })]);
    });
  }

  const REFUSAL_NOTES: Record<SourceRefusalCode, string> = {
    BLOCKED_PRIVATE: 'A request of this extension to a private network address was refused by the app.',
    BLOCKED_STRICT: 'A request of this extension to a host outside its allowed list was refused by the app (strict mode).',
    INSECURE_ADDRESS: 'A request of this extension over plain http was refused: this device cannot make it.',
    DOWNGRADE: 'A request of this extension was refused because it was redirected to an unencrypted address.',
  };
  /** Writes the refusal as the package's last error without counting it. */
  async function noteRefusal(pkgRowId: number, why: SourceRefusalCode): Promise<void> {
    const at = clock.now().getTime();
    await db.exec('INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [`last_error:${pkgRowId}`, JSON.stringify({ message: REFUSAL_NOTES[why], at })]);
  }

  async function load(sourceId: number): Promise<Row> {
    const [row] = await db.query<Row>(
      `SELECT p.*, s.id AS source_id, s.key AS source_key, s.name AS source_name, s.lang AS source_lang,
              s.home_url AS source_home_url, s.message AS source_message, s.pinned AS source_pinned,
              COALESCE(r.key_changed, 0) AS key_changed
       FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id LEFT JOIN repo r ON r.id = p.repo_id WHERE s.id = ?`,
      [sourceId],
    );
    if (!row) throw new SourceNotFoundError(sourceId);
    return row;
  }

  /** Throws when the source may not run: disabled, untrusted, or its repository's key changed. */
  function ensureUsable(row: Row): void {
    if (row.enabled !== 1 || row.trusted_at === null) throw new SourceDisabledError();
    if (row.key_changed === 1) throw new RepoKeyChangedError();
  }

  async function invoke<T>(sourceId: number, method: SourceMethod, args: unknown[]): Promise<T> {
    const controller = new AbortController();
    let untrack: (() => void) | undefined;
    try {
      return await invokeTracked<T>(sourceId, method, args, controller, (pkgRowId) => {
        untrack = options.calls?.track(pkgRowId, controller);
      });
    } finally {
      untrack?.();
    }
  }

  async function invokeTracked<T>(sourceId: number, method: SourceMethod, args: unknown[], controller: AbortController, track: (pkgRowId: number) => void): Promise<T> {
    if (!options.runner && !options.jvmRunner) throw new NoRunnerError();
    const row = await load(sourceId);
    const backend: SourceBackend = row.backend === 'jvm' ? 'jvm' : 'js';
    const runner = backend === 'jvm' ? options.jvmRunner : options.runner;
    if (!runner) throw new NoRunnerError();
    const pkg = toSourcePkg(row);
    ensureUsable(row);
    track(pkg.id); // from here on revoke, disable and uninstall cancel this call, queued or running
    if ((method === 'getPages' && pkg.contentType !== 'manga') || (method === 'getNovelChapter' && pkg.contentType !== 'novel')) throw new WrongContentTypeError(method, pkg.contentType);

    let code = '';
    if (backend === 'js') try {
      code = new TextDecoder().decode(await files.read(`sources/${pkg.signingKey}/${pkg.pkgId}/${pkg.version}/index.js`));
    } catch (e) {
      throw new SourceError('the package files are missing; reinstall the source', { code: 'PACKAGE_MISSING', cause: e });
    }

    const source: SourceInfo = {
      id: row.source_id, pkgRowId: pkg.id, key: row.source_key, name: row.source_name, lang: row.source_lang, homeUrl: row.source_home_url,
      message: row.source_message, pinned: row.source_pinned === 1, contentType: pkg.contentType, contentWarning: pkg.contentWarning, enabled: true, ...(backend === 'jvm' ? { backend } : {}),
    };
    const logs: string[] = [];
    const log = (l: LogLine) => logs.push(`${l.level}: ${l.message}`);
    const inner: CallBudget = createCallBudget(backend === 'jvm' ? JVM_BUDGET : DEFAULT_BUDGET);
    const state: { breach?: string } = {};
    const noteBreach = (e: unknown) => {
      if ((e as GatewayError | undefined)?.name === 'GatewayError' && String((e as GatewayError).code).startsWith('BUDGET_')) state.breach ??= (e as GatewayError).code;
      throw e;
    };
    const budget: CallBudget = {
      chargeRequest: () => {
        try {
          inner.chargeRequest();
        } catch (e) {
          noteBreach(e);
        }
      },
      chargeBytes: (n) => {
        try {
          inner.chargeBytes(n);
        } catch (e) {
          noteBreach(e);
        }
      },
    };
    const host = createHostApi({ gateway, db, source, pkg, budget, log });

    const release = await slots.acquire(controller.signal);
    let raw: unknown;
    let refusal: SourceRefusalCode | undefined; // why the app refused a request of this JVM call, if it did
    try {
      // The state may have changed while this call waited for a slot (or while the files were read).
      ensureUsable(await load(sourceId));
      if (controller.signal.aborted) throw new SourceDisabledError();
      if (backend === 'jvm') {
        // The JVM's requests name the call by id; the bridge answers them with this call's budget and abort signal.
        const callId = globalThis.crypto.randomUUID();
        const unregister = options.jvmBridge?.register(callId, { sourceId, budget, signal: controller.signal });
        try {
          if (method !== 'setPreference' && options.jvmPrefs) {
            const launch = await options.jvmPrefs.launchKey().catch(() => 'unknown');
            if (pushedIn.get(sourceId) !== launch) {
              pushedIn.set(sourceId, launch);
              for (const [key, value] of await options.jvmPrefs.values(sourceId).catch(() => [])) {
                await runner.call({ kind: 'jvm', pkg: pkg.pkgId, callId, sourceKey: source.key, method: 'setPreference', args: [key, value], signal: controller.signal }).catch(() => undefined);
              }
            }
          }
          raw = await runner.call({ kind: 'jvm', pkg: pkg.pkgId, callId, sourceKey: source.key, method, args, signal: controller.signal, ...(JVM_LONG_METHODS.has(method) ? { budgetMs: MAX_JVM_CALL_MS } : {}) });
        } finally {
          unregister?.();
          refusal = options.jvmBridge?.takeRefusal(callId); // always read, so the record never outlives the call
        }
      } else raw = await runner.call({ code, sourceKey: source.key, method, args, host, signal: controller.signal });
    } catch (e) {
      // Cancelled by revoke, disable or uninstall: not a fault of the source, so nothing is counted against it.
      if (controller.signal.aborted) throw new SourceDisabledError();
      if (e instanceof SourceDisabledError || e instanceof RepoKeyChangedError || e instanceof SourceNotFoundError) throw e;
      const message = e instanceof Error ? e.message : String(e);
      // An optional method the source never defined is not a fault of the source: no error is counted for it.
      if (!state.breach && e instanceof SandboxError && !(e instanceof SandboxTimeout) && !(e instanceof SandboxMemory) && /source has no method/.test(message)) {
        throw new SourceError(message, { code: 'NO_METHOD', causeName: e.name, logs, cause: e });
      }
      // The runtime was stopped or lost: the app has to be reopened. Not the extension's fault, so nothing is counted against it.
      if (needsRestart(e)) throw new SourceError(RESTART_NEEDED_MESSAGE, { code: RESTART_NEEDED_CODE, causeName: e instanceof Error ? e.name : 'Error', logs, cause: e });
      // The runtime was too busy to take the call (after retries): its own state, not the extension's fault, so nothing is counted.
      if (e instanceof JvmBusyError) throw new SourceError(e.message, { code: 'BUSY', causeName: e.name, logs, cause: e });
      // Strict mode and a device limit (plain http on iOS) are not the extension's fault: they do not count against its health.
      const notItsFault = !state.breach && (refusal === 'BLOCKED_STRICT' || refusal === 'INSECURE_ADDRESS');
      if ((state.breach || e instanceof SandboxError) && !notItsFault) await recordError(pkg.id, state.breach ? `limit reached: ${state.breach}` : message);
      if (state.breach) throw new SourceError(`the source went over its per-call limit (${state.breach})`, { code: state.breach, logs, cause: e });
      if (e instanceof SandboxTimeout || e instanceof SandboxMemory) throw e;
      if (e instanceof SandboxError) {
        // Why the app refused one of the extension's requests, if it did: the extension's own message rarely says.
        throw new SourceError(message, { causeName: e.name, logs, cause: e, ...(refusal ? { code: refusal } : {}) });
      }
      throw e;
    } finally {
      release();
    }
    if (state.breach) {
      await recordError(pkg.id, `limit reached: ${state.breach}`);
      throw new SourceError(`the source went over its per-call limit (${state.breach})`, { code: state.breach, logs });
    }
    // The extension carried on after the app refused one of its requests (an empty list, say): nothing failed, so there is no
    // error, but the reason is kept in its health note so it can be found.
    if (refusal) await noteRefusal(pkg.id, refusal);
    try {
      return validateResult(method, raw, backend) as T;
    } catch (e) {
      if (e instanceof SourceResultError) await recordError(pkg.id, e.message);
      throw e;
    }
  }

  async function packageName(row: SourcePkgRow): Promise<string> {
    try {
      const manifest = JSON.parse(new TextDecoder().decode(await files.read(`sources/${row.signing_key}/${row.pkg_id}/${row.version}/manifest.json`))) as { name?: unknown };
      return typeof manifest.name === 'string' ? manifest.name : row.pkg_id;
    } catch {
      return row.pkg_id;
    }
  }

  return {
    invoke,

    async getMangaUpdate(sourceId, manga: SManga, opts) {
      const getDetails = () => (opts.details ? invoke<SManga>(sourceId, 'getMangaDetails', [manga]) : Promise.resolve(null));
      const getChapters = () => (opts.chapters ? invoke<Awaited<ReturnType<SourceService['getMangaUpdate']>>['chapters']>(sourceId, 'getChapters', [manga]) : Promise.resolve([]));
      // An Android extension queues its own requests (about one a second), so a quick details call started next to a long chapter list
      // would wait behind dozens of chapter pages and time out. For those the details go first, one after the other. JS sources are not
      // queued like that and keep running the two side by side.
      const row = await load(sourceId).catch(() => undefined);
      const [details, chapters] =
        row?.backend === 'jvm'
          ? [(await Promise.allSettled([getDetails()]))[0] as PromiseSettledResult<SManga | null>, (await Promise.allSettled([getChapters()]))[0] as PromiseSettledResult<Awaited<ReturnType<SourceService['getMangaUpdate']>>['chapters']>]
          : await Promise.allSettled([getDetails(), getChapters()]);
      if (details.status === 'rejected') throw details.reason;
      if (chapters.status === 'rejected') throw chapters.reason;
      return { manga: details.value ?? manga, chapters: chapters.value };
    },

    async health(): Promise<SourceHealth[]> {
      const now = clock.now().getTime();
      const rows = await db.query<SourcePkgRow>('SELECT * FROM source_pkg ORDER BY id');
      const settings = new Map((await db.query<{ key: string; value: string }>("SELECT key, value FROM app_setting WHERE key LIKE 'error_window:%' OR key LIKE 'last_error:%'")).map((r) => [r.key, r.value]));
      return Promise.all(
        rows.map(async (row) => {
          const start = Number(settings.get(`error_window:${row.id}`));
          const inWindow = Number.isFinite(start) && start <= now && now - start <= DAY_MS;
          let last: { message?: unknown; at?: unknown } = {};
          try {
            last = JSON.parse(settings.get(`last_error:${row.id}`) ?? '{}') as typeof last;
          } catch {
            /* an unreadable record counts as no record */
          }
          return {
            pkgRowId: row.id,
            name: await packageName(row),
            errors24h: inWindow ? row.error_count_24h : 0,
            lastError: typeof last.message === 'string' ? last.message : null,
            lastErrorAt: typeof last.at === 'number' ? last.at : null,
          };
        }),
      );
    },
  };
}
