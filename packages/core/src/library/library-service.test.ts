import type { SManga } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import type { LibraryQuery } from '../core-api';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createCategoryService } from './categories';
import { CategoryNotFoundError, MangaNotFoundError, NotInLibraryError } from './errors';
import { createLibraryService } from './library-service';
import { createSettingsService } from '../settings/settings-service';

const KEY = 'a'.repeat(64);
const Q = (over: Partial<LibraryQuery> = {}): LibraryQuery => ({ filters: {}, sort: 'alpha', direction: 'asc', ...over });
const sm = (key: string, over: Partial<SManga> = {}): SManga => ({ key, title: `Title ${key}`, ...over });

/**
 * Sources: 1 and 2 are two sub-sources of one safe package; 3 belongs to a mixed package; 4 to an nsfw package;
 * 5 to a safe novel package.
 */
async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  const pkgs: [number, string, string, string][] = [
    [1, 'com.example.safe', 'safe', 'manga'],
    [2, 'com.example.mixed', 'mixed', 'manga'],
    [3, 'com.example.nsfw', 'nsfw', 'manga'],
    [4, 'com.example.novel', 'safe', 'novel'],
  ];
  for (const [id, pkg, warning, type] of pkgs) {
    await db.exec(
      "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_type,content_warning,domains_json,perms_json,signing_key) VALUES (?,1,?,1,1,?,?,?,'[]','[]',?)",
      [id, pkg, 'c'.repeat(64), type, warning, KEY],
    );
  }
  const sources: [number, number, string, string][] = [
    [1, 1, 'en', 'en'],
    [2, 1, 'es', 'es'],
    [3, 2, 'en', 'en'],
    [4, 3, 'en', 'en'],
    [5, 4, 'en', 'en'],
  ];
  for (const [id, pkgId, key, lang] of sources) await db.exec('INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (?,?,?,?,?)', [id, pkgId, key, `S${id}`, lang]);
  const library = createLibraryService(ports);
  const categories = createCategoryService(ports);
  return { ports, db, library, categories };
}

type Env = Awaited<ReturnType<typeof setup>>;

async function addChapters(env: Env, mangaId: number, flags: { read?: boolean; downloaded?: boolean; uploadedAt?: number }[]) {
  let i = 0;
  for (const f of flags) {
    await env.db.exec('INSERT INTO chapter(manga_id,remote_key,name,read,downloaded,uploaded_at,position) VALUES (?,?,?,?,?,?,?)', [
      mangaId,
      `c${mangaId}-${i}`,
      `Ch ${i}`,
      f.read ? 1 : 0,
      f.downloaded ? 1 : 0,
      f.uploadedAt ?? null,
      i,
    ]);
    i++;
  }
}

async function history(env: Env, mangaId: number, readAt: number) {
  const ch = (await env.db.query<{ id: number }>('SELECT id FROM chapter WHERE manga_id = ? LIMIT 1', [mangaId]))[0];
  await env.db.exec('INSERT INTO history(chapter_id,day,read_at) VALUES (?,?,?)', [ch?.id, readAt, readAt]);
}

async function inLib(env: Env, sourceId: number, key: string, over: Partial<SManga> = {}, categoryIds?: number[]) {
  const m = await env.library.upsertFromSource(sourceId, sm(key, over));
  await env.library.setInLibrary(m.id, true, categoryIds);
  return m;
}

const titles = (items: { title: string }[]) => items.map((i) => i.title);

