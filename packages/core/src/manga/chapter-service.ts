import type { SChapter } from '@ostrel/shared';
import type { ChapterService, SettingsService, SourceService } from '../core-api';
import { downloadDir } from '../downloads/paths';
import { REASON } from '../downloads/reasons';
import type { Ports } from '../ports';
import { ChapterNotFoundError, InvalidValueError, NoPagesError } from '../library/errors';
import type { ChapterRow } from '../library/rows';
import { NoRunnerError, SourceError } from '../sources/errors';

/** Ids per statement: well under SQLite's variable limit (999 on older builds). */
const CHUNK = 500;

export type ChapterOptions = {
  /** Read for `incognito` and `incognitoSavesProgress`. Without it incognito never applies. */
  settings?: Pick<SettingsService, 'get'>;
  /** Source calls (`SourceService.invoke`). Without it `pages`, `novelContent` and `url` throw NoRunnerError. */
  invoke?: SourceService['invoke'];
  hooks?: {
    /** Told which chapters just became read (unread before). A failure here never fails the read itself. */
    afterRead?(chapterIds: number[]): Promise<void>;
  };
};

export function createChapterService(ports: Pick<Ports, 'db' | 'files'>, options: ChapterOptions = {}): ChapterService {
  const { db, files } = ports;

  const notifyRead = async (ids: number[]): Promise<void> => {
    if (ids.length === 0 || !options.hooks?.afterRead) return;
    try {
      await options.hooks.afterRead(ids);
    } catch {
      // the chapter is read either way; leftovers are cleaned up by download recovery
    }
  };

  /** The chapter as the source knows it, plus the source it belongs to. */
  async function forSource(chapterId: number): Promise<{ sourceId: number; chapter: SChapter }> {
    const [r] = await db.query<ChapterRow & { source_id: number }>('SELECT c.*, m.source_id AS source_id FROM chapter c JOIN manga m ON m.id = c.manga_id WHERE c.id = ?', [chapterId]);
    if (!r) throw new ChapterNotFoundError(chapterId);
    return {
      sourceId: r.source_id,
      chapter: {
        key: r.remote_key,
        name: r.name,
        ...(r.number !== null ? { number: r.number } : {}),
        ...(r.scanlator ? { scanlator: r.scanlator } : {}),
        ...(r.uploaded_at !== null ? { uploadedAt: r.uploaded_at } : {}),
      },
    };
  }
  const invoke = (): NonNullable<ChapterOptions['invoke']> => {
    if (!options.invoke) throw new NoRunnerError();
    return options.invoke;
  };

  /** Runs `sql` (with one `IN (...)` placeholder list at the end) over the ids in chunks, in one transaction. */
  async function forIds(ids: readonly number[], sql: (placeholders: string) => string, lead: unknown[]): Promise<void> {
    if (ids.length === 0) return;
    await db.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const part = ids.slice(i, i + CHUNK);
        await tx.exec(sql(part.map(() => '?').join(',')), [...lead, ...part]);
      }
    });
  }

  async function remotePages(chapterId: number) {
    const call = invoke();
    const { sourceId, chapter } = await forSource(chapterId);
    const pages = await call<Awaited<ReturnType<ChapterService['pages']>>>(sourceId, 'getPages', [chapter]);
    if (pages.length === 0) throw new NoPagesError(chapterId);
    return { sourceId, pages };
  }

  return {
    async pages(chapterId) {
      return (await remotePages(chapterId)).pages;
    },

    async pageRefs(chapterId) {
      const [r] = await db.query<{ downloaded: number; manga_id: number }>('SELECT c.downloaded, c.manga_id FROM chapter c WHERE c.id = ?', [chapterId]);
      if (!r) throw new ChapterNotFoundError(chapterId);
      if (r.downloaded === 1) {
        // Local first: no request and no source call, so it works offline and after the source is revoked.
        const [d] = await db.query<{ id: number; state: string; page_count: number | null }>('SELECT id, state, page_count FROM download WHERE chapter_id = ?', [chapterId]);
        if (d?.state === 'done') {
          const pages = await db.query<{ file: string; mime: string }>('SELECT file, mime FROM download_page WHERE download_id = ? ORDER BY idx', [d.id]);
          const dir = downloadDir(r.manga_id, chapterId);
          let intact = pages.length > 0 && (d.page_count === null || d.page_count === pages.length);
          for (const p of pages) if (intact && !(await files.stat(`${dir}/${p.file}`))) intact = false;
          if (intact) return pages.map((p) => ({ kind: 'local' as const, path: `${dir}/${p.file}`, mime: p.mime }));
        }
        // The chapter claims to be downloaded but its files are not all there: say so and read it remotely.
        await db.transaction(async (tx) => {
          if (d) await tx.exec("UPDATE download SET state = 'failed', error = ? WHERE id = ?", [REASON.FILES_MISSING, d.id]);
          await tx.exec('UPDATE chapter SET downloaded = 0 WHERE id = ?', [chapterId]);
        });
      }
      const { sourceId, pages } = await remotePages(chapterId);
      return pages.map((p) => ({
        kind: 'remote' as const,
        sourceId,
        url: p.url,
        ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}),
        ...(p.headers ? { headers: p.headers } : {}),
      }));
    },

    async novelContent(chapterId) {
      const call = invoke();
      const { sourceId, chapter } = await forSource(chapterId);
      const content = await call<Awaited<ReturnType<ChapterService['novelContent']>>>(sourceId, 'getNovelChapter', [chapter]);
      if (content.blocks.length === 0) throw new NoPagesError(chapterId);
      return content;
    },

    async url(chapterId) {
      const call = invoke();
      const { sourceId, chapter } = await forSource(chapterId);
      try {
        return await call<string>(sourceId, 'getChapterUrl', [chapter]);
      } catch (e) {
        if (e instanceof SourceError && e.code === 'NO_METHOD') return null;
        throw e;
      }
    },

    async setRead(ids, read) {
      if (!read) return forIds(ids, (p) => `UPDATE chapter SET read = 0, last_page_read = 0 WHERE id IN (${p})`, []);
      const becoming: number[] = [];
      if (options.hooks?.afterRead) {
        for (let i = 0; i < ids.length; i += CHUNK) {
          const part = ids.slice(i, i + CHUNK);
          const rows = await db.query<{ id: number }>(`SELECT id FROM chapter WHERE read = 0 AND id IN (${part.map(() => '?').join(',')})`, part);
          becoming.push(...rows.map((x) => x.id));
        }
      }
      await forIds(ids, (p) => `UPDATE chapter SET read = 1 WHERE id IN (${p})`, []);
      await notifyRead(becoming);
    },

    setBookmark: (ids, bookmark) => forIds(ids, (p) => `UPDATE chapter SET bookmark = ? WHERE id IN (${p})`, [bookmark ? 1 : 0]),

    async saveProgress(chapterId, page, totalPages) {
      if (!Number.isInteger(page) || page < 0) throw new InvalidValueError('page must be a whole number, zero or more');
      if (!Number.isInteger(totalPages) || totalPages < 1) throw new InvalidValueError('totalPages must be a whole number, one or more');
      if (options.settings && (await options.settings.get('incognito')) && !(await options.settings.get('incognitoSavesProgress'))) return;
      const last = totalPages - 1;
      const stored = Math.min(page, last);
      const becameRead = await db.transaction(async (tx) => {
        const [before] = await tx.query<{ read: number }>('SELECT read FROM chapter WHERE id = ?', [chapterId]);
        if (!before) throw new ChapterNotFoundError(chapterId);
        // Reaching the last page marks the chapter read; moving back later never un-reads it.
        await tx.exec('UPDATE chapter SET last_page_read = ?, read = CASE WHEN ? THEN 1 ELSE read END WHERE id = ?', [stored, stored >= last ? 1 : 0, chapterId]);
        return before.read === 0 && stored >= last;
      });
      if (becameRead) await notifyRead([chapterId]);
    },
  };
}
