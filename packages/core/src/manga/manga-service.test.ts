import type { SChapter, SManga } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { Core } from '../core-api';
import { EmptyChapterListError } from '../library/merge-chapters';
import { MangaNotFoundError } from '../library/errors';
import { SourceDisabledError, SourceError } from '../sources/errors';
import { createFakeClock } from '../testing/fake-clock';
import { createFakePorts } from '../testing/fakes';
import { failOn } from '../testing/fault';
import { createMangaService } from './manga-service';

const KEY = 'a'.repeat(64);
const NOW = 1_700_000_000_000;

type Update = { manga: SManga; chapters: SChapter[] };
type Fake = {
  update: Update | Error;
  updateCalls: { sourceId: number; manga: SManga; opts: { details: boolean; chapters: boolean } }[];
  url: string | null | Error;
};

async function setup(opts: { chapters?: number } = {}) {
  const ports = createFakePorts({ clock: createFakeClock(new Date(NOW)) });
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,author,description,in_library,added_at) VALUES (1,1,'a','Old Title','Old Author','Old text',1,5)");
  for (let i = 1; i <= (opts.chapters ?? 2); i++) await db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,number,position) VALUES (?,?,?,?,?,?)', [i, 1, `c${i}`, `Chapter ${i}`, i, 3 - i]);
  const fake: Fake = { update: { manga: { key: 'a', title: 'Old Title' }, chapters: [] }, updateCalls: [], url: null };
  const sources = {
    async getMangaUpdate(sourceId: number, manga: SManga, o: { details: boolean; chapters: boolean }) {
      fake.updateCalls.push({ sourceId, manga, opts: o });
      if (fake.update instanceof Error) throw fake.update;
      return fake.update;
    },
    async invoke(_id: number, method: string) {
      if (method !== 'getMangaUrl') throw new Error('unexpected ' + method);
      if (fake.url instanceof Error) throw fake.url;
      return fake.url;
    },
  } as unknown as Core['sources'];
  const manga = createMangaService(ports, { sources });
  const chapterRows = () => db.query<{ id: number; remote_key: string; name: string; position: number; read: number; missing: number }>('SELECT id, remote_key, name, position, read, missing FROM chapter WHERE manga_id = 1 ORDER BY position');
  return { ports, db, fake, manga, sources, chapterRows };
}

describe('MangaService.refresh and the Updates feed columns', () => {
  const chapters = (...keys: string[]) => keys.map((k) => ({ key: k, name: `Chapter ${k}` }));
  const found = async (db: Awaited<ReturnType<typeof setup>>['db']) => db.query<{ remote_key: string; found_at: number | null }>('SELECT remote_key, found_at FROM chapter WHERE manga_id = 1 ORDER BY remote_key');
  const lastNew = async (db: Awaited<ReturnType<typeof setup>>['db']) => (await db.query<{ last_new_chapter_at: number | null }>('SELECT last_new_chapter_at FROM manga WHERE id = 1'))[0]?.last_new_chapter_at;

  it('new chapters of a series that had chapters get found_at now and set last_new_chapter_at', async () => {
    const { manga, fake, db } = await setup();
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: chapters('c3', 'c2', 'c1') };
    const r = await manga.refresh(1);
    expect(r.newCount).toBe(1);
    expect(await found(db)).toEqual([{ remote_key: 'c1', found_at: null }, { remote_key: 'c2', found_at: null }, { remote_key: 'c3', found_at: NOW }]);
    expect(await lastNew(db)).toBe(NOW);
  });

  it('the first fetch of an empty series sets neither found_at nor last_new_chapter_at', async () => {
    const { manga, fake, db } = await setup({ chapters: 0 });
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: chapters('c2', 'c1') };
    const r = await manga.refresh(1);
    expect(r.newCount).toBe(2);
    expect((await found(db)).every((c) => c.found_at === null)).toBe(true);
    expect(await lastNew(db)).toBeNull();
  });

  it('a refresh with nothing new leaves last_new_chapter_at alone', async () => {
    const { manga, fake, db } = await setup();
    await db.exec('UPDATE manga SET last_new_chapter_at = 123 WHERE id = 1');
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: chapters('c2', 'c1') };
    expect((await manga.refresh(1)).newCount).toBe(0);
    expect(await lastNew(db)).toBe(123);
  });

  it('a details-only refresh changes neither column', async () => {
    const { manga, fake, db } = await setup();
    fake.update = { manga: { key: 'a', title: 'Renamed' }, chapters: [] };
    await manga.refresh(1, { details: true, chapters: false });
    expect(await lastNew(db)).toBeNull();
  });
});

