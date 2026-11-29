import { md5 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';
import type { HostApi } from '@ostrel/source-runtime';
import type { SourceInfo } from '../core-api';
import type { SourcePkg } from '../model';
import type { CallBudget } from '../net/budget';
import type { Gateway } from '../net/gateway';
import { formatUrl } from '../net/url';
import type { DbPort } from '../ports';

/** Largest request body a source may send, in bytes. */
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;
/** Total UTF-8 bytes of keys plus values one source may keep in `storage`. */
export const MAX_STORAGE_BYTES = 1024 * 1024;
export const MAX_STORAGE_KEY_CHARS = 256;
export const STORAGE_QUOTA_MESSAGE = 'storage quota exceeded (1 MB per source)';
/** UTF-8 bytes of log messages kept per call; later lines are dropped. */
export const MAX_LOG_BYTES = 100 * 1024;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogLine = { level: LogLevel; message: string };
export type LogSink = (line: LogLine) => void;

const LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error'];
const METHODS: readonly string[] = ['GET', 'POST', 'HEAD'];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const byteLength = (s: string) => encoder.encode(s).length;

function need<T>(ok: boolean, value: unknown, what: string): T {
  if (!ok) throw new Error(`${what} is invalid`);
  return value as T;
}
const str = (v: unknown, what: string) => need<string>(typeof v === 'string', v, what);

/** The `crypto` namespace: pure string functions, the same in the app and in `ostrel-source test`. */
export function createCryptoHost(): HostApi[string] {
  return {
    sha256Hex: (_ctx, text: unknown) => bytesToHex(sha256(encoder.encode(str(text, 'text')))),
    md5Hex: (_ctx, text: unknown) => bytesToHex(md5(encoder.encode(str(text, 'text')))),
    base64Encode: (_ctx, text: unknown) => bytesToBase64(encoder.encode(str(text, 'text'))),
    base64Decode: (_ctx, b64: unknown) => {
      try {
        return decoder.decode(base64ToBytes(str(b64, 'base64 text')));
      } catch {
        throw new Error('invalid base64');
      }
    },
  };
}

/** The `log` namespace for ONE call: at most `MAX_LOG_BYTES` are kept, a line that would pass the limit is dropped whole. */
export function createLogHost(sink: LogSink): HostApi[string] {
  let logged = 0;
  return {
    write: (_ctx, level: unknown, message: unknown) => {
      const l = str(level, 'log level');
      if (!LEVELS.includes(l)) throw new Error('log level must be debug, info, warn or error');
      const m = str(message, 'log message');
      const bytes = byteLength(m);
      if (logged + bytes > MAX_LOG_BYTES) return null; // over the cap: dropped
      logged += bytes;
      sink({ level: l as LogLevel, message: m });
      return null;
    },
  };
}

/** A storage key as the source gave it: 1 to `MAX_STORAGE_KEY_CHARS` characters. Throws a readable error otherwise. */
export function checkStorageKey(key: unknown): string {
  const k = str(key, 'storage key');
  if (k === '' || k.length > MAX_STORAGE_KEY_CHARS) throw new Error(`storage key must be 1 to ${MAX_STORAGE_KEY_CHARS} characters`);
  return k;
}

/** A storage value as the source gave it (a string). */
export const checkStorageValue = (value: unknown): string => str(value, 'storage value');

/** UTF-8 bytes of a key plus its value: what counts against `MAX_STORAGE_BYTES`. */
export const storageEntryBytes = (key: string, value: string): number => byteLength(key) + byteLength(value);

/**
 * The namespaces a source gets for ONE call, built from the permissions its manifest declared. A namespace that is not
 * built does not exist in the sandbox: no `http` without `net`, no `storage` without `storage`. `html` is not here: it
 * runs inside the worker (source-runtime). Every argument comes from untrusted code and is validated here.
 */
export function createHostApi(deps: { gateway: Gateway; db: DbPort; source: SourceInfo; pkg: SourcePkg; budget: CallBudget; log: LogSink }): HostApi {
  const { gateway, db, source, pkg, budget } = deps;
  const api: HostApi = {};

  if (pkg.permissions.includes('net')) {
    api['http'] = {
      request: async (ctx, raw: unknown) => {
        const r = need<Record<string, unknown>>(typeof raw === 'object' && raw !== null && !Array.isArray(raw), raw, 'http request');
        const url = str(r['url'], 'url');
        const method = r['method'] === undefined ? 'GET' : str(r['method'], 'method');
        if (!METHODS.includes(method)) throw new Error('method must be GET, POST or HEAD');
        const headers: Record<string, string> = {};
        if (r['headers'] !== undefined) {
          const h = need<Record<string, unknown>>(typeof r['headers'] === 'object' && r['headers'] !== null && !Array.isArray(r['headers']), r['headers'], 'headers');
          for (const [k, v] of Object.entries(h)) headers[k] = str(v, `header ${k}`);
        }
        let body: Uint8Array | undefined;
        if (r['body'] !== undefined) {
          const text = str(r['body'], 'body');
          if (text.length > MAX_REQUEST_BODY_BYTES) throw new Error('request body is too large (limit 2 MB)');
          body = encoder.encode(text);
          if (body.length > MAX_REQUEST_BODY_BYTES) throw new Error('request body is too large (limit 2 MB)');
        }
        // `saveTo` is deliberately never read from the source: only trusted core callers may write files.
        const res = await gateway.request(
          source.id,
          { url, method: method as 'GET' | 'POST' | 'HEAD', headers, ...(body ? { body } : {}) },
          { domains: pkg.domains, permissions: pkg.permissions, budget, signal: ctx.signal as AbortSignal },
        );
        return { status: res.status, headers: res.headers, body: decoder.decode(res.body), url: formatUrl(res.finalUrl) };
      },
    };
  }

  if (pkg.permissions.includes('storage')) {
    api['storage'] = {
      get: async (_ctx, key: unknown) => {
        const rows = await db.query<{ value: string }>('SELECT value FROM source_storage WHERE source_id = ? AND key = ?', [source.id, checkStorageKey(key)]);
        return rows[0]?.value ?? null;
      },
      set: async (_ctx, key: unknown, value: unknown) => {
        const k = checkStorageKey(key);
        const v = checkStorageValue(value);
        const added = storageEntryBytes(k, v);
        if (added > MAX_STORAGE_BYTES) throw new Error(STORAGE_QUOTA_MESSAGE);
        await db.transaction(async (tx) => {
          const [used] = await tx.query<{ total: number; mine: number }>(
            `SELECT COALESCE(SUM(LENGTH(CAST(key AS BLOB)) + LENGTH(CAST(value AS BLOB))), 0) AS total,
                    COALESCE(SUM(CASE WHEN key = ? THEN LENGTH(CAST(key AS BLOB)) + LENGTH(CAST(value AS BLOB)) ELSE 0 END), 0) AS mine
             FROM source_storage WHERE source_id = ?`,
            [k, source.id],
          );
          if ((used?.total ?? 0) - (used?.mine ?? 0) + added > MAX_STORAGE_BYTES) throw new Error(STORAGE_QUOTA_MESSAGE);
          await tx.exec('INSERT INTO source_storage(source_id, key, value) VALUES (?, ?, ?) ON CONFLICT(source_id, key) DO UPDATE SET value = excluded.value', [source.id, k, v]);
        });
        return null;
      },
      remove: async (_ctx, key: unknown) => {
        await db.exec('DELETE FROM source_storage WHERE source_id = ? AND key = ?', [source.id, checkStorageKey(key)]);
        return null;
      },
    };
  }

  api['crypto'] = createCryptoHost();

  api['log'] = createLogHost(deps.log);

  return api;
}
