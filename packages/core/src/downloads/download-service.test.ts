import type { Page } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { DownloadEvent, DownloadService } from '../core-api';
import { createImageLoader } from '../images/image-loader';
import { createGateway } from '../net/gateway';
import { HttpTimeoutError, type DbPort, type Ports } from '../ports';
import { SourceDisabledError } from '../sources/errors';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { failOn } from '../testing/fault';
import { createDownloadService } from './download-service';
import { createSourceLookup } from './source-lookup';

const KEY = 'a'.repeat(64);
const host = (n: number) => `img${n}.example.invalid`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const bytes = (head: number[], total: number) => Uint8Array.from({ length: total }, (_, i) => head[i] ?? 7);
const tick = () => new Promise<void>((r) => setImmediate(r));

type Answer = { status?: number; body?: Uint8Array } | Error;
type Held = { pred: (chapterId: number, idx: number) => boolean; gate: Promise<void> };

async function setup(opts: { sources?: number; wrapDb?: (db: DbPort) => DbPort } = {}) {
  const ports: FakePorts = createFakePorts();
  await createCore(ports);
  const { db, clock } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  const sourceCount = opts.sources ?? 3;
  for (let n = 1; n <= sourceCount; n++) {
    await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (?,1,?,1,1,?,'safe',?,?,?,1,1)", [
      n,
      `p${n}`,
      'c'.repeat(64),
      JSON.stringify([host(n)]),
      JSON.stringify(['net']),
      KEY,
    ]);
    await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (?,?,'en',?,'en')", [n, n, `Source ${n}`]);
    await db.exec('INSERT INTO manga(id,source_id,remote_key,title) VALUES (?,?,?,?)', [n, n, `m${n}`, `Series ${n}`]);
  }
  let nextChapter = 1;
  const addChapters = async (mangaId: number, count: number): Promise<number[]> => {
    const ids = Array.from({ length: count }, () => nextChapter++);
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      await db.exec(`INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES ${part.map(() => '(?,?,?,?,?)').join(',')}`, part.flatMap((id) => [id, mangaId, `c${id}`, `Chapter ${id}`, id]));
    }
    return ids;
  };
  const mangaOf = async (chapterId: number) => ((await db.query<{ manga_id: number }>('SELECT manga_id FROM chapter WHERE id = ?', [chapterId]))[0] as { manga_id: number }).manga_id;

  // ---- scripted pages and image answers -------------------------------------------------------------------------
  const pagesOf = new Map<number, Page[]>();
  const pageErrors = new Map<number, Error>();
  const pageCount = new Map<number, number>();
  const pagesFor = async (chapterId: number): Promise<Page[]> => {
    const fixed = pagesOf.get(chapterId);
    if (fixed) return fixed;
    const m = await mangaOf(chapterId);
    return Array.from({ length: pageCount.get(chapterId) ?? 3 }, (_, i) => ({ url: `https://${host(m)}/c${chapterId}/${i + 1}.png` }));
  };
  const held: Held[] = [];
  let answer: (chapterId: number, idx: number, call: number) => Answer = () => ({});
  const callCount = new Map<string, number>();
  const callsFor = (chapterId: number, idx: number) => callCount.get(`${chapterId}/${idx}`) ?? 0;
  ports.http.route(
    (r) => r.url.host.startsWith('img'),
    async (r, ctx) => {
      const [, c, i] = /^\/c(\d+)\/(\d+)/.exec(r.url.pathAndQuery) ?? [];
      const chapterId = Number(c);
      const idx = Number(i);
      const k = `${chapterId}/${idx}`;
      const call = (callCount.get(k) ?? 0) + 1;
      callCount.set(k, call);
      const gate = held.find((h) => h.pred(chapterId, idx))?.gate;
      if (gate) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (ctx.signal?.aborted) return onAbort();
          ctx.signal?.addEventListener('abort', onAbort, { once: true });
          void gate.then(resolve);
        });
      }
      const a = answer(chapterId, idx, call);
      if (a instanceof Error) throw a;
      const body = a.body ?? bytes(PNG, 100);
      if (r.saveTo) await ports.files.write(r.saveTo, body);
      return { status: a.status ?? 200, headers: {}, body: new Uint8Array() };
    },
  );
  const hold = (pred: Held['pred']): (() => void) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = { pred, gate };
    held.push(h);
    return () => {
      held.splice(held.indexOf(h), 1);
      release();
    };
  };

  const images = createImageLoader(ports, { maxImageBytes: 1000, gateway: createGateway(ports as Ports, { rate: { requests: 100_000, perMs: 1000 } }) });
  const settings = createSettingsService(ports);
  const svcDb = opts.wrapDb ? opts.wrapDb(ports.db) : ports.db;
  const svc: DownloadService = createDownloadService({
    ports,
    db: svcDb,
    images,
    settings,
    chapters: {
      pages: async (id) => {
        const err = pageErrors.get(id);
        if (err) throw err;
        return pagesFor(id);
      },
    },
    sources: createSourceLookup(ports.db),
    rng: () => 0,
  });
  const events: DownloadEvent[] = [];
  svc.subscribe((e) => events.push(e));

  /** Polls `cond`, optionally moving the fake clock, until it holds. */
  const until = async (cond: () => boolean | Promise<boolean>, advance = 0) => {
    for (let i = 0; i < 3000; i++) {
      if (await cond()) return;
      if (advance) await clock.advance(advance);
      await tick();
    }
    throw new Error(`condition never held; status ${JSON.stringify(svc.status())}`);
  };
  const settle = async (n = 30) => {
    for (let i = 0; i < n; i++) await tick();
  };
  const row = async (chapterId: number) => (await ports.db.query<{ state: string; error: string | null; attempts: number; page_count: number | null; bytes: number }>('SELECT * FROM download WHERE chapter_id = ?', [chapterId]))[0];
  const downloaded = async (chapterId: number) => ((await ports.db.query<{ downloaded: number }>('SELECT downloaded FROM chapter WHERE id = ?', [chapterId]))[0] as { downloaded: number }).downloaded;
  const pageRows = async (chapterId: number) => ports.db.query<{ idx: number; file: string; mime: string; bytes: number }>('SELECT p.idx, p.file, p.mime, p.bytes FROM download_page p JOIN download d ON d.id = p.download_id WHERE d.chapter_id = ? ORDER BY p.idx', [chapterId]);
  const dirFiles = async (chapterId: number) => ports.files.list(`downloads/${await mangaOf(chapterId)}/${chapterId}`);
  const isDone = (chapterId: number) => async () => (await row(chapterId))?.state === 'done';
  const isFailed = (chapterId: number) => async () => (await row(chapterId))?.state === 'failed';
  return { ports, db: ports.db, settings, svc, events, addChapters, pagesOf, pageErrors, pageCount, hold, setAnswer: (a: typeof answer) => (answer = a), callsFor, callCount, until, settle, row, downloaded, pageRows, dirFiles, isDone, isFailed, clock };
}

