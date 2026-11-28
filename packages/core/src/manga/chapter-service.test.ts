import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts } from '../testing/fakes';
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
