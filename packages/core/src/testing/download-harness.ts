import type { Page } from '@ostrel/shared';
import { createCore } from '../core';
import type { DownloadEvent } from '../core-api';
import { createDownloadService, type DownloadQueue } from '../downloads/download-service';
import { recoverDownloads } from '../downloads/recover';
import { createSourceLookup } from '../downloads/source-lookup';
import { createImageLoader } from '../images/image-loader';
import { createGateway } from '../net/gateway';
import type { DbPort, FilePort, Ports } from '../ports';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts, type FakePorts } from './fakes';

// Test harness for the download service: fake ports, three sources, scripted pages and image answers, a simulated kill.
const KEY = 'a'.repeat(64);
const host = (n: number) => `img${n}.example.invalid`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytes = (head: number[], total: number) => Uint8Array.from({ length: total }, (_, i) => head[i] ?? 7);
const tick = () => new Promise<void>((r) => setImmediate(r));

type Answer = { status?: number; body?: Uint8Array } | Error;
type Held = { pred: (chapterId: number, idx: number) => boolean; gate: Promise<void> };

export type DownloadHarnessOptions = {
  sources?: number;
  /** Wraps the database the service uses (not the one the harness reads with). */
  wrapDb?: (db: DbPort) => DbPort;
  /** Wraps the files the service and its image loader use; the scripted http answers keep writing to the real ones. */
  wrapFiles?: (files: FilePort) => FilePort;
  /** Receives the technical detail of failed downloads. */
  log?: (message: string) => void;
};

export async function setupDownloads(opts: DownloadHarnessOptions = {}) {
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

  const settings = createSettingsService(ports);
  /** Free space the files report; tests change it to fill or free the disk. */
  const free = { bytes: 10 * 1024 ** 3 };
  const reporting: FilePort = { ...ports.files, freeBytes: async () => free.bytes };
  const events: DownloadEvent[] = [];
  const build = (db: DbPort, files: FilePort): DownloadQueue => {
    const portsHere = { ...ports, files } as FakePorts;
    const images = createImageLoader(portsHere, { maxImageBytes: 1000, gateway: createGateway(portsHere as Ports, { rate: { requests: 100_000, perMs: 1000 } }) });
    const service = createDownloadService({
      ports: portsHere,
      db,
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
      ...(opts.log ? { log: opts.log } : {}),
    });
    service.subscribe((e) => events.push(e));
    return service;
  };
  const svc: DownloadQueue = build(opts.wrapDb ? opts.wrapDb(ports.db) : ports.db, opts.wrapFiles ? opts.wrapFiles(reporting) : reporting);
  let current = svc;
  /** Simulates the app being killed and relaunched: the old service is abandoned where it stands (its hung call never returns), recovery runs, a fresh service starts on the same database and files. */
  const restart = async () => {
    const recovery = await recoverDownloads({ db: ports.db, files: ports.files });
    current = build(ports.db, reporting);
    return { svc: current, recovery };
  };

  /** Polls `cond`, optionally moving the fake clock, until it holds. */
  const until = async (cond: () => boolean | Promise<boolean>, advance = 0) => {
    for (let i = 0; i < 3000; i++) {
      if (await cond()) return;
      if (advance) await clock.advance(advance);
      await tick();
    }
    throw new Error(`condition never held; status ${JSON.stringify(current.status())}`);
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
  return { ports, db: ports.db, settings, svc, restart, free, build, events, addChapters, pagesOf, pageErrors, pageCount, hold, setAnswer: (a: typeof answer) => (answer = a), callsFor, callCount, until, settle, row, downloaded, pageRows, dirFiles, isDone, isFailed, clock };
}