describe('MangaService.get', () => {
  it('returns the series and its chapters, newest (position 0) first', async () => {
    const { manga } = await setup();
    const r = await manga.get(1);
    expect(r.manga.title).toBe('Old Title');
    expect(r.chapters.map((c) => c.remoteKey)).toEqual(['c2', 'c1']);
  });
  it('an unknown id is MangaNotFoundError', async () => {
    const { manga } = await setup();
    await expect(manga.get(99)).rejects.toBeInstanceOf(MangaNotFoundError);
  });
});

describe('MangaService.refresh', () => {
  it('calls getMangaUpdate once with the stored series and writes details and chapters', async () => {
    const { manga, fake, chapterRows } = await setup();
    fake.update = {
      manga: { key: 'a', title: 'New Title', author: 'New Author', genres: ['Action'], status: 'ongoing' },
      chapters: [{ key: 'c3', name: 'Chapter 3', number: 3 }, { key: 'c2', name: 'Chapter 2', number: 2 }, { key: 'c1', name: 'Chapter 1', number: 1 }],
    };
    const r = await manga.refresh(1);
    expect(fake.updateCalls).toHaveLength(1);
    expect(fake.updateCalls[0]).toMatchObject({ sourceId: 1, manga: { key: 'a', title: 'Old Title' }, opts: { details: true, chapters: true } });
    expect(r.newCount).toBe(1);
    expect(r.manga).toMatchObject({ title: 'New Title', author: 'New Author', genres: ['Action'], status: 'ongoing', lastCheckedAt: NOW });
    expect(r.chapters.map((c) => c.remoteKey)).toEqual(['c3', 'c2', 'c1']);
    expect((await chapterRows()).map((c) => c.position)).toEqual([0, 1, 2]);
  });

  it('keeps stored fields the source left out and keeps read state', async () => {
    const { manga, fake, db } = await setup();
    await db.exec('UPDATE chapter SET read = 1, last_page_read = 4 WHERE id = 1');
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: [{ key: 'c2', name: 'Chapter 2', number: 2 }, { key: 'c1', name: 'Chapter 1', number: 1 }] };
    const r = await manga.refresh(1);
    expect(r.manga).toMatchObject({ author: 'Old Author', description: 'Old text', inLibrary: true, addedAt: 5 });
    expect(r.chapters.find((c) => c.remoteKey === 'c1')).toMatchObject({ read: true, lastPageRead: 4 });
    expect(r.newCount).toBe(0);
  });

  it('refresh updates last_checked_at', async () => {
    const { manga, fake, db } = await setup();
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: [{ key: 'c2', name: 'Chapter 2', number: 2 }, { key: 'c1', name: 'Chapter 1', number: 1 }] };
    await manga.refresh(1);
    expect((await db.query<{ last_checked_at: number }>('SELECT last_checked_at FROM manga WHERE id = 1'))[0]?.last_checked_at).toBe(NOW);
  });

  it('honours the flags: details only never touches chapters, chapters only keeps the stored details', async () => {
    const { manga, fake, chapterRows } = await setup();
    fake.update = { manga: { key: 'a', title: 'Detail Only' }, chapters: [] };
    const r = await manga.refresh(1, { details: true, chapters: false });
    expect(fake.updateCalls[0]?.opts).toEqual({ details: true, chapters: false });
    expect(r.manga.title).toBe('Detail Only');
    expect((await chapterRows()).length).toBe(2);
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: [{ key: 'c9', name: 'Chapter 9', number: 9 }, { key: 'c2', name: 'Chapter 2', number: 2 }, { key: 'c1', name: 'Chapter 1', number: 1 }] };
    const r2 = await manga.refresh(1, { details: false, chapters: true });
    expect(r2.manga.title).toBe('Detail Only');
    expect(r2.newCount).toBe(1);
  });

  it('an empty list for a series that has chapters throws EmptyChapterListError and changes nothing', async () => {
    const { manga, fake, chapterRows, db } = await setup();
    fake.update = { manga: { key: 'a', title: 'Should Not Apply' }, chapters: [] };
    await expect(manga.refresh(1)).rejects.toBeInstanceOf(EmptyChapterListError);
    expect((await chapterRows()).length).toBe(2);
    expect((await db.query<{ title: string; last_checked_at: number | null }>('SELECT title, last_checked_at FROM manga WHERE id = 1'))[0]).toEqual({ title: 'Old Title', last_checked_at: null });
  });

  it('an empty list for a series with no chapters yet is fine', async () => {
    const { manga, fake } = await setup({ chapters: 0 });
    fake.update = { manga: { key: 'a', title: 'Old Title' }, chapters: [] };
    expect((await manga.refresh(1)).newCount).toBe(0);
  });

  it('a failure mid-write rolls back (no partial chapter set)', async () => {
    const { ports, fake, sources, chapterRows, db } = await setup();
    fake.update = { manga: { key: 'a', title: 'Half Done' }, chapters: [{ key: 'c3', name: 'Chapter 3', number: 3 }, { key: 'c2', name: 'Chapter 2', number: 2 }, { key: 'c1', name: 'Chapter 1', number: 1 }] };
    const faulty = { ...ports, db: { ...ports.db, transaction: <T>(fn: Parameters<typeof ports.db.transaction<T>>[0]) => ports.db.transaction((tx) => fn(failOn(tx, 'exec', 3))) } };
    const manga = createMangaService(faulty, { sources });
    await expect(manga.refresh(1)).rejects.toThrow(/injected failure/);
    expect((await chapterRows()).map((c) => c.remote_key)).toEqual(['c2', 'c1']);
    expect((await db.query<{ title: string }>('SELECT title FROM manga WHERE id = 1'))[0]?.title).toBe('Old Title');
  });

  it('a source failure keeps the old data and passes the error on', async () => {
    const { manga, fake, chapterRows } = await setup();
    fake.update = new SourceError('boom');
    await expect(manga.refresh(1)).rejects.toBeInstanceOf(SourceError);
    expect((await chapterRows()).length).toBe(2);
  });

  it('refresh on a revoked source throws SourceDisabledError and leaves data intact', async () => {
    const { manga, fake, chapterRows } = await setup();
    fake.update = new SourceDisabledError();
    await expect(manga.refresh(1)).rejects.toBeInstanceOf(SourceDisabledError);
    expect((await chapterRows()).length).toBe(2);
  });

  it('an unknown id is MangaNotFoundError and the source is never called', async () => {
    const { manga, fake } = await setup();
    await expect(manga.refresh(99)).rejects.toBeInstanceOf(MangaNotFoundError);
    expect(fake.updateCalls).toHaveLength(0);
  });
});

describe('MangaService.setReadingMode and url', () => {
  it('stores and clears the per-series reading mode', async () => {
    const { manga } = await setup();
    await manga.setReadingMode(1, 'webtoon');
    expect((await manga.get(1)).manga.readingMode).toBe('webtoon');
    await manga.setReadingMode(1, null);
    expect((await manga.get(1)).manga.readingMode).toBeNull();
    await expect(manga.setReadingMode(99, 'webtoon')).rejects.toBeInstanceOf(MangaNotFoundError);
  });

  it('url returns the source address, or null when the source has none', async () => {
    const { manga, fake } = await setup();
    fake.url = 'https://s.example.invalid/series/a';
    expect(await manga.url(1)).toBe('https://s.example.invalid/series/a');
    fake.url = new SourceError('source has no method getMangaUrl', { code: 'NO_METHOD' });
    expect(await manga.url(1)).toBeNull();
    fake.url = new SourceError('boom');
    await expect(manga.url(1)).rejects.toBeInstanceOf(SourceError);
    await expect(manga.url(99)).rejects.toBeInstanceOf(MangaNotFoundError);
  });
});
