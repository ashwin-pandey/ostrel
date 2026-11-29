import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { PageSchema, type Page } from '@ostrel/shared';
import type { ChapterService, DownloadEvent, DownloadItem, DownloadService, QueueStatus, SettingsService } from '../core-api';
import { ImageError } from '../images/errors';
import type { ImageLoader } from '../images/image-loader';
import { StorageFullError, type DbPort, type DbTx, type Ports } from '../ports';
import { BadPageError, classifyFailure, DownloadFailure } from './errors';
import { REASON } from './reasons';
import { DOWNLOADS_ROOT, downloadDir, pageBase } from './paths';
import { pickNext, type QueuedRow } from './scheduler';
import type { SourceLookup } from './source-lookup';

export type DownloadDeps = {
  ports: Pick<Ports, 'files' | 'clock'>;
  db: DbPort;
  images: Pick<ImageLoader, 'fetchInto'>;
  /** The frozen `pages`: always remote. */
  chapters: Pick<ChapterService, 'pages'>;
  settings: Pick<SettingsService, 'get' | 'subscribe'>;
  sources: SourceLookup;
  /** For jitter in later tasks; unused by the queue itself. */
  rng?: () => number;
  /** Technical detail of failures (the raw error text), for the shell's error log. Never shown to the person. */
  log?: (message: string) => void;
};

const MAX_RETRIES = 3;
const BACKOFF_MS = [2000, 10_000, 30_000] as const;
const PAGE_CONCURRENCY = 2;
const CHUNK = 500;
/** Downloads block when free space falls under this (plan: 200 MB). */
export const RESERVE_FREE_BYTES = 200 * 1024 * 1024;

type Stop = 'block' | 'cancel';
type Running = { chapterId: number; mangaId: number; sourceId: number; controller: AbortController; stop: Stop | null; done: Promise<void> };
type Block = QueueStatus['blockedBy'];

const abortError = () => Object.assign(new Error('the download was stopped'), { name: 'AbortError' });
const chunks = <T>(list: readonly T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));
const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

/**
 * The download queue. Rules (plan T4.1): at most 2 chapters at once and 1 per source with 1 000 ms between chapters of one
 * source, 2 page fetches at once per chapter, 3 retries at 2 s, 10 s and 30 s for retryable failures, queue-level blocks
 * (paused, offline, Wi-Fi only) that abort in-flight fetches and keep finished pages.
 *
 * Transactions are used for exactly three things, in this order per chapter: the enqueue (one for the whole batch), one
 * per finished page row, and the completion. Everything else is a single statement.
 */
/** The download service plus what core wires internally (not part of the frozen Core API). */
export type DownloadQueue = DownloadService & {
  /** Called by the chapter service with the chapters that just became read: with `deleteReadDownloads` on, their downloads are removed unless bookmarked. */
  afterRead(chapterIds: number[]): Promise<void>;
};