describe('enqueue', () => {
  it('skips a chapter that is already done or queued and reports the reason', async () => {
    const t = await setup();
    const [c1, c2] = await t.addChapters(1, 2);
    expect(await t.svc.enqueue([c1 as number])).toEqual({ queued: 1, skipped: [] });
    await t.until(t.isDone(c1 as number));
    t.svc.pause();
    expect(await t.svc.enqueue([c2 as number])).toEqual({ queued: 1, skipped: [] });
    expect(await t.svc.enqueue([c1 as number, c2 as number])).toEqual({
      queued: 0,
      skipped: [
        { chapterId: c1, reason: 'DONE' },
        { chapterId: c2, reason: 'QUEUED' },
      ],
    });
  });

  it('skips a chapter of a revoked source with SOURCE_DISABLED and an unknown id with NOT_FOUND', async () => {
    const t = await setup();
    const [c1] = await t.addChapters(1, 1);
    const [c2] = await t.addChapters(2, 1);
    await t.db.exec('UPDATE source_pkg SET enabled = 0 WHERE id = 2');
    const r = await t.svc.enqueue([c1 as number, c2 as number, 9999]);
    expect(r.queued).toBe(1);
    expect(r.skipped).toEqual([
      { chapterId: c2, reason: 'SOURCE_DISABLED' },
      { chapterId: 9999, reason: 'NOT_FOUND' },
    ]);
  });

  it('a source whose repository key changed is SOURCE_DISABLED too', async () => {
    const t = await setup();
    const [c1] = await t.addChapters(1, 1);
    await t.db.exec('UPDATE repo SET key_changed = 1 WHERE id = 1');
    expect((await t.svc.enqueue([c1 as number])).skipped).toEqual([{ chapterId: c1, reason: 'SOURCE_DISABLED' }]);
  });

  it('enqueue of 500 chapters is one transaction', async () => {
    let transactions = 0;
    const t = await setup({
      wrapDb: (db) =>
        new Proxy(db, {
          get(target, prop, receiver) {
            const v = Reflect.get(target, prop, receiver) as unknown;
            if (prop !== 'transaction') return v;
            return (...args: unknown[]) => {
              transactions++;
              return (v as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        }),
    });
    const ids = await t.addChapters(1, 500);
    t.svc.pause();
    transactions = 0;
    expect(await t.svc.enqueue(ids)).toMatchObject({ queued: 500, skipped: [] });
    expect(transactions).toBe(1);
    expect(t.svc.status().queued).toBe(500);
  });

  it('rows are ordered by priority then queued time', async () => {
    const t = await setup();
    const [c1, c2, c3] = (await t.addChapters(1, 3)) as [number, number, number];
    t.svc.pause();
    await t.svc.enqueue([c1]);
    await t.clock.advance(10);
    await t.svc.enqueue([c2]);
    await t.clock.advance(10);
    await t.svc.enqueue([c3], { priority: 5 });
    expect((await t.svc.list()).map((i) => i.chapterId)).toEqual([c3, c1, c2]);
  });

  it('list reports series, chapter and source names with progress', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    expect(await t.svc.list()).toEqual([
      { chapterId: c1, mangaId: 1, mangaTitle: 'Series 1', chapterName: `Chapter ${c1}`, sourceName: 'Source 1', state: 'done', pagesDone: 3, pageCount: 3, bytes: 300, error: null },
    ]);
  });
});

describe('scheduling', () => {
  it('two chapters of one source never run together', async () => {
    const t = await setup();
    const [c1, c2] = (await t.addChapters(1, 2)) as [number, number];
    const release = t.hold((c) => c === c1);
    await t.svc.enqueue([c1, c2]);
    await t.until(() => t.callsFor(c1, 1) > 0);
    await t.settle();
    await t.clock.advance(5000);
    await t.settle();
    expect(t.svc.status().running).toBe(1);
    expect(t.callCount.has(`${c2}/1`)).toBe(false);
    release();
    await t.until(t.isDone(c1));
    await t.until(t.isDone(c2), 100);
  });

  it('two chapters of different sources run together, up to 2 overall', async () => {
    const t = await setup();
    const [a] = (await t.addChapters(1, 1)) as [number];
    const [b] = (await t.addChapters(2, 1)) as [number];
    const [c] = (await t.addChapters(3, 1)) as [number];
    const release = t.hold(() => true);
    await t.svc.enqueue([a, b, c]);
    await t.until(() => t.svc.status().running === 2);
    await t.settle();
    expect(t.svc.status()).toMatchObject({ running: 2, queued: 1 });
    expect(t.callCount.has(`${c}/1`)).toBe(false);
    release();
    await t.until(t.isDone(c), 100);
  });

  it('a second chapter of one source starts at least 1000 ms after the first finished', async () => {
    const t = await setup();
    const [c1, c2] = (await t.addChapters(1, 2)) as [number, number];
    const release = t.hold((c) => c === c1);
    await t.svc.enqueue([c1, c2]);
    await t.until(() => t.callsFor(c1, 1) > 0);
    release();
    await t.until(t.isDone(c1));
    await t.settle();
    await t.clock.advance(999);
    await t.settle();
    expect(t.callCount.has(`${c2}/1`)).toBe(false);
    await t.clock.advance(1);
    await t.until(() => t.callsFor(c2, 1) > 0);
    await t.until(t.isDone(c2));
  });
});

describe('fetching pages', () => {
  it('pages are written as 0001.<ext> from the sniffed type, with one row per page', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.setAnswer((_c, idx) => ({ body: idx === 1 ? bytes(JPEG, 60) : bytes(PNG, 40) }));
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    expect((await t.dirFiles(c1)).sort()).toEqual(['0001.jpg', '0002.png', '0003.png']);
    expect(await t.pageRows(c1)).toEqual([
      { idx: 1, file: '0001.jpg', mime: 'image/jpeg', bytes: 60 },
      { idx: 2, file: '0002.png', mime: 'image/png', bytes: 40 },
      { idx: 3, file: '0003.png', mime: 'image/png', bytes: 40 },
    ]);
    expect(await t.row(c1)).toMatchObject({ state: 'done', page_count: 3, bytes: 140 });
  });

  it('a page that is HTML fails the chapter with BAD_PAGE and leaves no temp file', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.setAnswer((_c, idx) => (idx === 2 ? { body: new TextEncoder().encode('<!DOCTYPE html><html>blocked</html>') } : {}));
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect(await t.row(c1)).toMatchObject({ state: 'failed', error: 'bad page 2', attempts: 0 });
    expect((await t.dirFiles(c1)).filter((f) => f.endsWith('.partial'))).toEqual([]);
    expect(await t.downloaded(c1)).toBe(0);
  });

  it('a page over 10 MB (the loader limit) fails the chapter', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.setAnswer((_c, idx) => (idx === 1 ? { body: bytes(PNG, 1001) } : {}));
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect((await t.row(c1))?.error).toBe('bad page 1');
  });

  it('a non-https page url is rejected and nothing is requested', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pagesOf.set(c1, [{ url: 'http://img1.example.invalid/c1/1.png' }]);
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect(t.ports.http.calls).toEqual([]);
    expect((await t.row(c1))?.attempts).toBe(0);
  });

  it('a page host outside the source domains fails without retries', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pagesOf.set(c1, [{ url: 'https://other.example.invalid/c1/1.png' }]);
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect(await t.row(c1)).toMatchObject({ attempts: 0 });
    expect(t.ports.http.calls).toEqual([]);
  });

  it('an empty page list fails with NO_PAGES', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pagesOf.set(c1, []);
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect((await t.row(c1))?.error).toBe('no pages');
  });
});

