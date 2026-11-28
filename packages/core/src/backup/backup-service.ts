import type { BackupService } from '../core-api';
import type { Ports } from '../ports';
import { BACKUP_FORMAT, BACKUP_VERSION, cleanCategories, cleanRepos, parseBackup, type BackupFile, type BackupHistoryEntry, type BackupLibraryEntry, type SourceRef } from './format';

type SourceCols = { signing_key: string; pkg_id: string; source_key: string };
const ref = (r: SourceCols): SourceRef => ({ signingKey: r.signing_key, pkgId: r.pkg_id, sourceKey: r.source_key });

type LibraryRow = SourceCols & {
  id: number;
  remote_key: string;
  content_type: string;
  title: string;
  cover_url: string | null;
  author: string | null;
  artist: string | null;
  description: string | null;
  status: string;
  genres_json: string;
  update_strategy: string;
  added_at: number | null;
  reading_mode: string | null;
};

const genres = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : [];
  } catch {
    return [];
  }
};

const SOURCE_JOIN = 'JOIN source s ON s.id = m.source_id JOIN source_pkg p ON p.id = s.source_pkg_id';
const SOURCE_COLS = 'p.signing_key AS signing_key, p.pkg_id AS pkg_id, s.key AS source_key';

/**
 * Backup of what the user made: repository addresses, categories, library and history, naming sources by
 * {signingKey, pkgId, sourceKey}. It never holds secrets, cookies, settings, tokens, error text or package contents, and
 * restoring never adds a repository, installs a source or touches the network: the repositories come back as a list
 * the user re-adds through the consent flow. Phase 2 restores categories only; library and history come in Phase 6.
 */
export function createBackupService(ports: Pick<Ports, 'db' | 'clock'>): BackupService {
  const { db, clock } = ports;

  return {
    async export() {
      const repos = await db.query<{ url: string; name: string }>('SELECT url, name FROM repo ORDER BY id');
      const categories = await db.query<{ name: string; sort: number; hidden: number }>('SELECT name, sort, hidden FROM category ORDER BY sort, id');

      const rows = await db.query<LibraryRow>(
        `SELECT m.id AS id, m.remote_key AS remote_key, m.content_type AS content_type, m.title AS title, m.cover_url AS cover_url,
                m.author AS author, m.artist AS artist, m.description AS description, m.status AS status, m.genres_json AS genres_json,
                m.update_strategy AS update_strategy, m.added_at AS added_at, m.reading_mode AS reading_mode, ${SOURCE_COLS}
         FROM manga m ${SOURCE_JOIN} WHERE m.in_library = 1 ORDER BY p.signing_key, p.pkg_id, s.key, m.remote_key`,
      );
      const chapterRows = await db.query<{ manga_id: number; remote_key: string; read: number; bookmark: number; last_page_read: number }>(
        `SELECT c.manga_id AS manga_id, c.remote_key AS remote_key, c.read AS read, c.bookmark AS bookmark, c.last_page_read AS last_page_read
         FROM chapter c JOIN manga m ON m.id = c.manga_id
         WHERE m.in_library = 1 AND (c.read = 1 OR c.bookmark = 1 OR c.last_page_read > 0) ORDER BY c.manga_id, c.position, c.id`,
      );
      const memberRows = await db.query<{ manga_id: number; name: string }>(
        `SELECT mc.manga_id AS manga_id, c.name AS name FROM manga_category mc JOIN category c ON c.id = mc.category_id ORDER BY c.sort, c.id`,
      );
      const chaptersOf = new Map<number, BackupLibraryEntry['chapters']>();
      for (const c of chapterRows) {
        const list = chaptersOf.get(c.manga_id) ?? [];
        list.push({ remoteKey: c.remote_key, read: c.read === 1, bookmark: c.bookmark === 1, lastPageRead: c.last_page_read });
        chaptersOf.set(c.manga_id, list);
      }
      const categoriesOf = new Map<number, string[]>();
      for (const r of memberRows) categoriesOf.set(r.manga_id, [...(categoriesOf.get(r.manga_id) ?? []), r.name]);

      const library: BackupLibraryEntry[] = rows.map((r) => ({
        source: ref(r),
        remoteKey: r.remote_key,
        contentType: r.content_type,
        title: r.title,
        coverUrl: r.cover_url,
        author: r.author,
        artist: r.artist,
        description: r.description,
        status: r.status,
        genres: genres(r.genres_json),
        updateStrategy: r.update_strategy,
        addedAt: r.added_at,
        readingMode: r.reading_mode,
        categories: categoriesOf.get(r.id) ?? [],
        chapters: chaptersOf.get(r.id) ?? [],
      }));

      const historyRows = await db.query<SourceCols & { manga_key: string; chapter_key: string; day: number; read_at: number; duration_s: number }>(
        `SELECT h.day AS day, h.read_at AS read_at, h.duration_s AS duration_s, c.remote_key AS chapter_key, m.remote_key AS manga_key, ${SOURCE_COLS}
         FROM history h JOIN chapter c ON c.id = h.chapter_id JOIN manga m ON m.id = c.manga_id ${SOURCE_JOIN} ORDER BY h.read_at, h.id`,
      );
      const history: BackupHistoryEntry[] = historyRows.map((h) => ({ source: ref(h), mangaKey: h.manga_key, chapterKey: h.chapter_key, day: h.day, readAt: h.read_at, durationS: h.duration_s }));

      const file: BackupFile = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt: clock.now().toISOString(),
        repos,
        categories: categories.map((c) => ({ name: c.name, sort: c.sort, hidden: c.hidden === 1 })),
        library,
        history,
      };
      return new TextEncoder().encode(JSON.stringify(file));
    },

    async restore(data) {
      const parsed = parseBackup(data);
      const wanted = cleanCategories(parsed.categories);
      const have = new Set((await db.query<{ name: string }>('SELECT name FROM category')).map((r) => r.name.toLowerCase()));
      const existing = new Set((await db.query<{ url: string }>('SELECT url FROM repo')).map((r) => r.url));

      // All or nothing: a failure part-way leaves no half-restored category list.
      const created = await db.transaction(async (tx) => {
        let sort = ((await tx.query<{ top: number | null }>('SELECT MAX(sort) AS top FROM category'))[0]?.top ?? -1) + 1;
        let count = 0;
        for (const c of wanted) {
          if (have.has(c.name.toLowerCase())) continue;
          await tx.exec('INSERT INTO category(name, sort, hidden) VALUES (?, ?, ?)', [c.name, sort++, c.hidden ? 1 : 0]);
          count++;
        }
        return count;
      });

      return { library: 0, categories: created, history: 0, pendingRepos: cleanRepos(parsed.repos).filter((r) => !existing.has(r.url)) };
    },
  };
}