describe('LibraryService.upsertFromSource', () => {
  it('upsert twice with the same remote_key keeps one row and updates the title', async () => {
    const env = await setup();
    const a = await env.library.upsertFromSource(1, sm('x', { title: 'Old' }));
    const b = await env.library.upsertFromSource(1, sm('x', { title: 'New' }));
    expect(b.id).toBe(a.id);
    expect(b.title).toBe('New');
    expect(await env.db.query('SELECT id FROM manga')).toHaveLength(1);
  });

  it('two sub-sources of one package keep separate rows for the same remote_key', async () => {
    const env = await setup();
    const a = await env.library.upsertFromSource(1, sm('same'));
    const b = await env.library.upsertFromSource(2, sm('same'));
    expect(a.id).not.toBe(b.id);
    expect([a.sourceId, b.sourceId]).toEqual([1, 2]);
  });

  it('maps every field and defaults the ones the source left out', async () => {
    const env = await setup();
    const m = await env.library.upsertFromSource(
      1,
      sm('x', { coverUrl: 'https://img.example.invalid/c.jpg', author: 'A', artist: 'B', description: 'D', status: 'publishingFinished', genres: ['g1', 'g2'], updateStrategy: 'once' }),
    );
    expect(m).toMatchObject({
      sourceId: 1,
      contentType: 'manga',
      remoteKey: 'x',
      coverUrl: 'https://img.example.invalid/c.jpg',
      author: 'A',
      artist: 'B',
      description: 'D',
      status: 'publishingFinished',
      genres: ['g1', 'g2'],
      updateStrategy: 'once',
      inLibrary: false,
      addedAt: null,
      lastCheckedAt: null,
      readingMode: null,
    });
    const bare = await env.library.upsertFromSource(1, sm('y'));
    expect(bare).toMatchObject({ status: 'unknown', genres: [], updateStrategy: 'always', coverUrl: null, author: null, description: null });
  });

  it('a later list-only sighting does not wipe details fetched earlier', async () => {
    const env = await setup();
    await env.library.upsertFromSource(1, sm('x', { author: 'A', description: 'D', status: 'ongoing', genres: ['g'], coverUrl: 'https://img.example.invalid/c.jpg' }));
    const again = await env.library.upsertFromSource(1, sm('x', { title: 'Renamed' }));
    expect(again).toMatchObject({ title: 'Renamed', author: 'A', description: 'D', status: 'ongoing', genres: ['g'], coverUrl: 'https://img.example.invalid/c.jpg' });
  });

  it('takes the content type from the source package', async () => {
    const env = await setup();
    expect((await env.library.upsertFromSource(5, sm('n'))).contentType).toBe('novel');
  });

  it('rejects an unknown source id with a clear error', async () => {
    const env = await setup();
    await expect(env.library.upsertFromSource(99, sm('x'))).rejects.toThrow(/source 99/);
  });
});

describe('LibraryService.setInLibrary', () => {
  it('sets added_at from ClockPort once, not on every call', async () => {
    const env = await setup();
    const m = await env.library.upsertFromSource(1, sm('x'));
    const t0 = env.ports.clock.now().getTime();
    await env.library.setInLibrary(m.id, true);
    await env.ports.clock.advance(5000);
    await env.library.setInLibrary(m.id, true);
    const row = (await env.db.query<{ added_at: number; in_library: number }>('SELECT added_at, in_library FROM manga WHERE id = ?', [m.id]))[0];
    expect(row).toEqual({ added_at: t0, in_library: 1 });
  });

  it('removing clears added_at and adding again stamps a new date', async () => {
    const env = await setup();
    const m = await env.library.upsertFromSource(1, sm('x'));
    await env.library.setInLibrary(m.id, true);
    await env.library.setInLibrary(m.id, false);
    expect((await env.db.query<{ added_at: number | null }>('SELECT added_at FROM manga'))[0]?.added_at).toBeNull();
    await env.ports.clock.advance(1000);
    await env.library.setInLibrary(m.id, true);
    expect((await env.db.query<{ added_at: number }>('SELECT added_at FROM manga'))[0]?.added_at).toBe(env.ports.clock.now().getTime());
  });

  it('assigns the given categories, replacing earlier ones, and leaves them alone when omitted', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const c2 = await env.categories.create('Two');
    const m = await env.library.upsertFromSource(1, sm('x'));
    await env.library.setInLibrary(m.id, true, [c1.id]);
    await env.library.setInLibrary(m.id, true);
    const memberOf = async () => (await env.db.query<{ category_id: number }>('SELECT category_id FROM manga_category ORDER BY category_id')).map((r) => r.category_id);
    expect(await memberOf()).toEqual([c1.id]);
    await env.library.setInLibrary(m.id, true, [c2.id]);
    expect(await memberOf()).toEqual([c2.id]);
  });

  it('rejects an unknown category and changes nothing', async () => {
    const env = await setup();
    const m = await env.library.upsertFromSource(1, sm('x'));
    await expect(env.library.setInLibrary(m.id, true, [42])).rejects.toThrow(/categor/i);
    expect((await env.library.list(Q())).length).toBe(0);
  });

  it('removing from the library drops its category links but keeps the series row', async () => {
    const env = await setup();
    const c = await env.categories.create('One');
    const m = await inLib(env, 1, 'x', {}, [c.id]);
    await env.library.setInLibrary(m.id, false);
    expect(await env.db.query('SELECT * FROM manga_category')).toEqual([]);
    expect(await env.db.query('SELECT id FROM manga')).toHaveLength(1);
  });

  it('rejects an unknown series', async () => {
    const env = await setup();
    await expect(env.library.setInLibrary(404, true)).rejects.toThrow(/404/);
  });
});