describe('completion', () => {
  it('chapter.downloaded is set only after every page row exists', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 2);
    const release = t.hold((_c, idx) => idx === 2);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.pageRows(c1)).length === 1);
    await t.settle();
    expect(await t.downloaded(c1)).toBe(0);
    release();
    await t.until(t.isDone(c1));
    expect(await t.downloaded(c1)).toBe(1);
    expect((await t.pageRows(c1)).length).toBe(2);
  });

  it('a failure after the last page but before the completion transaction leaves downloaded 0', async () => {
    // Transactions in order: enqueue (1), one per page row (2 and 3), completion (4).
    const t = await setup({ wrapDb: (db) => failOn(db, 'transaction', 4) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 2);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.row(c1))?.state !== 'running' && (await t.pageRows(c1)).length === 2);
    expect(await t.downloaded(c1)).toBe(0);
    expect((await t.row(c1))?.state).not.toBe('done');
    expect((await t.pageRows(c1)).length).toBe(2);
  });
});

describe('retries', () => {
  it('a timeout is retried at 2 s, 10 s and 30 s then fails after 3 attempts', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    t.setAnswer(() => new HttpTimeoutError());
    await t.svc.enqueue([c1]);
    const calls = () => t.ports.http.calls.length;
    await t.until(() => calls() === 1);
    for (const [wait, expected] of [[2000, 2], [10_000, 3], [30_000, 4]] as const) {
      await t.settle();
      await t.clock.advance(wait - 1);
      await t.settle();
      expect(calls()).toBe(expected - 1);
      await t.clock.advance(1);
      await t.until(() => calls() === expected);
    }
    await t.until(t.isFailed(c1));
    expect(await t.row(c1)).toMatchObject({ state: 'failed', error: 'timeout', attempts: 3 });
    await t.clock.advance(60_000);
    await t.settle();
    expect(calls()).toBe(4);
  });

  it('a 429 is retried and a 404 is not', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    const [c2] = (await t.addChapters(2, 1)) as [number];
    t.pageCount.set(c1, 1);
    t.pageCount.set(c2, 1);
    t.setAnswer((c, _i, call) => (c === c1 ? (call === 1 ? { status: 429 } : {}) : { status: 404 }));
    await t.svc.enqueue([c1, c2]);
    await t.until(t.isFailed(c2));
    expect(await t.row(c2)).toMatchObject({ attempts: 0 });
    expect(t.callsFor(c2, 1)).toBe(1);
    await t.until(t.isDone(c1), 2000);
    expect(t.callsFor(c1, 1)).toBe(2);
  });

  it('a 5xx is retried', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    t.setAnswer((_c, _i, call) => (call === 1 ? { status: 503 } : {}));
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1), 2000);
    expect(t.callsFor(c1, 1)).toBe(2);
  });

  it('retry() re-queues a failed chapter with attempts reset', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    t.setAnswer(() => ({ status: 404 }));
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    t.setAnswer(() => ({}));
    await t.svc.retry([c1]);
    await t.until(t.isDone(c1), 1000);
    expect(await t.row(c1)).toMatchObject({ state: 'done', attempts: 0, error: null });
  });

  it('a revoked source fails its queued chapters without retries and other sources keep going', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    const [c2] = (await t.addChapters(2, 1)) as [number];
    t.svc.pause();
    await t.svc.enqueue([c1, c2]);
    await t.db.exec('UPDATE source_pkg SET enabled = 0 WHERE id = 1');
    t.svc.resume();
    await t.until(t.isFailed(c1));
    expect(await t.row(c1)).toMatchObject({ error: 'source disabled', attempts: 0 });
    expect(t.callCount.has(`${c1}/1`)).toBe(false);
    await t.until(t.isDone(c2), 100);
  });

  it('SourceDisabledError from the page list fails the chapter without retries', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageErrors.set(c1, new SourceDisabledError());
    await t.svc.enqueue([c1]);
    await t.until(t.isFailed(c1));
    expect(await t.row(c1)).toMatchObject({ error: 'source disabled', attempts: 0 });
  });
});

