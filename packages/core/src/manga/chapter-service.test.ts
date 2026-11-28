import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts } from '../testing/fakes';
import { ChapterNotFoundError, NoPagesError } from '../library/errors';
import { NoRunnerError, SourceError, WrongContentTypeError } from '../sources/errors';
import { createChapterService } from './chapter-service';

const KEY = 'a'.repeat(64);

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,in_library) VALUES (1,1,'a','A',1)");
  for (let id = 1; id <= 4; id++) await db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES (?,?,?,?,?)', [id, 1, `c${id}`, `Ch ${id}`, id]);
  const settings = createSettingsService(ports);
  const chapters = createChapterService(ports, { settings });
  const row = async (id: number) => (await db.query<{ read: number; bookmark: number; last_page_read: number }>('SELECT read, bookmark, last_page_read FROM chapter WHERE id = ?', [id]))[0];
  return { ports, db, settings, chapters, row };
}

describe('ChapterService.saveProgress', () => {
  it('stores last_page_read', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 4, 20);
    expect(await row(1)).toEqual({ read: 0, bookmark: 0, last_page_read: 4 });
  });

  it('reaching the last page marks the chapter read', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 18, 20);
    expect((await row(1))?.read).toBe(0);
    await chapters.saveProgress(1, 19, 20);
    expect(await row(1)).toMatchObject({ read: 1, last_page_read: 19 });
  });

  it('a one-page chapter is read at page 0', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 0, 1);
    expect((await row(1))?.read).toBe(1);
  });

  it('is idempotent for the same page', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 7, 20);
    await chapters.saveProgress(1, 7, 20);
    expect(await row(1)).toEqual({ read: 0, bookmark: 0, last_page_read: 7 });
  });

  it('an already read chapter stays read when its progress moves back', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 19, 20);
    await chapters.saveProgress(1, 3, 20);
    expect(await row(1)).toMatchObject({ read: 1, last_page_read: 3 });
  });

  it('keeps the bookmark and other chapters untouched', async () => {
    const { chapters, row } = await setup();
    await chapters.setBookmark([1], true);
    await chapters.saveProgress(1, 5, 20);
    expect((await row(1))?.bookmark).toBe(1);
    expect(await row(2)).toEqual({ read: 0, bookmark: 0, last_page_read: 0 });
  });

  it('clamps a page past the end to the last page and marks it read', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 50, 20);
    expect(await row(1)).toMatchObject({ read: 1, last_page_read: 19 });
  });

  it('rejects invalid numbers and an unknown chapter, changing nothing', async () => {
    const { chapters, row } = await setup();
    await expect(chapters.saveProgress(1, -1, 20)).rejects.toThrow(/page/);
    await expect(chapters.saveProgress(1, 1.5, 20)).rejects.toThrow(/page/);
    await expect(chapters.saveProgress(1, 0, 0)).rejects.toThrow(/total/);
    await expect(chapters.saveProgress(99, 1, 20)).rejects.toThrow(/chapter 99/);
    expect(await row(1)).toEqual({ read: 0, bookmark: 0, last_page_read: 0 });
  });

  it('incognito saves no progress unless incognitoSavesProgress is on', async () => {
    const { chapters, row, settings } = await setup();
    await settings.set('incognito', true);
    await chapters.saveProgress(1, 5, 20);
    expect(await row(1)).toEqual({ read: 0, bookmark: 0, last_page_read: 0 });
    await settings.set('incognitoSavesProgress', true);
    await chapters.saveProgress(1, 5, 20);
    expect((await row(1))?.last_page_read).toBe(5);
  });
});

describe('ChapterService.setRead and setBookmark', () => {
  it('setRead marks many chapters read in one call', async () => {
    const { chapters, row } = await setup();
    await chapters.setRead([1, 2, 3], true);
    expect([(await row(1))?.read, (await row(2))?.read, (await row(3))?.read, (await row(4))?.read]).toEqual([1, 1, 1, 0]);
  });

  it('setRead false resets last_page_read to 0', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 19, 20);
    await chapters.setRead([1], false);
    expect(await row(1)).toEqual({ read: 0, bookmark: 0, last_page_read: 0 });
  });

  it('setRead true keeps the saved page', async () => {
    const { chapters, row } = await setup();
    await chapters.saveProgress(1, 6, 20);
    await chapters.setRead([1], true);
    expect(await row(1)).toMatchObject({ read: 1, last_page_read: 6 });
  });

  it('setBookmark toggles only the bookmark', async () => {
    const { chapters, row } = await setup();
    await chapters.setRead([1], true);
    await chapters.setBookmark([1, 2], true);
    expect(await row(1)).toMatchObject({ read: 1, bookmark: 1 });
    expect((await row(2))?.bookmark).toBe(1);
    await chapters.setBookmark([1], false);
    expect((await row(1))?.bookmark).toBe(0);
  });

  it('an empty list is a no-op and unknown ids are ignored', async () => {
    const { chapters, row } = await setup();
    await chapters.setRead([], true);
    await chapters.setBookmark([], true);
    await chapters.setRead([1, 999], true);
    expect((await row(1))?.read).toBe(1);
  });

  it('handles a selection of 2,000 chapters (beyond SQLite variable limits)', async () => {
    const { chapters, db } = await setup();
    await db.exec(`WITH RECURSIVE n(i) AS (SELECT 5 UNION ALL SELECT i + 1 FROM n WHERE i < 2004) INSERT INTO chapter(id,manga_id,remote_key,name,position) SELECT i, 1, 'x' || i, 'X', i FROM n`);
    await chapters.setRead(Array.from({ length: 2000 }, (_, i) => i + 5), true);
    expect((await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM chapter WHERE read = 1'))[0]?.n).toBe(2000);
  });
});

