import type { SManga } from '@ostrel/shared';
import type { ImageService, LibraryService, SettingsService } from '../core-api';
import type { Ports } from '../ports';
import { CategoryNotFoundError, MangaNotFoundError, NotInLibraryError, SourceNotFoundError } from './errors';
import { buildLibraryQuery } from './query';
import { toLibraryItem, toManga, type LibraryRow, type MangaRow } from './rows';

export type LibraryOptions = {
  /** When given, a query that leaves `hideNsfw` unset takes it from the `hideNsfw` setting. */
  settings?: Pick<SettingsService, 'get'>;
  /** When given, a series' cover is pinned in the image cache while the series is in the library. */
  images?: Pick<ImageService, 'pin'>;
};

export function createLibraryService(ports: Pick<Ports, 'db' | 'clock'>, options: LibraryOptions = {}): LibraryService {
  const { db, clock } = ports;

  /** The database change, in one transaction. */
  const changeInLibrary = (mangaId: number, value: boolean, categoryIds?: number[]): Promise<void> =>
    db.transaction(async (tx) => {
      if ((await tx.query('SELECT 1 FROM manga WHERE id = ?', [mangaId])).length === 0) throw new MangaNotFoundError(mangaId);

      if (!value) {
        await tx.exec('UPDATE manga SET in_library = 0, added_at = NULL WHERE id = ?', [mangaId]);
        await tx.exec('DELETE FROM manga_category WHERE manga_id = ?', [mangaId]);
        return;
      }

      const ids = categoryIds ? [...new Set(categoryIds)] : undefined;
      if (ids && ids.length > 0) {
        const found = await tx.query<{ id: number }>(`SELECT id FROM category WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
        const have = new Set(found.map((r) => r.id));
        const missing = ids.find((id) => !have.has(id));
        if (missing !== undefined) throw new CategoryNotFoundError(missing);
      }

      // added_at is stamped when the series enters the library, not on every call.
      await tx.exec('UPDATE manga SET added_at = CASE WHEN in_library = 1 THEN added_at ELSE ? END, in_library = 1 WHERE id = ?', [clock.now().getTime(), mangaId]);
      if (ids) {
        await tx.exec('DELETE FROM manga_category WHERE manga_id = ?', [mangaId]);
        for (const id of ids) await tx.exec('INSERT INTO manga_category(manga_id, category_id) VALUES (?, ?)', [mangaId, id]);
      }
    });

  /** Throws unless the series exists, and unless every category does. Returns the ids without duplicates. */
  const checkedIds = async (tx: { query<T>(sql: string, params?: unknown[]): Promise<T[]> }, ids: number[]): Promise<number[]> => {
    const unique = [...new Set(ids)];
    if (unique.length > 0) {
      const found = await tx.query<{ id: number }>(`SELECT id FROM category WHERE id IN (${unique.map(() => '?').join(',')})`, unique);
      const have = new Set(found.map((r) => r.id));
      const missing = unique.find((id) => !have.has(id));
      if (missing !== undefined) throw new CategoryNotFoundError(missing);
    }
    return unique;
  };

  const api: LibraryService = {
    async removeAllFromSource(pkgRowId) {
      const rows = await db.query<{ id: number }>('SELECT m.id AS id FROM manga m JOIN source s ON s.id = m.source_id WHERE s.source_pkg_id = ? AND m.in_library = 1', [pkgRowId]);
      for (const r of rows) await api.setInLibrary(r.id, false); // the same path as removing one series, so covers are unpinned too
      return rows.length;
    },

    async categoryIdsOf(mangaId) {
      if ((await db.query('SELECT 1 FROM manga WHERE id = ?', [mangaId])).length === 0) throw new MangaNotFoundError(mangaId);
      return (await db.query<{ category_id: number }>('SELECT category_id FROM manga_category WHERE manga_id = ? ORDER BY category_id', [mangaId])).map((r) => r.category_id);
    },

    setCategories: (mangaId, categoryIds) =>
      db.transaction(async (tx) => {
        const row = await tx.query<{ in_library: number }>('SELECT in_library FROM manga WHERE id = ?', [mangaId]);
        if (row.length === 0) throw new MangaNotFoundError(mangaId);
        if (row[0]?.in_library !== 1) throw new NotInLibraryError(mangaId);
        const ids = await checkedIds(tx, categoryIds);
        await tx.exec('DELETE FROM manga_category WHERE manga_id = ?', [mangaId]);
        for (const id of ids) await tx.exec('INSERT INTO manga_category(manga_id, category_id) VALUES (?, ?)', [mangaId, id]);
      }),

    upsertFromSource: (sourceId, s: SManga) =>
      db.transaction(async (tx) => {
        const src = await tx.query<{ content_type: string }>('SELECT p.content_type AS content_type FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id WHERE s.id = ?', [sourceId]);
        if (src.length === 0) throw new SourceNotFoundError(sourceId);

        const [old] = await tx.query<MangaRow>('SELECT * FROM manga WHERE source_id = ? AND remote_key = ?', [sourceId, s.key]);
        if (!old) {
          await tx.exec(
            `INSERT INTO manga(source_id, remote_key, content_type, title, cover_url, author, artist, description, status, genres_json, update_strategy)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [sourceId, s.key, src[0]?.content_type, s.title, s.coverUrl ?? null, s.author ?? null, s.artist ?? null, s.description ?? null, s.status ?? 'unknown', JSON.stringify(s.genres ?? []), s.updateStrategy ?? 'always'],
          );
        } else {
          // A list-only sighting carries few fields: whatever the source left out keeps its stored value.
          await tx.exec(
            `UPDATE manga SET title = ?, cover_url = ?, author = ?, artist = ?, description = ?, status = ?, genres_json = ?, update_strategy = ? WHERE id = ?`,
            [
              s.title,
              s.coverUrl ?? old.cover_url,
              s.author ?? old.author,
              s.artist ?? old.artist,
              s.description ?? old.description,
              s.status ?? old.status,
              s.genres ? JSON.stringify(s.genres) : old.genres_json,
              s.updateStrategy ?? old.update_strategy,
              old.id,
            ],
          );
        }
        const [row] = await tx.query<MangaRow>('SELECT * FROM manga WHERE source_id = ? AND remote_key = ?', [sourceId, s.key]);
        return toManga(row as MangaRow);
      }),

    setInLibrary: async (mangaId, value, categoryIds) => {
      await changeInLibrary(mangaId, value, categoryIds);
      // After the change is committed; a cover that cannot be pinned must not undo or fail it (it is only a cache hint).
      const [m] = await db.query<{ source_id: number; cover_url: string | null }>('SELECT source_id, cover_url FROM manga WHERE id = ?', [mangaId]);
      if (m?.cover_url) await options.images?.pin([{ sourceId: m.source_id, url: m.cover_url }], value).catch(() => undefined);
    },

    async list(query) {
      const hideNsfw = query.hideNsfw ?? (await options.settings?.get('hideNsfw'));
      const { sql, params } = buildLibraryQuery({ ...query, hideNsfw });
      return (await db.query<LibraryRow>(sql, params)).map(toLibraryItem);
    },
  };
  return api;
}
