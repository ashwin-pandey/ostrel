import type { DbPort, FilePort } from '../ports';
import { DOWNLOADS_ROOT, downloadDir } from './paths';
import { REASON } from './reasons';

export type RecoveryResult = { removedFiles: number; fixedRows: number };

type Row = { id: number; chapter_id: number; manga_id: number; state: string };

async function countFiles(files: FilePort, dir: string): Promise<number> {
  let n = 0;
  for (const name of await files.list(dir)) {
    const child = `${dir}/${name}`;
    const stat = await files.stat(child);
    n += stat?.isDir ? await countFiles(files, child) : 1;
  }
  return n;
}

/**
 * Makes the downloads on disk and in the database agree again after a kill (and `storage.reconcile` runs it on request):
 * - `running` rows become `queued`;
 * - every `.partial` temp file and every page file without a `download_page` row is deleted;
 * - directories under `downloads/` with no `download` row are deleted;
 * - for each `done` row every page file is `stat`ed: a missing file (or a page row count that does not match) turns the
 *   row into `failed` ("Downloaded files are missing") and sets `chapter.downloaded = 0`;
 * - a chapter flagged `downloaded` without a finished download row is reset to 0.
 * `active` names chapters the queue is working on right now; they are left alone (reconcile while the queue runs).
 * Idempotent: a second run changes nothing.
 */
export async function recoverDownloads(deps: { db: DbPort; files: FilePort }, opts: { active?: ReadonlySet<number> } = {}): Promise<RecoveryResult> {
  const { db, files } = deps;
  const active = opts.active ?? new Set<number>();
  let removedFiles = 0;
  let fixedRows = 0;

  const rows = (await db.query<Row>('SELECT d.id, d.chapter_id, c.manga_id, d.state FROM download d JOIN chapter c ON c.id = d.chapter_id')).filter((r) => !active.has(r.chapter_id));

  // 1. A row left `running` was in flight when the app died.
  for (const r of rows) {
    if (r.state !== 'running') continue;
    await db.exec("UPDATE download SET state = 'queued' WHERE id = ?", [r.id]);
    r.state = 'queued';
    fixedRows++;
  }

  // 2. Temp files and page files nothing refers to; 4. finished chapters whose files are gone.
  for (const r of rows) {
    const dir = downloadDir(r.manga_id, r.chapter_id);
    const pages = await db.query<{ file: string }>('SELECT file FROM download_page WHERE download_id = ?', [r.id]);
    const known = new Set(pages.map((p) => p.file));
    for (const name of await files.list(dir)) {
      if (name.endsWith('.partial') || !known.has(name)) {
        await files.removeRecursive(`${dir}/${name}`);
        removedFiles++;
      }
    }
    if (r.state === 'done') {
      const [info] = await db.query<{ page_count: number | null }>('SELECT page_count FROM download WHERE id = ?', [r.id]);
      let intact = info?.page_count === null || info?.page_count === pages.length;
      for (const p of pages) if (intact && !(await files.stat(`${dir}/${p.file}`))) intact = false;
      if (!intact) {
        await db.transaction(async (tx) => {
          await tx.exec("UPDATE download SET state = 'failed', error = ? WHERE id = ?", [REASON.FILES_MISSING, r.id]);
          await tx.exec('UPDATE chapter SET downloaded = 0 WHERE id = ?', [r.chapter_id]);
        });
        fixedRows++;
      }
    }
  }

  // 3. Directories no download row owns.
  const owned = new Set((await db.query<{ chapter_id: number }>('SELECT chapter_id FROM download')).map((r) => r.chapter_id));
  for (const manga of await files.list(DOWNLOADS_ROOT)) {
    const mangaDir = `${DOWNLOADS_ROOT}/${manga}`;
    for (const chapter of await files.list(mangaDir)) {
      const id = Number(chapter);
      if (Number.isInteger(id) && (owned.has(id) || active.has(id))) continue;
      removedFiles += await countFiles(files, `${mangaDir}/${chapter}`);
      await files.removeRecursive(`${mangaDir}/${chapter}`);
    }
    if ((await files.list(mangaDir)).length === 0) await files.removeRecursive(mangaDir);
  }

  // 5. `downloaded` must never be set without a finished download.
  const stale = await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM chapter WHERE downloaded = 1 AND id NOT IN (SELECT chapter_id FROM download WHERE state = 'done')");
  if ((stale[0]?.n ?? 0) > 0) {
    await db.exec("UPDATE chapter SET downloaded = 0 WHERE downloaded = 1 AND id NOT IN (SELECT chapter_id FROM download WHERE state = 'done')");
    fixedRows += stale[0]?.n ?? 0;
  }

  return { removedFiles, fixedRows };
}
