import type { Ports } from '../ports';
import type { SettingsService, UpdateItem } from '../core-api';

type Row = {
  chapter_id: number;
  manga_id: number;
  title: string;
  cover_url: string | null;
  chapter_name: string;
  source_name: string;
  found_at: number;
  read: number;
  downloaded: number;
};

const MAX_LIMIT = 200;

/**
 * The Updates feed: chapters a library refresh found after the first fetch of their series (`found_at` set), newest first,
 * for series still in the library, honoring the hideNsfw setting. `before` is a `found_at` cursor (exclusive): two chapters with
 * the same `found_at` that straddle a page boundary could be skipped (the same trade-off as the history list, accepted for now).
 */
export function createFeed(ports: Pick<Ports, 'db'>, deps: { settings: Pick<SettingsService, 'get'> }): { feed(opts: { unreadOnly?: boolean; before?: number; limit: number }): Promise<UpdateItem[]> } {
  const { db } = ports;
  return {
    async feed(opts) {
      const where = ['c.found_at IS NOT NULL', 'm.in_library = 1'];
      const params: unknown[] = [];
      if (opts.before !== undefined) {
        where.push('c.found_at < ?');
        params.push(opts.before);
      }
      if (opts.unreadOnly) where.push('c.read = 0');
      if (await deps.settings.get('hideNsfw')) where.push("p.content_warning = 'safe'");
      const limit = Math.min(Math.max(Math.trunc(Number.isFinite(opts.limit) ? opts.limit : 50), 1), MAX_LIMIT);
      const rows = await db.query<Row>(
        `SELECT c.id AS chapter_id, m.id AS manga_id, m.title AS title, m.cover_url AS cover_url, c.name AS chapter_name, s.name AS source_name,
                c.found_at AS found_at, c.read AS read, c.downloaded AS downloaded
         FROM chapter c JOIN manga m ON m.id = c.manga_id JOIN source s ON s.id = m.source_id JOIN source_pkg p ON p.id = s.source_pkg_id
         WHERE ${where.join(' AND ')}
         ORDER BY c.found_at DESC, c.manga_id, c.position, c.id LIMIT ?`,
        [...params, limit],
      );
      return rows.map((r) => ({
        chapterId: r.chapter_id,
        mangaId: r.manga_id,
        mangaTitle: r.title,
        coverUrl: r.cover_url,
        chapterName: r.chapter_name,
        sourceName: r.source_name,
        foundAt: r.found_at,
        read: r.read === 1,
        downloaded: r.downloaded === 1,
      }));
    },
  };
}
