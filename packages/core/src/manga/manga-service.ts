import type { SChapter, SManga } from '@ostrel/shared';
import type { Chapter, MangaService, SourceService } from '../core-api';
import { MangaNotFoundError } from '../library/errors';
import { mergeChapters } from '../library/merge-chapters';
import { toChapter, toManga, type ChapterRow, type MangaRow } from '../library/rows';
import type { Ports } from '../ports';
import { SourceError } from '../sources/errors';

export type MangaServiceOptions = { sources: Pick<SourceService, 'getMangaUpdate' | 'invoke'> };

/** What the source needs to identify a stored series (it never sees our ids). */
function toSManga(r: MangaRow): SManga {
  return {
    key: r.remote_key,
    title: r.title,
    ...(r.cover_url ? { coverUrl: r.cover_url } : {}),
    ...(r.author ? { author: r.author } : {}),
    ...(r.artist ? { artist: r.artist } : {}),
    ...(r.description ? { description: r.description } : {}),
  };
}

export function createMangaService(ports: Pick<Ports, 'db' | 'clock'>, options: MangaServiceOptions): MangaService {
  const { db, clock } = ports;

  async function row(mangaId: number): Promise<MangaRow> {
    const [r] = await db.query<MangaRow>('SELECT * FROM manga WHERE id = ?', [mangaId]);
    if (!r) throw new MangaNotFoundError(mangaId);
    return r;
  }
  const chapterRows = (mangaId: number) => db.query<ChapterRow>('SELECT * FROM chapter WHERE manga_id = ? ORDER BY position, id', [mangaId]);
  const load = async (mangaId: number): Promise<{ manga: ReturnType<typeof toManga>; chapters: Chapter[] }> => {
    const manga = toManga(await row(mangaId));
    return { manga, chapters: (await chapterRows(mangaId)).map(toChapter) };
  };

  return {
    get: load,

    async refresh(mangaId, opts = {}) {
      const want = { details: opts.details ?? true, chapters: opts.chapters ?? true };
      const old = await row(mangaId);
      // One source call; nothing below runs if it fails, so a failing source never changes stored data.
      const update = await options.sources.getMangaUpdate(old.source_id, toSManga(old), want);
      let newCount = 0;
      let hadChapters = false;

      await db.transaction(async (tx) => {
        const now = clock.now().getTime();
        if (want.details) {
          // Same rule as a list sighting: whatever the source leaves out keeps its stored value.
          const s = update.manga;
          await tx.exec(
            'UPDATE manga SET title = ?, cover_url = ?, author = ?, artist = ?, description = ?, status = ?, genres_json = ?, update_strategy = ? WHERE id = ?',
            [s.title, s.coverUrl ?? old.cover_url, s.author ?? old.author, s.artist ?? old.artist, s.description ?? old.description, s.status ?? old.status, s.genres ? JSON.stringify(s.genres) : old.genres_json, s.updateStrategy ?? old.update_strategy, mangaId],
          );
        }
        if (want.chapters) {
          const existing = (await tx.query<ChapterRow>('SELECT * FROM chapter WHERE manga_id = ?', [mangaId])).map(toChapter);
          hadChapters = existing.length > 0;
          const title = want.details ? update.manga.title : old.title;
          const m = mergeChapters(existing, update.chapters as SChapter[], now, { mangaTitle: title }); // throws EmptyChapterListError before any write of chapters
          for (const id of m.remove) await tx.exec('DELETE FROM chapter WHERE id = ?', [id]);
          for (const id of m.markMissing) await tx.exec('UPDATE chapter SET missing = 1 WHERE id = ?', [id]);
          for (const p of m.update) {
            const sets: string[] = [];
            const vals: unknown[] = [];
            const add = (col: string, v: unknown) => (sets.push(`${col} = ?`), vals.push(v));
            if (p.name !== undefined) add('name', p.name);
            if (p.number !== undefined) add('number', p.number);
            if (p.scanlator !== undefined) add('scanlator', p.scanlator);
            if (p.uploadedAt !== undefined) add('uploaded_at', p.uploadedAt);
            if (p.position !== undefined) add('position', p.position);
            if (p.missing !== undefined) add('missing', p.missing ? 1 : 0);
            await tx.exec(`UPDATE chapter SET ${sets.join(', ')} WHERE id = ?`, [...vals, p.id]);
          }
          for (const c of m.insert) {
            await tx.exec('INSERT INTO chapter(manga_id, remote_key, name, number, scanlator, uploaded_at, found_at, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [mangaId, c.remoteKey, c.name, c.number, c.scanlator, c.uploadedAt, c.foundAt, c.position]);
          }
          newCount = m.newCount;
        }
        if (newCount > 0 && hadChapters) await tx.exec('UPDATE manga SET last_new_chapter_at = ? WHERE id = ?', [now, mangaId]);
        await tx.exec('UPDATE manga SET last_checked_at = ? WHERE id = ?', [now, mangaId]);
      });

      return { ...(await load(mangaId)), newCount };
    },

    async setReadingMode(mangaId, mode) {
      await row(mangaId);
      await db.exec('UPDATE manga SET reading_mode = ? WHERE id = ?', [mode, mangaId]);
    },

    async url(mangaId) {
      const r = await row(mangaId);
      try {
        return await options.sources.invoke<string>(r.source_id, 'getMangaUrl', [toSManga(r)]);
      } catch (e) {
        if (e instanceof SourceError && e.code === 'NO_METHOD') return null;
        throw e;
      }
    },
  };
}
