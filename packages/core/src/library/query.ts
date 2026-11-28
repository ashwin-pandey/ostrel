import type { LibraryQuery } from '../core-api';

export type BuiltQuery = { sql: string; params: unknown[] };

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** true keeps only matching series, false keeps only the others, undefined does not filter. */
const tri = (value: boolean | undefined, expr: string): string | null => (value === undefined ? null : value ? expr : `NOT (${expr})`);

/**
 * The whole library list in one statement: chapter counts and the last read time come from two grouped
 * subqueries, never from per-series queries. Series in a hidden category are still part of "All".
 */
export function buildLibraryQuery(q: LibraryQuery): BuiltQuery {
  const where: string[] = ['m.in_library = 1'];
  const params: unknown[] = [];

  if (q.categoryId != null) {
    where.push('m.id IN (SELECT manga_id FROM manga_category WHERE category_id = ?)');
    params.push(q.categoryId);
  }
  if (q.contentType) {
    where.push('m.content_type = ?');
    params.push(q.contentType);
  }
  if (q.languages && q.languages.length > 0) {
    where.push(`s.lang IN (${q.languages.map(() => '?').join(', ')})`);
    params.push(...q.languages);
  }
  if (q.hideNsfw) where.push("p.content_warning = 'safe'");
  if (q.search && q.search !== '') {
    where.push("lower(m.title) LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q.search.toLowerCase())}%`);
  }
  for (const cond of [
    tri(q.filters.downloaded, 'COALESCE(c.downloaded, 0) > 0'),
    tri(q.filters.unread, 'COALESCE(c.unread, 0) > 0'),
    tri(q.filters.started, 'COALESCE(c.started, 0) > 0'),
    tri(q.filters.completed, "m.status = 'completed'"),
  ]) {
    if (cond) where.push(cond);
  }

  const dir = q.direction === 'desc' ? 'DESC' : 'ASC';
  const byTitle = 'm.title COLLATE NOCASE ASC, m.id ASC';
  const order = {
    alpha: `m.title COLLATE NOCASE ${dir}, m.id ASC`,
    lastRead: `(h.last_read_at IS NULL), h.last_read_at ${dir}, ${byTitle}`,
    latestChapter: `(c.latest IS NULL), c.latest ${dir}, ${byTitle}`,
    unreadCount: `COALESCE(c.unread, 0) ${dir}, ${byTitle}`,
  }[q.sort];

  const sql = `SELECT m.*, COALESCE(c.unread, 0) AS unread_count, COALESCE(c.downloaded, 0) AS downloaded_count, h.last_read_at AS last_read_at
FROM manga m
JOIN source s ON s.id = m.source_id
JOIN source_pkg p ON p.id = s.source_pkg_id
LEFT JOIN (
  SELECT manga_id, SUM(read = 0) AS unread, SUM(downloaded) AS downloaded, SUM(read = 1 OR last_page_read > 0) AS started, MAX(uploaded_at) AS latest
  FROM chapter WHERE manga_id IN (SELECT id FROM manga WHERE in_library = 1) GROUP BY manga_id
) c ON c.manga_id = m.id
LEFT JOIN (
  SELECT ch.manga_id AS manga_id, MAX(hi.read_at) AS last_read_at
  FROM history hi JOIN chapter ch ON ch.id = hi.chapter_id
  WHERE ch.manga_id IN (SELECT id FROM manga WHERE in_library = 1) GROUP BY ch.manga_id
) h ON h.manga_id = m.id
WHERE ${where.join(' AND ')}
ORDER BY ${order}`;
  return { sql, params };
}
