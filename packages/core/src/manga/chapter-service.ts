import type { ChapterService, SettingsService } from '../core-api';
import type { Ports } from '../ports';
import { ChapterNotFoundError, InvalidValueError } from '../library/errors';

/** Ids per statement: well under SQLite's variable limit (999 on older builds). */
const CHUNK = 500;

export type ChapterOptions = {
  /** Read for `incognito` and `incognitoSavesProgress`. Without it incognito never applies. */
  settings?: Pick<SettingsService, 'get'>;
};

/** The parts of ChapterService that only need the database. `pages`, `novelContent` and `url` come with the invoker. */
export type ChapterStateService = Pick<ChapterService, 'setRead' | 'setBookmark' | 'saveProgress'>;

export function createChapterService(ports: Pick<Ports, 'db'>, options: ChapterOptions = {}): ChapterStateService {
  const { db } = ports;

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