describe('pause, resume and blocks', () => {
  it('pause aborts in-flight requests and keeps finished pages; resume does not refetch finished ones', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 4);
    const release = t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c1]);
    await t.until(() => t.callsFor(c1, 3) > 0 && t.callsFor(c1, 4) > 0);
    t.svc.pause();
    await t.until(() => t.svc.status().running === 0);
    expect(t.svc.status().blockedBy).toBe('PAUSED');
    expect((await t.pageRows(c1)).map((p) => p.idx)).toEqual([1, 2]);
    expect(await t.row(c1)).toMatchObject({ state: 'queued', error: null, attempts: 0 });
    expect(await t.downloaded(c1)).toBe(0);
    release();
    t.svc.resume();
    await t.until(t.isDone(c1), 100);
    expect([1, 2, 3, 4].map((i) => t.callsFor(c1, i))).toEqual([1, 1, 2, 2]);
    expect(await t.downloaded(c1)).toBe(1);
  });

  it('a changed page count on resume restarts from page 1 and deletes the old pages', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 4);
    const release = t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c1]);
    await t.until(() => t.callsFor(c1, 3) > 0 && t.callsFor(c1, 4) > 0);
    t.svc.pause();
    await t.until(() => t.svc.status().running === 0);
    t.pageCount.set(c1, 3);
    release();
    t.svc.resume();
    await t.until(t.isDone(c1), 100);
    expect((await t.dirFiles(c1)).sort()).toEqual(['0001.png', '0002.png', '0003.png']);
    expect((await t.pageRows(c1)).map((p) => p.idx)).toEqual([1, 2, 3]);
    expect(await t.row(c1)).toMatchObject({ page_count: 3, bytes: 300 });
    expect(t.callsFor(c1, 1)).toBe(2);
  });

  it('offline blocks and lifting it resumes', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 4);
    const release = t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c1]);
    await t.until(() => t.callsFor(c1, 3) > 0);
    t.svc.setNetwork({ online: false, unmetered: false });
    await t.until(() => t.svc.status().running === 0);
    expect(t.svc.status().blockedBy).toBe('OFFLINE');
    expect((await t.row(c1))?.state).toBe('queued');
    release();
    t.svc.setNetwork({ online: true, unmetered: true });
    await t.until(t.isDone(c1), 100);
    expect(t.svc.status().blockedBy).toBeNull();
  });

  it('WIFI_ONLY blocks on a metered connection and not when the setting is off', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.list(); // lets the service read its settings
    t.svc.setNetwork({ online: true, unmetered: false });
    await t.svc.enqueue([c1]);
    await t.settle();
    expect(t.svc.status().blockedBy).toBe('WIFI_ONLY');
    expect(t.ports.http.calls).toEqual([]);
    await t.settings.set('downloadWifiOnly', false);
    await t.until(t.isDone(c1), 100);
    expect(t.svc.status().blockedBy).toBeNull();
  });

  it('offline wins over wifi-only, and pause wins over both', async () => {
    const t = await setup();
    await t.svc.list();
    t.svc.setNetwork({ online: false, unmetered: false });
    expect(t.svc.status().blockedBy).toBe('OFFLINE');
    t.svc.pause();
    expect(t.svc.status().blockedBy).toBe('PAUSED');
    t.svc.resume();
    expect(t.svc.status().blockedBy).toBe('OFFLINE');
  });

  it('status counts queued, running and failed chapters', async () => {
    const t = await setup();
    const [c1, c2] = (await t.addChapters(1, 2)) as [number, number];
    t.pageCount.set(c1, 1);
    t.setAnswer((c) => (c === c1 ? { status: 404 } : {}));
    t.svc.pause();
    await t.svc.enqueue([c1, c2]);
    expect(t.svc.status()).toEqual({ running: 0, queued: 2, failed: 0, blockedBy: 'PAUSED' });
    t.svc.resume();
    await t.until(t.isFailed(c1));
    await t.settle();
    expect(t.svc.status()).toMatchObject({ failed: 1 });
  });

  it('events arrive in order: queued, progress, done', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    await t.settle();
    const types = t.events.filter((e) => e.chapterId === c1).map((e) => e.type);
    expect(types[0]).toBe('queued');
    expect(types.at(-1)).toBe('done');
    expect(types.filter((x) => x === 'progress').length).toBe(3);
    expect(types.indexOf('progress')).toBeGreaterThan(types.indexOf('queued'));
    expect(types.lastIndexOf('progress')).toBeLessThan(types.indexOf('done'));
  });

  it('blocked and unblocked events carry the reason', async () => {
    const t = await setup();
    t.svc.pause();
    t.svc.resume();
    expect(t.events).toEqual([{ type: 'blocked', blockedBy: 'PAUSED' }, { type: 'unblocked' }]);
  });

  it('cancel removes the row and the partial files, and stops the request', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 4);
    t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c1]);
    await t.until(() => t.callsFor(c1, 3) > 0);
    await t.svc.cancel([c1]);
    expect(await t.row(c1)).toBeUndefined();
    expect(await t.pageRows(c1)).toEqual([]);
    expect(await t.dirFiles(c1)).toEqual([]);
    expect(await t.downloaded(c1)).toBe(0);
    expect(t.svc.status()).toMatchObject({ running: 0, queued: 0 });
  });

  it('cancel of a finished chapter deletes its pages and sets downloaded 0', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    await t.svc.cancel([c1]);
    expect(await t.dirFiles(c1)).toEqual([]);
    expect(await t.downloaded(c1)).toBe(0);
    expect(await t.svc.list()).toEqual([]);
  });
});
