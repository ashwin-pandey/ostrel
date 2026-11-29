import type { HistoryItem, HistorySeries, HistoryService, SettingsService } from '../core-api';
import type { Ports } from '../ports';
import { ChapterNotFoundError, InvalidValueError } from '../library/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LIMIT = 500;

/** The local calendar day number of an instant: whole days since 1970-01-01 in the device's own time zone. */
export function localDay(at: Date): number {
  return Math.floor((at.getTime() - at.getTimezoneOffset() * 60_000) / DAY_MS);
}

type Row = {
  id: number;
  chapter_id: number;
  manga_id: number;
  source_id: number;
  title: string;
  chapter_name: string;
  cover_url: string | null;
  read_at: number;
  duration_s: number;
};

const toItem = (r: Row): HistoryItem => ({
  id: r.id,
  chapterId: r.chapter_id,
  mangaId: r.manga_id,
  sourceId: r.source_id,
  mangaTitle: r.title,
  chapterName: r.chapter_name,
  coverUrl: r.cover_url,
  readAt: r.read_at,
  durationS: r.duration_s,
});

type SeriesRow = {
  manga_id: number;
  source_id: number;
  title: string;
  cover_url: string | null;
  chapter_id: number;
  chapter_name: string;
  last_page_read: number;
  read_at: number;
  chapters_read: number;
  duration_s: number;
};

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export type HistoryOptions = {
  /** Read for `incognito`. Without it incognito never applies. */
  settings?: Pick<SettingsService, 'get'>;
};

/** Reading history: one row per chapter per local day, with the time spent summed. */
export function createHistoryService(ports: Pick<Ports, 'db' | 'clock'>, options: HistoryOptions = {}): HistoryService {
  const { db, clock } = ports;

  return {
    async record(chapterId, durationS) {
      if (!Number.isFinite(durationS) || durationS < 0) throw new InvalidValueError('duration must be a number of seconds, zero or more');
      if (await options.settings?.get('incognito')) return;
      const seconds = Math.round(durationS);
      const now = clock.now();
      await db.transaction(async (tx) => {
        if ((await tx.query('SELECT 1 FROM chapter WHERE id = ?', [chapterId])).length === 0) throw new ChapterNotFoundError(chapterId);
        await tx.exec(
          `INSERT INTO history(chapter_id, day, read_at, duration_s) VALUES (?, ?, ?, ?)
           ON CONFLICT(chapter_id, day) DO UPDATE SET read_at = excluded.read_at, duration_s = history.duration_s + excluded.duration_s`,
          [chapterId, localDay(now), now.getTime(), seconds],
        );
      });
    },

    async list(opts) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (opts.before !== undefined) {
        where.push('h.read_at < ?');
        params.push(opts.before);
      }
      if (opts.search && opts.search !== '') {
        where.push("lower(m.title) LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(opts.search.toLowerCase())}%`);
      }
      const limit = Math.min(Math.max(Math.trunc(Number.isFinite(opts.limit) ? opts.limit : 50), 1), MAX_LIMIT);
      const rows = await db.query<Row>(
        `SELECT h.id AS id, h.chapter_id AS chapter_id, m.id AS manga_id, m.source_id AS source_id, m.title AS title,
                c.name AS chapter_name, m.cover_url AS cover_url, h.read_at AS read_at, h.duration_s AS duration_s
         FROM history h JOIN chapter c ON c.id = h.chapter_id JOIN manga m ON m.id = c.manga_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY h.read_at DESC, h.id DESC LIMIT ?`,
        [...params, limit],
      );
      return rows.map(toItem);
    },

    async listBySeries(opts) {
      // The row that counts for a series is its newest history row: the chapter read last.
      const where: string[] = [];
      const params: unknown[] = [];
      if (opts.before !== undefined) {
        where.push('h.read_at < ?');
        params.push(opts.before);
      }
      if (opts.search && opts.search !== '') {
        where.push("lower(m.title) LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(opts.search.toLowerCase())}%`);
      }
      const limit = Math.min(Math.max(Math.trunc(Number.isFinite(opts.limit) ? opts.limit : 50), 1), MAX_LIMIT);
      const rows = await db.query<SeriesRow>(
        `SELECT m.id AS manga_id, m.source_id AS source_id, m.title AS title, m.cover_url AS cover_url,
                c.id AS chapter_id, c.name AS chapter_name, c.last_page_read AS last_page_read, h.read_at AS read_at,
                (SELECT COUNT(DISTINCT h2.chapter_id) FROM history h2 JOIN chapter c2 ON c2.id = h2.chapter_id WHERE c2.manga_id = m.id) AS chapters_read,
                (SELECT COALESCE(SUM(h4.duration_s), 0) FROM history h4 JOIN chapter c4 ON c4.id = h4.chapter_id WHERE c4.manga_id = m.id) AS duration_s
         FROM history h JOIN chapter c ON c.id = h.chapter_id JOIN manga m ON m.id = c.manga_id
         WHERE h.id = (SELECT h3.id FROM history h3 JOIN chapter c3 ON c3.id = h3.chapter_id WHERE c3.manga_id = m.id ORDER BY h3.read_at DESC, h3.id DESC LIMIT 1)
         ${where.length ? `AND ${where.join(' AND ')}` : ''}
         ORDER BY h.read_at DESC, h.id DESC LIMIT ?`,
        [...params, limit],
      );
      return rows.map(
        (r): HistorySeries => ({ mangaId: r.manga_id, sourceId: r.source_id, mangaTitle: r.title, coverUrl: r.cover_url, chapterId: r.chapter_id, chapterName: r.chapter_name, lastPage: r.last_page_read, readAt: r.read_at, chaptersRead: r.chapters_read, durationS: r.duration_s }),
      );
    },

    async removeSeries(mangaId) {
      await db.exec('DELETE FROM history WHERE chapter_id IN (SELECT id FROM chapter WHERE manga_id = ?)', [mangaId]);
    },

    async remove(historyId) {
      await db.exec('DELETE FROM history WHERE id = ?', [historyId]);
    },

    async clear() {
      await db.exec('DELETE FROM history');
    },
  };
}
