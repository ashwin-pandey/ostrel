import type { HistoryItem, HistoryService, SettingsService } from '../core-api';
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

    async remove(historyId) {
      await db.exec('DELETE FROM history WHERE id = ?', [historyId]);
    },

    async clear() {
      await db.exec('DELETE FROM history');
    },
  };
}