describe('LibraryService.list', () => {
  it('excludes series not in library', async () => {
    const env = await setup();
    await env.library.upsertFromSource(1, sm('browse-only'));
    await inLib(env, 1, 'kept');
    expect(titles(await env.library.list(Q()))).toEqual(['Title kept']);
  });

  it('unreadCount counts chapters with read=0, downloadedCount the downloaded ones', async () => {
    const env = await setup();
    const m = await inLib(env, 1, 'x');
    await addChapters(env, m.id, [{ read: true }, { read: false, downloaded: true }, { read: false }]);
    const [item] = await env.library.list(Q());
    expect(item).toMatchObject({ unreadCount: 2, downloadedCount: 1 });
  });

  it('a series with no chapters has zero counts and no lastReadAt', async () => {
    const env = await setup();
    await inLib(env, 1, 'x');
    expect((await env.library.list(Q()))[0]).toMatchObject({ unreadCount: 0, downloadedCount: 0, lastReadAt: null });
  });

  it('filter unread returns only series with unreadCount > 0; false returns the rest', async () => {
    const env = await setup();
    const a = await inLib(env, 1, 'a');
    const b = await inLib(env, 1, 'b');
    await addChapters(env, a.id, [{ read: false }]);
    await addChapters(env, b.id, [{ read: true }]);
    expect(titles(await env.library.list(Q({ filters: { unread: true } })))).toEqual(['Title a']);
    expect(titles(await env.library.list(Q({ filters: { unread: false } })))).toEqual(['Title b']);
  });

  it('filters downloaded, started and completed', async () => {
    const env = await setup();
    const dl = await inLib(env, 1, 'dl');
    const st = await inLib(env, 1, 'st');
    await inLib(env, 1, 'done', { status: 'completed' });
    await addChapters(env, dl.id, [{ downloaded: true }]);
    await addChapters(env, st.id, [{ read: true }, { read: false }]);
    expect(titles(await env.library.list(Q({ filters: { downloaded: true } })))).toEqual(['Title dl']);
    expect(titles(await env.library.list(Q({ filters: { started: true } })))).toEqual(['Title st']);
    expect(titles(await env.library.list(Q({ filters: { completed: true } })))).toEqual(['Title done']);
  });

  it('started also counts a chapter with saved progress but not yet read', async () => {
    const env = await setup();
    const m = await inLib(env, 1, 'p');
    await addChapters(env, m.id, [{}]);
    await env.db.exec('UPDATE chapter SET last_page_read = 3 WHERE manga_id = ?', [m.id]);
    expect(titles(await env.library.list(Q({ filters: { started: true } })))).toEqual(['Title p']);
  });

  it('sort alpha is case-insensitive in both directions', async () => {
    const env = await setup();
    await inLib(env, 1, 'b', { title: 'beta' });
    await inLib(env, 1, 'a', { title: 'Alpha' });
    await inLib(env, 1, 'c', { title: 'Gamma' });
    expect(titles(await env.library.list(Q()))).toEqual(['Alpha', 'beta', 'Gamma']);
    expect(titles(await env.library.list(Q({ direction: 'desc' })))).toEqual(['Gamma', 'beta', 'Alpha']);
  });

  it('sort lastRead puts never-read series last, in either direction', async () => {
    const env = await setup();
    const a = await inLib(env, 1, 'a');
    const b = await inLib(env, 1, 'b');
    await inLib(env, 1, 'never');
    await addChapters(env, a.id, [{}]);
    await addChapters(env, b.id, [{}]);
    await history(env, a.id, 100);
    await history(env, b.id, 200);
    expect(titles(await env.library.list(Q({ sort: 'lastRead', direction: 'desc' })))).toEqual(['Title b', 'Title a', 'Title never']);
    expect(titles(await env.library.list(Q({ sort: 'lastRead', direction: 'asc' })))).toEqual(['Title a', 'Title b', 'Title never']);
    expect((await env.library.list(Q({ sort: 'lastRead', direction: 'desc' })))[0]?.lastReadAt).toBe(200);
  });

  it('sort latestChapter orders by the newest upload and puts chapterless series last', async () => {
    const env = await setup();
    const a = await inLib(env, 1, 'a');
    const b = await inLib(env, 1, 'b');
    await inLib(env, 1, 'none');
    await addChapters(env, a.id, [{ uploadedAt: 10 }, { uploadedAt: 50 }]);
    await addChapters(env, b.id, [{ uploadedAt: 30 }]);
    expect(titles(await env.library.list(Q({ sort: 'latestChapter', direction: 'desc' })))).toEqual(['Title a', 'Title b', 'Title none']);
  });

  it('sort unreadCount orders by unread chapters', async () => {
    const env = await setup();
    const a = await inLib(env, 1, 'a');
    const b = await inLib(env, 1, 'b');
    await addChapters(env, a.id, [{}]);
    await addChapters(env, b.id, [{}, {}, {}]);
    expect(titles(await env.library.list(Q({ sort: 'unreadCount', direction: 'desc' })))).toEqual(['Title b', 'Title a']);
  });

  it('search matches title case-insensitively and escapes % and _', async () => {
    const env = await setup();
    await inLib(env, 1, 'a', { title: 'Hello World' });
    await inLib(env, 1, 'b', { title: '100% Pure' });
    await inLib(env, 1, 'c', { title: 'snake_case' });
    await inLib(env, 1, 'd', { title: 'snakeXcase' });
    expect(titles(await env.library.list(Q({ search: 'hello' })))).toEqual(['Hello World']);
    expect(titles(await env.library.list(Q({ search: '%' })))).toEqual(['100% Pure']);
    expect(titles(await env.library.list(Q({ search: 'snake_' })))).toEqual(['snake_case']);
    expect(titles(await env.library.list(Q({ search: 'a\\b' })))).toEqual([]);
  });

  it('hideNsfw removes series whose source_pkg.content_warning is mixed or nsfw', async () => {
    const env = await setup();
    await inLib(env, 1, 'safe');
    await inLib(env, 3, 'mixed');
    await inLib(env, 4, 'nsfw');
    expect(titles(await env.library.list(Q({ hideNsfw: true })))).toEqual(['Title safe']);
    expect(titles(await env.library.list(Q({ hideNsfw: false })))).toHaveLength(3);
    expect(titles(await env.library.list(Q()))).toHaveLength(3);
  });

  it('contentType shows only manga or only novels', async () => {
    const env = await setup();
    await inLib(env, 1, 'm');
    await inLib(env, 5, 'n');
    expect(titles(await env.library.list(Q({ contentType: 'novel' })))).toEqual(['Title n']);
    expect(titles(await env.library.list(Q({ contentType: 'manga' })))).toEqual(['Title m']);
  });

  it('languages keeps only series whose source language is listed', async () => {
    const env = await setup();
    await inLib(env, 1, 'en'); // source 1 is en
    await inLib(env, 2, 'es'); // source 2 is es
    await inLib(env, 3, 'en2'); // source 3 is en
    expect(titles(await env.library.list(Q({ languages: ['es'] })))).toEqual(['Title es']);
    expect(titles(await env.library.list(Q({ languages: ['en', 'es'] })))).toHaveLength(3);
    expect(titles(await env.library.list(Q({ languages: ['fr'] })))).toEqual([]);
  });

  it('an empty or missing languages list does not filter', async () => {
    const env = await setup();
    await inLib(env, 1, 'en');
    await inLib(env, 2, 'es');
    expect(titles(await env.library.list(Q({ languages: [] })))).toHaveLength(2);
    expect(titles(await env.library.list(Q()))).toHaveLength(2);
  });

  it('categoryId limits to that category; null or undefined means All', async () => {
    const env = await setup();
    const c = await env.categories.create('One');
    await inLib(env, 1, 'in', {}, [c.id]);
    await inLib(env, 1, 'out');
    expect(titles(await env.library.list(Q({ categoryId: c.id })))).toEqual(['Title in']);
    expect(titles(await env.library.list(Q({ categoryId: null })))).toHaveLength(2);
    expect(titles(await env.library.list(Q()))).toHaveLength(2);
  });

  it('hidden category series still appear under All', async () => {
    const env = await setup();
    const c = await env.categories.create('Secret');
    await env.categories.setHidden(c.id, true);
    await inLib(env, 1, 'x', {}, [c.id]);
    expect(titles(await env.library.list(Q()))).toEqual(['Title x']);
  });

  it('a series in two categories appears once', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const c2 = await env.categories.create('Two');
    await inLib(env, 1, 'x', {}, [c1.id, c2.id]);
    expect(await env.library.list(Q())).toHaveLength(1);
    expect(await env.library.list(Q({ categoryId: c2.id }))).toHaveLength(1);
  });

  it('revoke keeps manga rows (a disabled package does not hide or delete library entries)', async () => {
    const env = await setup();
    await inLib(env, 1, 'x');
    await env.db.exec('UPDATE source_pkg SET enabled = 0, trusted_at = NULL WHERE id = 1');
    expect(titles(await env.library.list(Q()))).toEqual(['Title x']);
  });

  it('repo removal keeps manga rows', async () => {
    const env = await setup();
    await inLib(env, 1, 'x');
    await env.db.exec('DELETE FROM repo WHERE id = 1');
    expect(titles(await env.library.list(Q()))).toEqual(['Title x']);
  });

  it('deleting a source that still has series is refused (RESTRICT)', async () => {
    const env = await setup();
    await inLib(env, 1, 'x');
    await expect(env.db.exec('DELETE FROM source WHERE id = 1')).rejects.toThrow();
  });

  // Full 2000 series / 50000 chapters run under 100 ms is opt-in (OSTREL_BENCH=1): wall-clock bounds flake on a loaded machine.
  // The always-on variant is 10x smaller with a generous bound, so it still catches an accidental full scan per row.
  const FULL = process.env.OSTREL_BENCH === '1';
  const SERIES = FULL ? 2000 : 200;
  const CHAPTERS = FULL ? 50000 : 5000;
  const BOUND_MS = FULL ? 100 : 1500;
  it(`list of ${SERIES} series with ${CHAPTERS} chapters completes under ${BOUND_MS} ms on the fake db (benchmark guard)`, async () => {
    const env = await setup();
    await env.db.transaction(async (tx) => {
      for (let m = 1; m <= SERIES; m++) {
        await tx.exec('INSERT INTO manga(id,source_id,remote_key,title,in_library,added_at) VALUES (?,?,?,?,1,1)', [m, 1 + (m % 2), `k${m}`, `Series ${String(m).padStart(4, '0')}`]);
      }
      await tx.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${CHAPTERS - 1})
         INSERT INTO chapter(manga_id,remote_key,name,read,downloaded,uploaded_at,position)
         SELECT (i % ${SERIES}) + 1, 'c' || i, 'Chapter ' || i, i % 3 = 0, i % 7 = 0, i, i / ${SERIES} FROM n`,
      );
      await tx.exec('INSERT INTO history(chapter_id,day,read_at) SELECT id, 1, id FROM chapter WHERE id % 10 = 0');
    });
    const query = Q({ sort: 'lastRead', direction: 'desc', filters: { unread: true }, hideNsfw: true });
    await env.library.list(query); // warm up the statement cache
    // The fastest of three runs: a loaded machine (the whole suite runs in parallel) can slow one run, not all three.
    let ms = Infinity;
    let count = 0;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      count = (await env.library.list(query)).length;
      ms = Math.min(ms, performance.now() - t0);
    }
    expect(count).toBe(SERIES);
    expect(ms).toBeLessThan(BOUND_MS);
  });
});

describe('LibraryService.list and the hideNsfw setting', () => {
  async function withSettings() {
    const env = await setup();
    const settings = createSettingsService(env.ports);
    const library = createLibraryService(env.ports, { settings });
    await inLib(env, 1, 'safe');
    await inLib(env, 3, 'mixed');
    await inLib(env, 4, 'nsfw');
    return { env, settings, library };
  }

  it('an unset query uses the setting: hideNsfw defaults to true, so mixed and nsfw are hidden', async () => {
    const { library } = await withSettings();
    expect(titles(await library.list(Q()))).toEqual(['Title safe']);
  });

  it('setting hideNsfw false shows them', async () => {
    const { library, settings } = await withSettings();
    await settings.set('hideNsfw', false);
    expect(titles(await library.list(Q()))).toHaveLength(3);
  });

  it('an explicit query value wins over the setting', async () => {
    const { library, settings } = await withSettings();
    expect(titles(await library.list(Q({ hideNsfw: false })))).toHaveLength(3);
    await settings.set('hideNsfw', false);
    expect(titles(await library.list(Q({ hideNsfw: true })))).toEqual(['Title safe']);
  });
});

describe('LibraryService.setCategories and categoryIdsOf (ITT-98)', () => {
  it('puts a series that is already in the library into several categories, and reads them back', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const c2 = await env.categories.create('Two');
    const m = await inLib(env, 1, 'x');
    expect(await env.library.categoryIdsOf(m.id)).toEqual([]);
    await env.library.setCategories(m.id, [c2.id, c1.id, c2.id]);
    expect(await env.library.categoryIdsOf(m.id)).toEqual([c1.id, c2.id]); // duplicates ignored, in id order
  });

  it('replaces the earlier categories, and an empty list takes the series out of all of them', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const c2 = await env.categories.create('Two');
    const m = await inLib(env, 1, 'x', {}, [c1.id]);
    await env.library.setCategories(m.id, [c2.id]);
    expect(await env.library.categoryIdsOf(m.id)).toEqual([c2.id]);
    await env.library.setCategories(m.id, []);
    expect(await env.library.categoryIdsOf(m.id)).toEqual([]);
    expect((await env.library.list(Q())).map((i) => i.title)).toEqual(['Title x']); // still in the library, under All
  });

  it('the series shows under each of its categories in the library list', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const c2 = await env.categories.create('Two');
    const a = await inLib(env, 1, 'a');
    await inLib(env, 1, 'b');
    await env.library.setCategories(a.id, [c1.id, c2.id]);
    expect(titles(await env.library.list(Q({ categoryId: c1.id })))).toEqual(['Title a']);
    expect(titles(await env.library.list(Q({ categoryId: c2.id })))).toEqual(['Title a']);
  });

  it('an unknown category changes nothing', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    const m = await inLib(env, 1, 'x', {}, [c1.id]);
    await expect(env.library.setCategories(m.id, [c1.id, 999])).rejects.toBeInstanceOf(CategoryNotFoundError);
    expect(await env.library.categoryIdsOf(m.id)).toEqual([c1.id]);
  });

  it('an unknown series, and a series that is not in the library, are refused with a clear error', async () => {
    const env = await setup();
    const c1 = await env.categories.create('One');
    await expect(env.library.setCategories(999, [c1.id])).rejects.toBeInstanceOf(MangaNotFoundError);
    const outside = await env.library.upsertFromSource(1, sm('y'));
    await expect(env.library.setCategories(outside.id, [c1.id])).rejects.toBeInstanceOf(NotInLibraryError);
    await expect(env.library.categoryIdsOf(999)).rejects.toBeInstanceOf(MangaNotFoundError);
  });
});
