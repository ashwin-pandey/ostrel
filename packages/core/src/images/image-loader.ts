import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { ImageRequest, ImageService, LoadedImage, SourceService } from '../core-api';
import type { SourcePkgRow } from '../db/schema';
import { createCallBudget, unlimitedBudget } from '../net/budget';
import { createGateway, type Gateway } from '../net/gateway';
import type { DbTx, JvmPort, Ports } from '../ports';
import type { JvmBridge } from '../sources/jvm-bridge';
import { isNotLoaded, type JvmPackageLoader } from '../sources/jvm-loader';
import type { JvmCallGate } from '../sources/jvm-gate';
import { BUSY_RETRIES, BUSY_RETRY_MS, isBusy } from '../sources/jvm-runner';
import { RepoKeyChangedError, SourceDisabledError, SourceError, SourceNotFoundError } from '../sources/errors';
import { toSourcePkg } from '../sources/rows';
import { ImageError } from './errors';
import { detectMime, extensionFor } from './magic';

export type ImageLoaderOptions = {
  /** Cache size cap in bytes for unpinned images (default 500 MB). Pinned images may take the cache over it. */
  maxBytes?: number;
  /** One image may not be bigger than this (default 10 MB, the bridge cap). */
  maxImageBytes?: number;
  /** Source calls, for two-step sources (`getImageUrl`). Without it every url is loaded as it is. */
  invoke?: SourceService['invoke'];
  gateway?: Gateway;
  /** Prefetches running at once (default 2). */
  prefetchConcurrency?: number;
  /** Android extensions: images of `jvm` sources are fetched through the extension, so its interceptors run. */
  jvm?: JvmPort;
  jvmBridge?: JvmBridge;
  /** Loads an Android package again when the JVM forgot it, before and after an image call. */
  jvmLoader?: JvmPackageLoader;
  /** The queue in front of the JVM: image calls wait here (at most 3 at once, fair between sources, cancellable). */
  jvmGate?: JvmCallGate;
  /** One fetch of one image may take at most this long (default 60 s); then it is cancelled and fails with TIMEOUT, so nothing waits for ever. */
  attemptTimeoutMs?: number;
};

const DIR = 'cache/images';
const MAX_QUEUED_PREFETCH = 200;
/**
 * Images get their own, higher per-source request rate than source calls (2 a second would make a 200-page chapter
 * take over a minute and a half). It is still a cap, and loads and prefetches are bounded in number as well.
 */
const IMAGE_RATE = { requests: 8, perMs: 1000 } as const;

type Entry = { promise: Promise<LoadedImage>; controller: AbortController; waiters: number };
type SourceRow = SourcePkgRow & { home_url: string | null; key_changed: number; source_key: string };

const abortError = () => Object.assign(new Error('the image load was aborted'), { name: 'AbortError' });

/** The image service plus the core-internal `fetchInto` used by the download service (not part of the frozen Core API). */
export type ImageLoader = ImageService & {
  /**
   * Fetches one image through the gateway (unlimited budget: this is core's own transfer, sources never get one)
   * into `<destBase>.partial`, checks the saved file (size, then the type from its first bytes), and atomically replaces
   * it into `<destBase>.<ext>` with the extension of the sniffed type. Does not register the file in the cache.
   * A non-image, an empty or an oversize file throws ImageError and leaves no temp file.
   */
  fetchInto(req: ImageRequest, destBase: string, signal?: AbortSignal): Promise<{ path: string; size: number; mime: LoadedImage['mime'] }>;
  /** `keepPinned` leaves pinned images (library covers) alone; without it everything goes, as `ImageService.clear` always did. */
  clear(opts?: { keepPinned?: boolean }): Promise<void>;
  /** Changes the cap for unpinned images and evicts the least recently used ones at once. */
  setMaxBytes(bytes: number): Promise<void>;
};

/** Settles with `p`, or as soon as `signal` aborts, whichever is first (a call that ignores the abort must not keep its place). A late result is cleaned up. */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined, late?: (value: T) => void): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      reject(abortError());
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        if (done) return void late?.(v);
        done = true;
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (done) return;
        done = true;
        reject(e);
      },
    );
  });
}