export function createDownloadService(deps: DownloadDeps): DownloadQueue {
  const { db, images, chapters, settings, sources } = deps;
  const { files, clock } = deps.ports;

  let paused = false;
  let network = { online: true, unmetered: true };
  let wifiOnly = true;
  let counts = { queued: 0, failed: 0 };
  let lastBlock: Block = null;
  /** Set when free space or the cap stopped the queue; cleared only by `resume()` after the check passes. */
  let spaceBlock: 'STORAGE_FULL' | 'CAP_REACHED' | null = null;
  let wake: (() => void) | null = null;
  let pumping = false;
  let pumpAgain = false;
  const running = new Map<number, Running>();
  const lastFinish = new Map<number, number>();
  const listeners = new Set<(e: DownloadEvent) => void>();

  const emit = (e: DownloadEvent) => {
    for (const fn of [...listeners]) {
      try {
        fn(e);
      } catch {
        // a broken listener must not stop the queue
      }
    }
  };

  const now = () => clock.now().getTime();

  async function refreshCounts(): Promise<void> {
    const rows = await db.query<{ state: string; n: number }>('SELECT state, COUNT(*) AS n FROM download GROUP BY state');
    counts = { queued: rows.find((r) => r.state === 'queued')?.n ?? 0, failed: rows.find((r) => r.state === 'failed')?.n ?? 0 };
  }

  function currentBlock(): Block {
    if (paused) return 'PAUSED';
    if (!network.online) return 'OFFLINE';
    if (wifiOnly && !network.unmetered) return 'WIFI_ONLY';
    return spaceBlock;
  }

  /** Free space under the reserve, or the downloaded bytes at the cap: the reason the next page must not be fetched, if any. */
  async function checkSpace(): Promise<'STORAGE_FULL' | 'CAP_REACHED' | null> {
    if ((await files.freeBytes()) < RESERVE_FREE_BYTES) return 'STORAGE_FULL';
    const cap = await settings.get('downloadCapBytes');
    const [row] = await db.query<{ used: number }>('SELECT COALESCE(SUM(bytes), 0) AS used FROM download_page');
    return (row?.used ?? 0) >= cap ? 'CAP_REACHED' : null;
  }

  /** Blocks the queue for space: in-flight fetches are aborted (their chapters go back to queued), finished chapters are not touched. */
  function blockForSpace(reason: 'STORAGE_FULL' | 'CAP_REACHED'): void {
    spaceBlock = reason;
    applyBlock();
  }

  /** `resume()` after a space block: the block clears only when the check passes now. */
  async function recheckSpace(): Promise<void> {
    if (!spaceBlock) return;
    const now = await checkSpace();
    if (now === spaceBlock) return;
    spaceBlock = now;
    applyBlock();
  }

  /** Called whenever an input of the block changes: tells listeners, aborts in-flight work on a block, resumes on a lift. */
  function applyBlock(): void {
    const block = currentBlock();
    if (block === lastBlock) return;
    lastBlock = block;
    if (block) {
      emit({ type: 'blocked', blockedBy: block });
      for (const r of running.values()) {
        r.stop ??= 'block';
        r.controller.abort();
      }
    } else {
      emit({ type: 'unblocked' });
      void pump();
    }
  }

  const ready: Promise<void> = (async () => {
    wifiOnly = await settings.get('downloadWifiOnly');
    await refreshCounts();
    settings.subscribe('downloadWifiOnly', (v) => {
      wifiOnly = v;
      applyBlock();
    });
    applyBlock();
  })().catch(() => undefined);

  // ---- running one chapter ---------------------------------------------------------------------------------------

  /** Before every page fetch (and before a chapter starts): stops the queue instead of fetching when space or the cap forbids it. */
  async function guardSpace(signal: AbortSignal): Promise<void> {
    const reason = await checkSpace();
    if (reason) {
      blockForSpace(reason);
      throw abortError();
    }
    if (signal.aborted) throw abortError();
  }

  async function downloadOnce(r: Running): Promise<void> {
    const signal = r.controller.signal;
    if (signal.aborted) throw abortError();
    if (!(await sources.isUsable(r.sourceId))) throw new DownloadFailure(REASON.SOURCE_DISABLED);
    await guardSpace(signal);

    const raw = await chapters.pages(r.chapterId);
    if (signal.aborted) throw abortError();
    if (raw.length === 0) throw new DownloadFailure(REASON.NO_PAGES);
    const parsed = PageSchema.array().safeParse(raw); // untrusted output: validated before any file is written
    if (!parsed.success) throw new DownloadFailure(REASON.BAD_PAGE_LIST, false, parsed.error);
    const pages: Page[] = parsed.data;

    const [d] = await db.query<{ id: number; page_count: number | null; pages_key: string | null }>('SELECT id, page_count, pages_key FROM download WHERE chapter_id = ?', [r.chapterId]);
    if (!d) throw abortError(); // cancelled underneath us
    const dir = downloadDir(r.mangaId, r.chapterId);
    // A hash of the ordered address list (page url and image url): it tells a changed list from an unchanged one.
    const pagesKey = bytesToHex(sha256(utf8ToBytes(pages.map((p) => `${p.url}\n${p.imageUrl ?? ''}`).join('\n\n'))));
    if ((d.page_count !== null && d.page_count !== pages.length) || (d.pages_key !== null && d.pages_key !== pagesKey)) {
      // The source now lists different pages: never mix the two lists. Rows first, then files.
      await db.exec('DELETE FROM download_page WHERE download_id = ?', [d.id]);
      await files.removeRecursive(dir);
    }
    await db.exec('UPDATE download SET page_count = ?, pages_key = ? WHERE id = ?', [pages.length, pagesKey, d.id]);
    await files.mkdir(dir);

    const have = new Set((await db.query<{ idx: number }>('SELECT idx FROM download_page WHERE download_id = ?', [d.id])).map((x) => x.idx));
    const missing = Array.from({ length: pages.length }, (_, i) => i + 1).filter((i) => !have.has(i));

    const inner = new AbortController();
    const link = () => inner.abort();
    signal.addEventListener('abort', link, { once: true });
    let failure: { error: unknown } | null = null;
    let next = 0;

    async function fetchPage(index: number): Promise<void> {
      const page = pages[index - 1] as Page;
      await guardSpace(inner.signal);
      try {
        const out = await images.fetchInto(
          { sourceId: r.sourceId, url: page.url, ...(page.imageUrl ? { imageUrl: page.imageUrl } : {}), ...(page.headers ? { headers: page.headers } : {}) },
          pageBase(dir, index),
          inner.signal,
        );
        await db.transaction((tx: DbTx) => tx.exec('INSERT INTO download_page(download_id, idx, file, mime, bytes) VALUES (?, ?, ?, ?, ?)', [d?.id, index, out.path.slice(dir.length + 1), out.mime, out.size]));
      } catch (e) {
        if (e instanceof StorageFullError) {
          blockForSpace('STORAGE_FULL'); // the image loader already removed the temp file; the chapter stays queued
          throw abortError();
        }
        if (e instanceof ImageError && e.code !== 'BAD_STATUS') throw new BadPageError(index);
        throw e;
      }
      emit({ type: 'progress', chapterId: r.chapterId });
    }

    async function worker(): Promise<void> {
      while (failure === null && next < missing.length) {
        const index = missing[next++] as number;
        try {
          await fetchPage(index);
        } catch (e) {
          failure ??= { error: e };
          inner.abort();
          return;
        }
      }
    }

    try {
      await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, missing.length) }, worker));
    } finally {
      signal.removeEventListener('abort', link);
    }
    if (failure !== null) throw (failure as { error: unknown }).error;
    if (signal.aborted) throw abortError();

    try {
      await db.transaction(async (tx) => {
        const [sum] = await tx.query<{ total: number; n: number }>('SELECT COALESCE(SUM(bytes), 0) AS total, COUNT(*) AS n FROM download_page WHERE download_id = ?', [d.id]);
        if (sum?.n !== pages.length) throw new Error(`expected ${pages.length} page rows, found ${sum?.n ?? 0}`);
        await tx.exec("UPDATE download SET state = 'done', bytes = ?, error = NULL, finished_at = ? WHERE id = ?", [sum.total, now(), d.id]);
        await tx.exec('UPDATE chapter SET downloaded = 1 WHERE id = ?', [r.chapterId]);
      });
    } catch (e) {
      throw new DownloadFailure(REASON.NOT_SAVED, false, e);
    }
  }

  async function runChapter(r: Running): Promise<void> {
    let outcome: { kind: 'done' } | { kind: 'stopped' } | { kind: 'failed'; text: string };
    try {
      const [row] = await db.query<{ attempts: number }>('SELECT attempts FROM download WHERE chapter_id = ?', [r.chapterId]);
      let attempts = row?.attempts ?? 0;
      for (;;) {
        try {
          await downloadOnce(r);
          break;
        } catch (e) {
          if (r.stop) throw e;
          const f = classifyFailure(e);
          if (!f.retryable || attempts >= MAX_RETRIES) throw e;
          attempts++;
          await db.exec('UPDATE download SET attempts = ? WHERE chapter_id = ?', [attempts, r.chapterId]);
          await clock.sleep(BACKOFF_MS[attempts - 1] as number, r.controller.signal);
        }
      }
      outcome = { kind: 'done' };
    } catch (e) {
      outcome = r.stop ? { kind: 'stopped' } : { kind: 'failed', text: classifyFailure(e).text };
      if (!r.stop) {
        const detail = e instanceof Error ? `${e.name}: ${e.message}${e.cause instanceof Error ? ` (${e.cause.message})` : ''}` : String(e);
        try {
          deps.log?.(`download of chapter ${r.chapterId} failed: ${detail}`);
        } catch {
          // logging must never change the outcome
        }
      }
    }

    try {
      if (outcome.kind === 'done') {
        lastFinish.set(r.sourceId, now());
        emit({ type: 'done', chapterId: r.chapterId });
      } else if (outcome.kind === 'failed') {
        lastFinish.set(r.sourceId, now());
        await db.exec("UPDATE download SET state = 'failed', error = ?, finished_at = ? WHERE chapter_id = ?", [outcome.text, now(), r.chapterId]);
        emit({ type: 'failed', chapterId: r.chapterId });
      } else if (r.stop === 'block') {
        await db.exec("UPDATE download SET state = 'queued' WHERE chapter_id = ? AND state = 'running'", [r.chapterId]);
      }
      await refreshCounts();
    } finally {
      running.delete(r.chapterId);
      void pump();
    }
  }

  // ---- the scheduling loop -----------------------------------------------------------------------------------------

  async function pump(): Promise<void> {
    if (pumping) {
      pumpAgain = true;
      return;
    }
    pumping = true;
    try {
      do {
        pumpAgain = false;
        await ready;
        wake?.();
        wake = null;
        for (;;) {
          if (currentBlock()) break;
          const rows = await db.query<{ id: number; chapter_id: number; manga_id: number; source_id: number; priority: number; queued_at: number }>(
            "SELECT d.id, d.chapter_id, c.manga_id, m.source_id, d.priority, d.queued_at FROM download d JOIN chapter c ON c.id = d.chapter_id JOIN manga m ON m.id = c.manga_id WHERE d.state = 'queued'",
          );
          const queued: QueuedRow[] = rows.filter((x) => !running.has(x.chapter_id)).map((x) => ({ id: x.id, chapterId: x.chapter_id, sourceId: x.source_id, priority: x.priority, queuedAt: x.queued_at }));
          const decision = pickNext({ queued, running: [...running.values()], lastFinishBySource: lastFinish, now: now() });
          if (!decision.start) {
            if (decision.waitMs !== null) wake = clock.setTimer(() => void pump(), decision.waitMs);
            break;
          }
          const start = decision.start;
          const mangaId = rows.find((x) => x.chapter_id === start.chapterId)?.manga_id as number;
          const entry: Running = { chapterId: start.chapterId, mangaId, sourceId: start.sourceId, controller: new AbortController(), stop: null, done: Promise.resolve() };
          running.set(start.chapterId, entry);
          await db.exec("UPDATE download SET state = 'running', started_at = ?, error = NULL WHERE chapter_id = ?", [now(), start.chapterId]);
          await refreshCounts();
          entry.done = runChapter(entry);
        }
      } while (pumpAgain);
    } finally {
      pumping = false;
    }
  }

  // ---- removing chapters (shared by cancel here and delete in T4.3) -----------------------------------------------------

  /** One transaction removes the rows and clears `downloaded`; only then are the files removed (a crash leaves orphan files at worst). */
  async function removeChapters(ids: readonly number[]): Promise<void> {
    const dirs: string[] = [];
    for (const part of chunks(ids)) {
      const rows = await db.query<{ id: number; manga_id: number }>(`SELECT id, manga_id FROM chapter WHERE id IN (${marks(part.length)})`, part);
      for (const row of rows) dirs.push(downloadDir(row.manga_id, row.id));
    }
    await db.transaction(async (tx) => {
      for (const part of chunks(ids)) {
        await tx.exec(`DELETE FROM download WHERE chapter_id IN (${marks(part.length)})`, part);
        await tx.exec(`UPDATE chapter SET downloaded = 0 WHERE id IN (${marks(part.length)})`, part);
      }
    });
    for (const dir of dirs) await files.removeRecursive(dir);
  }

  /** Stops the chapters among `ids` that are downloading, then removes their rows and files (rows first). */
  async function stopAndRemove(ids: readonly number[]): Promise<void> {
    await ready;
    const waits: Promise<void>[] = [];
    for (const id of ids) {
      const r = running.get(id);
      if (!r) continue;
      r.stop = 'cancel';
      r.controller.abort();
      waits.push(r.done);
    }
    await Promise.all(waits);
    await removeChapters(ids);
    await refreshCounts();
    void pump();
  }

  // ---- the service -------------------------------------------------------------------------------------------------

  return {
    async enqueue(chapterIds, opts) {
      await ready;
      const unique = [...new Set(chapterIds)];
      const info = new Map<number, { sourceId: number }>();
      for (const part of chunks(unique)) {
        const rows = await db.query<{ id: number; source_id: number }>(`SELECT c.id, m.source_id FROM chapter c JOIN manga m ON m.id = c.manga_id WHERE c.id IN (${marks(part.length)})`, part);
        for (const row of rows) info.set(row.id, { sourceId: row.source_id });
      }
      const usable = new Map<number, boolean>();
      for (const sourceId of new Set([...info.values()].map((i) => i.sourceId))) usable.set(sourceId, await sources.isUsable(sourceId));

      const skipped: { chapterId: number; reason: 'DONE' | 'QUEUED' | 'SOURCE_DISABLED' | 'NOT_FOUND' }[] = [];
      const queued: number[] = [];
      const priority = opts?.priority ?? 0;
      const at = now();
      await db.transaction(async (tx) => {
        const existing = new Map<number, string>();
        for (const part of chunks(unique)) {
          for (const row of await tx.query<{ chapter_id: number; state: string }>(`SELECT chapter_id, state FROM download WHERE chapter_id IN (${marks(part.length)})`, part)) existing.set(row.chapter_id, row.state);
        }
        for (const id of unique) {
          const i = info.get(id);
          if (!i) skipped.push({ chapterId: id, reason: 'NOT_FOUND' });
          else if (!usable.get(i.sourceId)) skipped.push({ chapterId: id, reason: 'SOURCE_DISABLED' });
          else {
            const state = existing.get(id);
            if (state === 'done') skipped.push({ chapterId: id, reason: 'DONE' });
            else if (state === 'queued' || state === 'running') skipped.push({ chapterId: id, reason: 'QUEUED' });
            else if (state === 'failed') {
              await tx.exec("UPDATE download SET state = 'queued', attempts = 0, error = NULL, priority = ?, queued_at = ?, finished_at = NULL WHERE chapter_id = ?", [priority, at, id]);
              queued.push(id);
            } else {
              await tx.exec("INSERT INTO download(chapter_id, state, priority, queued_at) VALUES (?, 'queued', ?, ?)", [id, priority, at]);
              queued.push(id);
            }
          }
        }
      });
      await refreshCounts();
      for (const id of queued) emit({ type: 'queued', chapterId: id });
      void pump();
      return { queued: queued.length, skipped };
    },

    async list() {
      await ready;
      const rows = await db.query<{ chapter_id: number; manga_id: number; title: string; chapter_name: string; source_name: string; state: DownloadItem['state']; page_count: number | null; error: string | null; pages_done: number; bytes: number }>(
        `SELECT d.chapter_id, c.manga_id, m.title, c.name AS chapter_name, s.name AS source_name, d.state, d.page_count, d.error,
                (SELECT COUNT(*) FROM download_page p WHERE p.download_id = d.id) AS pages_done,
                COALESCE((SELECT SUM(bytes) FROM download_page p WHERE p.download_id = d.id), 0) AS bytes
         FROM download d JOIN chapter c ON c.id = d.chapter_id JOIN manga m ON m.id = c.manga_id JOIN source s ON s.id = m.source_id
         ORDER BY CASE d.state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, d.priority DESC, d.queued_at, d.id`,
      );
      return rows.map((r) => ({ chapterId: r.chapter_id, mangaId: r.manga_id, mangaTitle: r.title, chapterName: r.chapter_name, sourceName: r.source_name, state: r.state, pagesDone: r.pages_done, pageCount: r.page_count, bytes: r.bytes, error: r.error }));
    },

    status() {
      return { running: running.size, queued: counts.queued, failed: counts.failed, blockedBy: currentBlock() };
    },

    pause() {
      paused = true;
      applyBlock();
    },

    resume() {
      paused = false;
      applyBlock();
      void recheckSpace().then(() => pump());
    },

    cancel: (chapterIds) => stopAndRemove(chapterIds),

    async retry(chapterIds) {
      await ready;
      const at = now();
      const requeued: number[] = [];
      for (const part of chunks(chapterIds)) {
        const failed = await db.query<{ chapter_id: number }>(`SELECT chapter_id FROM download WHERE state = 'failed' AND chapter_id IN (${marks(part.length)})`, part);
        requeued.push(...failed.map((f) => f.chapter_id));
      }
      for (const part of chunks(requeued)) {
        await db.exec(`UPDATE download SET state = 'queued', attempts = 0, error = NULL, queued_at = ?, finished_at = NULL WHERE chapter_id IN (${marks(part.length)})`, [at, ...part]);
      }
      await refreshCounts();
      for (const id of requeued) emit({ type: 'queued', chapterId: id });
      void pump();
    },

    delete: (chapterIds) => stopAndRemove(chapterIds),

    async deleteForManga(mangaId) {
      await ready;
      const rows = await db.query<{ chapter_id: number }>('SELECT d.chapter_id FROM download d JOIN chapter c ON c.id = d.chapter_id WHERE c.manga_id = ?', [mangaId]);
      await stopAndRemove(rows.map((r) => r.chapter_id));
      await files.removeRecursive(`${DOWNLOADS_ROOT}/${mangaId}`);
    },

    async deleteAll() {
      await ready;
      const rows = await db.query<{ chapter_id: number }>('SELECT chapter_id FROM download');
      await stopAndRemove(rows.map((r) => r.chapter_id));
      // Rows first (above), then whatever is left on disk, including files nothing refers to; `downloaded` is cleared everywhere.
      await db.exec('UPDATE chapter SET downloaded = 0 WHERE downloaded = 1');
      await files.removeRecursive(DOWNLOADS_ROOT);
    },

    async afterRead(chapterIds) {
      await ready;
      if (chapterIds.length === 0 || !(await settings.get('deleteReadDownloads'))) return;
      const doomed: number[] = [];
      for (const part of chunks(chapterIds)) {
        const rows = await db.query<{ id: number }>(
          `SELECT c.id FROM chapter c JOIN download d ON d.chapter_id = c.id WHERE d.state = 'done' AND c.bookmark = 0 AND c.id IN (${marks(part.length)})`,
          part,
        );
        doomed.push(...rows.map((r) => r.id));
      }
      if (doomed.length > 0) await stopAndRemove(doomed);
    },

    async estimate(chapterIds) {
      const [row] = await db.query<{ avg: number | null; n: number }>("SELECT AVG(bytes) AS avg, COUNT(*) AS n FROM download WHERE state = 'done'");
      if (!row || row.n === 0 || row.avg === null) return { bytes: null };
      return { bytes: Math.round(row.avg * new Set(chapterIds).size) };
    },

    setNetwork(state) {
      network = { online: state.online, unmetered: state.unmetered };
      applyBlock();
      void pump(); // the first call after launch is also what lets queued work from the last session start
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
