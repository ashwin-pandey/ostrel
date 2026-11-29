import type { SChapter } from '@ostrel/shared';
import { NotImplementedError, type ChapterService, type SettingsService, type SourceService } from '../core-api';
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
};

export function createChapterService(ports: Pick<Ports, 'db'>, options: ChapterOptions = {}): ChapterService {
  const { db } = ports;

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

  return {
    async pages(chapterId) {
      const call = invoke();
      const { sourceId, chapter } = await forSource(chapterId);
      const pages = await call<Awaited<ReturnType<ChapterService['pages']>>>(sourceId, 'getPages', [chapter]);
      if (pages.length === 0) throw new NoPagesError(chapterId);
      return pages;
    },

    // Phase 4 stub (T4.0): T4.3 replaces it. It throws so nothing can mistake a missing implementation for a working one.
    async pageRefs() {
      throw new NotImplementedError('core.chapters.pageRefs');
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

    setRead: (ids, read) =>
      read
        ? forIds(ids, (p) => `UPDATE chapter SET read = 1 WHERE id IN (${p})`, [])
        : forIds(ids, (p) => `UPDATE chapter SET read = 0, last_page_read = 0 WHERE id IN (${p})`, []),

    setBookmark: (ids, bookmark) => forIds(ids, (p) => `UPDATE chapter SET bookmark = ? WHERE id IN (${p})`, [bookmark ? 1 : 0]),

    async saveProgress(chapterId, page, totalPages) {
      if (!Number.isInteger(page) || page < 0) throw new InvalidValueError('page must be a whole number, zero or more');
      if (!Number.isInteger(totalPages) || totalPages < 1) throw new InvalidValueError('totalPages must be a whole number, one or more');
      if (options.settings && (await options.settings.get('incognito')) && !(await options.settings.get('incognitoSavesProgress'))) return;
      const last = totalPages - 1;
      const stored = Math.min(page, last);
      await db.transaction(async (tx) => {
        if ((await tx.query('SELECT 1 FROM chapter WHERE id = ?', [chapterId])).length === 0) throw new ChapterNotFoundError(chapterId);
        // Reaching the last page marks the chapter read; moving back later never un-reads it.
        await tx.exec('UPDATE chapter SET last_page_read = ?, read = CASE WHEN ? THEN 1 ELSE read END WHERE id = ?', [stored, stored >= last ? 1 : 0, chapterId]);
      });
    },
  };
}