export function createImageLoader(ports: Pick<Ports, 'db' | 'files' | 'clock' | 'http' | 'secrets'>, options: ImageLoaderOptions = {}): ImageLoader {
  const { db, files, clock } = ports;
  let maxBytes = options.maxBytes ?? 500 * 1024 * 1024;
  const maxImageBytes = options.maxImageBytes ?? 10 * 1024 * 1024;
  const prefetchLimit = Math.max(1, options.prefetchConcurrency ?? 2);
  const attemptTimeoutMs = Math.max(1000, options.attemptTimeoutMs ?? 60_000);
  const gateway = options.gateway ?? createGateway(ports as Ports, { rate: IMAGE_RATE });

  const inflight = new Map<string, Entry>();
  const noImageUrlMethod = new Set<string>();
  /** Packages (by id and version) whose runtime answered `unsupported` to `fetchImage`: the gateway is used for them. */
  const noFetchImage = new Set<string>();
  let visibleActive = 0;
  let tmpCounter = 0;
  let swept: Promise<void> | undefined;
  const queue: ImageRequest[] = [];
  let prefetching = 0;

  const keyOf = (r: Pick<ImageRequest, 'sourceId' | 'url' | 'imageUrl'>) => bytesToHex(sha256(utf8ToBytes(`${r.sourceId}\n${r.imageUrl ?? r.url}`)));
  const pathOf = (key: string) => `${DIR}/${key}`;

  /** Files without a row (a crash between writing and recording) and half-written temp files are removed once. */
  function sweep(): Promise<void> {
    return (swept ??= (async () => {
      const known = new Set((await db.query<{ key: string }>('SELECT key FROM image_cache')).map((r) => r.key));
      for (const name of await files.list(DIR)) if (name.startsWith('.tmp-') || !known.has(name)) await files.remove(`${DIR}/${name}`);
    })().catch(() => undefined));
  }

  async function sourceRow(sourceId: number): Promise<SourceRow> {
    const [row] = await db.query<SourceRow>('SELECT p.*, s.key AS source_key, s.home_url AS home_url, COALESCE(r.key_changed, 0) AS key_changed FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id LEFT JOIN repo r ON r.id = p.repo_id WHERE s.id = ?', [sourceId]);
    if (!row) throw new SourceNotFoundError(sourceId);
    if (row.enabled !== 1 || row.trusted_at === null) throw new SourceDisabledError();
    if (row.key_changed === 1) throw new RepoKeyChangedError(); // same rule as invoke (security review S1-06)
    return row;
  }

  /** Deletes unpinned rows, oldest first, until the cache is within its cap; returns the keys whose files to delete. */
  async function evict(tx: DbTx, keep?: string): Promise<string[]> {
    const [{ total = 0 } = {}] = await tx.query<{ total: number }>('SELECT COALESCE(SUM(size), 0) AS total FROM image_cache');
    let size = total;
    const victims: string[] = [];
    if (size <= maxBytes) return victims;
    const candidates = await tx.query<{ key: string; size: number }>('SELECT key, size FROM image_cache WHERE pinned = 0 AND key != ? ORDER BY last_used ASC, key ASC', [keep ?? '']);
    for (const c of candidates) {
      if (size <= maxBytes) break;
      await tx.exec('DELETE FROM image_cache WHERE key = ?', [c.key]);
      size -= c.size;
      victims.push(c.key);
    }
    return victims;
  }
  const removeFiles = async (keys: string[]) => {
    for (const k of keys) await files.remove(pathOf(k)).catch(() => undefined);
  };

  async function resolveImageUrl(req: ImageRequest, row: SourceRow): Promise<string> {
    if (req.imageUrl) return req.imageUrl;
    const memo = `${req.sourceId}:${row.version}`;
    if (!options.invoke || noImageUrlMethod.has(memo)) return req.url;
    try {
      return await options.invoke<string>(req.sourceId, 'getImageUrl', [{ url: req.url, ...(req.headers ? { headers: req.headers } : {}) }]);
    } catch (e) {
      if (e instanceof SourceError && e.code === 'NO_METHOD') {
        noImageUrlMethod.add(memo);
        return req.url;
      }
      throw e;
    }
  }

  /** Gateway fetch into `tmp`, then every check on the saved file. On any failure `tmp` is removed. */
  async function fetchValidated(req: ImageRequest, tmp: string, signal: AbortSignal | undefined, budget: () => ReturnType<typeof createCallBudget>): Promise<{ size: number; mime: LoadedImage['mime'] }> {
    const row = await sourceRow(req.sourceId);
    const pkg = toSourcePkg(row);
    const isJvm = row.backend === 'jvm';
    // An Android extension resolves two-step images itself, inside fetchImage; JS sources go through getImageUrl.
    const imageUrl = isJvm ? (req.imageUrl ?? req.url) : await resolveImageUrl(req, row);
    const headers: Record<string, string> = { ...(req.headers ?? {}) };
    if (row.home_url && !Object.keys(headers).some((h) => h.toLowerCase() === 'referer')) headers['referer'] = row.home_url;

    try {
      const memo = `${row.id}:${row.version}`;
      let viaJvm = false;
      if (isJvm && options.jvm && !noFetchImage.has(memo)) {
        const callId = globalThis.crypto.randomUUID();
        const callBudget = budget();
        const unregister = options.jvmBridge?.register(callId, { sourceId: req.sourceId, budget: callBudget, signal: signal ?? new AbortController().signal, gateway });
        try {
          const rawCall = () => raceAbort((options.jvm as JvmPort).fetchImage({ pkg: row.pkg_id, sourceKey: row.source_key, callId, url: imageUrl, headers, budgetMs: attemptTimeoutMs }, signal ? { signal } : undefined), signal, (late) => void files.remove(late.path).catch(() => undefined));
          // A place in the gate for the time of the call; a `busy` answer gives it back and is retried after a short wait.
          const imageCall = async (): Promise<Awaited<ReturnType<typeof rawCall>>> => {
            for (let attempt = 0; ; attempt++) {
              const release = options.jvmGate ? await options.jvmGate.acquire('image', { key: row.pkg_id, ...(signal ? { signal } : {}) }) : () => undefined;
              try {
                return await rawCall();
              } catch (e) {
                if (!isBusy(e)) throw e;
                if (attempt >= BUSY_RETRIES) throw new ImageError('BUSY', 'the extension runtime is busy');
              } finally {
                release();
              }
              await clock.sleep(BUSY_RETRY_MS * (attempt + 1), signal);
            }
          };
          await options.jvmLoader?.ensure(row.pkg_id, signal ? { signal } : {});
          // A JVM that lost the package (a restart) answers `not_loaded`: load it again and ask once more.
          const out = await imageCall().catch(async (e: unknown) => {
            if (!options.jvmLoader || !isNotLoaded(e)) throw e;
            await options.jvmLoader.ensure(row.pkg_id, { force: true, ...(signal ? { signal } : {}) });
            return imageCall();
          });
          if (signal?.aborted) {
            await files.remove(out.path).catch(() => undefined);
            throw abortError();
          }
          await files.replace(out.path, tmp); // the file was written by the extension: it is checked below like any download
          viaJvm = true;
        } catch (e) {
          if ((e as { code?: unknown } | null)?.code !== 'unsupported') throw e;
          noFetchImage.add(memo);
        } finally {
          unregister?.();
        }
      }
      if (!viaJvm) {
        const res = await gateway.request(
          req.sourceId,
          { url: imageUrl, headers, saveTo: tmp },
          isJvm
            ? { domains: [], permissions: [], policy: 'public', ...(options.jvmBridge ? options.jvmBridge.hooks(req.sourceId) : {}), budget: budget(), ...(signal ? { signal } : {}) }
            : { domains: pkg.domains, permissions: pkg.permissions.includes('net') ? pkg.permissions : [...pkg.permissions, 'net'], budget: budget(), ...(signal ? { signal } : {}) },
        );
        if (signal?.aborted) throw abortError();
        if (res.status !== 200) throw new ImageError('BAD_STATUS', `the server answered ${res.status}`, res.status);
      }
      if (signal?.aborted) throw abortError();
      const stat = await files.stat(tmp);
      if (!stat || stat.size === 0) throw new ImageError('NOT_AN_IMAGE', 'the server sent no data');
      if (stat.size > maxImageBytes) throw new ImageError('TOO_LARGE', `the image is ${stat.size} bytes, over the ${maxImageBytes} byte limit`);
      const mime = detectMime(await files.readHead(tmp, 16));
      if (!mime) throw new ImageError('NOT_AN_IMAGE', 'the downloaded file is not a supported image');
      if (signal?.aborted) throw abortError();
      return { size: stat.size, mime };
    } catch (e) {
      await files.remove(tmp).catch(() => undefined);
      throw e;
    }
  }

  async function fetchAndStore(req: ImageRequest, key: string, signal: AbortSignal): Promise<LoadedImage> {
    const tmp = `${DIR}/.tmp-${key.slice(0, 16)}-${++tmpCounter}`;
    const final = pathOf(key);
    try {
      const { size, mime } = await fetchValidated(req, tmp, signal, createCallBudget);
      const stat = { size };
      await files.replace(tmp, final);
      let victims: string[];
      try {
        victims = await db.transaction(async (tx) => {
          await tx.exec(
            `INSERT INTO image_cache(key, size, mime, last_used, pinned) VALUES (?, ?, ?, ?, EXISTS(SELECT 1 FROM image_pin WHERE key = ?))
             ON CONFLICT(key) DO UPDATE SET size = excluded.size, mime = excluded.mime, last_used = excluded.last_used`,
            [key, stat.size, mime, clock.now().getTime(), key],
          );
          return evict(tx, key);
        });
      } catch (e) {
        await files.remove(final).catch(() => undefined);
        throw e;
      }
      await removeFiles(victims);
      return { path: final, size: stat.size, mime };
    } catch (e) {
      await files.remove(tmp).catch(() => undefined);
      throw e;
    }
  }

  async function fromCache(key: string): Promise<LoadedImage | null> {
    const [row] = await db.query<{ size: number; mime: LoadedImage['mime'] }>('SELECT size, mime FROM image_cache WHERE key = ?', [key]);
    if (!row) return null;
    if (await files.stat(pathOf(key))) {
      await db.exec('UPDATE image_cache SET last_used = ? WHERE key = ?', [clock.now().getTime(), key]);
      return { path: pathOf(key), size: row.size, mime: row.mime };
    }
    await db.exec('DELETE FROM image_cache WHERE key = ?', [key]); // the file is gone: forget the row, fetch again
    return null;
  }

  /** Shares one fetch between callers; it is cancelled only when every caller has aborted. */
  function join(key: string, req: ImageRequest, signal: AbortSignal | undefined): Promise<LoadedImage> {
    let entry = inflight.get(key);
    // The last waiter aborted: that fetch is winding down (or hangs, if the adapter ignores the abort) and will end in an
    // abort error. A new caller (Retry, a reconnect) must not join it; it starts a fresh fetch. The old one's cleanup below only
    // removes its own entry, so it cannot take the new one out of the list when it finally ends.
    if (entry?.controller.signal.aborted) {
      inflight.delete(key);
      entry = undefined;
    }
    // A retry never joins a fetch that is already running (it may be stuck): that one is abandoned, and this starts again.
    if (entry && req.fresh) {
      entry.controller.abort();
      inflight.delete(key);
      entry = undefined;
    }
    if (!entry) {
      const controller = new AbortController();
      const created: Entry = { controller, waiters: 0, promise: undefined as unknown as Promise<LoadedImage> };
      // One fetch takes at most `attemptTimeoutMs`: then it is cancelled and fails with TIMEOUT, so it cannot hold its place for ever.
      const timer = new AbortController();
      let failTimeout: (e: Error) => void = () => undefined;
      const timedOut = new Promise<never>((_, reject) => (failTimeout = reject));
      timedOut.catch(() => undefined);
      void clock.sleep(attemptTimeoutMs, timer.signal).then(
        () => {
          failTimeout(new ImageError('TIMEOUT', `the image did not arrive within ${Math.round(attemptTimeoutMs / 1000)} seconds`));
          controller.abort();
        },
        () => undefined,
      );
      const fetched = fetchAndStore(req, key, controller.signal);
      fetched.catch(() => undefined);
      created.promise = Promise.race([fetched, timedOut]).finally(() => {
        timer.abort();
        if (inflight.get(key) === created) inflight.delete(key);
      });
      created.promise.catch(() => undefined);
      inflight.set(key, created);
      entry = created;
    }
    const e = entry;
    e.waiters++;
    return new Promise<LoadedImage>((resolve, reject) => {
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        if (--e.waiters === 0) e.controller.abort();
        reject(abortError());
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      e.promise.then(
        (v) => {
          if (done) return;
          done = true;
          signal?.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (err: unknown) => {
          if (done) return;
          done = true;
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }

  async function load(req: ImageRequest, signal: AbortSignal | undefined): Promise<LoadedImage> {
    if (signal?.aborted) throw abortError();
    await sweep();
    const key = keyOf(req);
    return (await fromCache(key)) ?? (await join(key, req, signal));
  }

  function pump(): void {
    while (prefetching < prefetchLimit && visibleActive === 0 && queue.length > 0) {
      const next = queue.shift() as ImageRequest;
      prefetching++;
      void load(next, undefined)
        .catch(() => undefined)
        .finally(() => {
          prefetching--;
          pump();
        });
    }
  }

  return {
    async load(req, signal) {
      visibleActive++;
      try {
        return await load(req, signal);
      } finally {
        visibleActive--;
        pump();
      }
    },

    prefetch(reqs) {
      queue.push(...reqs);
      if (queue.length > MAX_QUEUED_PREFETCH) queue.splice(0, queue.length - MAX_QUEUED_PREFETCH);
      pump();
    },

    async pin(reqs, pinned) {
      if (reqs.length === 0) return;
      const keys = [...new Set(reqs.map(keyOf))];
      const victims = await db.transaction(async (tx) => {
        for (const k of keys) {
          if (pinned) await tx.exec('INSERT OR IGNORE INTO image_pin(key) VALUES (?)', [k]);
          else await tx.exec('DELETE FROM image_pin WHERE key = ?', [k]);
          await tx.exec('UPDATE image_cache SET pinned = ? WHERE key = ?', [pinned ? 1 : 0, k]);
        }
        return pinned ? [] : evict(tx);
      });
      await removeFiles(victims);
    },

    async fetchInto(req, destBase, signal) {
      const tmp = `${destBase}.partial`;
      const { size, mime } = await fetchValidated(req, tmp, signal, unlimitedBudget);
      const path = `${destBase}.${extensionFor(mime) ?? 'bin'}`;
      try {
        await files.replace(tmp, path);
      } catch (e) {
        await files.remove(tmp).catch(() => undefined);
        throw e;
      }
      return { path, size, mime };
    },

    async clear(opts?: { keepPinned?: boolean }) {
      await sweep();
      const where = opts?.keepPinned ? ' WHERE pinned = 0' : '';
      const keys = (await db.query<{ key: string }>(`SELECT key FROM image_cache${where}`)).map((r) => r.key);
      await db.exec(`DELETE FROM image_cache${where}`);
      await removeFiles(keys);
    },

    async setMaxBytes(bytes) {
      if (!Number.isInteger(bytes) || bytes < 1) throw new RangeError('the image cache cap must be a positive whole number of bytes');
      if (bytes === maxBytes) return; // nothing to evict, and start-up applies the stored cap without touching the database
      maxBytes = bytes;
      await removeFiles(await db.transaction((tx) => evict(tx)));
    },

    async usage() {
      const [row] = await db.query<{ bytes: number; count: number }>('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS count FROM image_cache');
      return { bytes: row?.bytes ?? 0, count: row?.count ?? 0 };
    },
  };
}