describe('ChapterService.pages, novelContent and url (through the invoker)', () => {
  type Call = { sourceId: number; method: string; args: unknown[] };
  function withInvoke(result: unknown) {
    const calls: Call[] = [];
    const invoke = async (sourceId: number, method: string, args: unknown[]) => {
      calls.push({ sourceId, method, args });
      if (result instanceof Error) throw result;
      return result;
    };
    return { calls, invoke: invoke as never };
  }
  async function withService(result: unknown) {
    const s = await setup();
    const fake = withInvoke(result);
    return { ...s, ...fake, chapters: createChapterService(s.ports, { settings: s.settings, invoke: fake.invoke }) };
  }

  it('pages asks the source for the chapter by its remote key and returns the pages', async () => {
    const pages = [{ url: 'https://i.example.invalid/1.jpg' }, { url: 'https://i.example.invalid/2.jpg', headers: { Referer: 'https://i.example.invalid/' } }];
    const { chapters, calls, db } = await withService(pages);
    await db.exec("UPDATE chapter SET number = 2.5, scanlator = 'Team', uploaded_at = 99 WHERE id = 2");
    expect(await chapters.pages(2)).toEqual(pages);
    expect(calls).toEqual([{ sourceId: 1, method: 'getPages', args: [{ key: 'c2', name: 'Ch 2', number: 2.5, scanlator: 'Team', uploadedAt: 99 }] }]);
  });

  it('pages rejects an empty list with NoPagesError', async () => {
    const { chapters } = await withService([]);
    await expect(chapters.pages(1)).rejects.toBeInstanceOf(NoPagesError);
  });

  it('pages for an unknown chapter is ChapterNotFoundError and the source is never called', async () => {
    const { chapters, calls } = await withService([{ url: 'https://i.example.invalid/1.jpg' }]);
    await expect(chapters.pages(99)).rejects.toBeInstanceOf(ChapterNotFoundError);
    expect(calls).toHaveLength(0);
  });

  it('novelContent returns the blocks and rejects an empty chapter', async () => {
    const content = { title: 'One', blocks: [{ type: 'paragraph', text: 'Hello' }] };
    const ok = await withService(content);
    expect(await ok.chapters.novelContent(1)).toEqual(content);
    expect(ok.calls[0]?.method).toBe('getNovelChapter');
    const empty = await withService({ blocks: [] });
    await expect(empty.chapters.novelContent(1)).rejects.toBeInstanceOf(NoPagesError);
  });

  it('a wrong content type from the invoker passes through', async () => {
    const { chapters } = await withService(new WrongContentTypeError('getPages', 'novel'));
    await expect(chapters.pages(1)).rejects.toBeInstanceOf(WrongContentTypeError);
  });

  it('url returns the source address, null when the source has no getChapterUrl, and rethrows real failures', async () => {
    const ok = await withService('https://s.example.invalid/c/c1');
    expect(await ok.chapters.url(1)).toBe('https://s.example.invalid/c/c1');
    expect(ok.calls[0]?.method).toBe('getChapterUrl');
    const none = await withService(new SourceError('source has no method getChapterUrl', { code: 'NO_METHOD' }));
    expect(await none.chapters.url(1)).toBeNull();
    const bad = await withService(new SourceError('boom'));
    await expect(bad.chapters.url(1)).rejects.toBeInstanceOf(SourceError);
    await expect(ok.chapters.url(99)).rejects.toBeInstanceOf(ChapterNotFoundError);
  });

  it('without an invoker the three methods say so instead of failing obscurely', async () => {
    const { chapters } = await setup();
    await expect(chapters.pages(1)).rejects.toBeInstanceOf(NoRunnerError);
    await expect(chapters.novelContent(1)).rejects.toBeInstanceOf(NoRunnerError);
    await expect(chapters.url(1)).rejects.toBeInstanceOf(NoRunnerError);
  });
});
