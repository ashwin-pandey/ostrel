import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts } from '../testing/fakes';
import { createFeed } from './feed';

const KEY = 'a'.repeat(64);
const T0 = 1_700_000_000_000;

/** Source 1 is safe, source 2 is in a mixed package. Series: Alpha (s1), Beta (s1), Gamma (s2), Delta (s1, not in library). */
async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p1',1,1,?,'safe','[]','[]',?), (2,1,'p2',1,1,?,'mixed','[]','[]',?)", ['c'.repeat(64), KEY, 'd'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','Safe Source','en'), (2,2,'en','Mixed Source','en')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,cover_url,in_library) VALUES (1,1,'a','Alpha','https://img.example.invalid/a.jpg',1), (2,1,'b','Beta',NULL,1), (3,2,'c','Gamma',NULL,1), (4,1,'d','Delta',NULL,0)");
  const settings = createSettingsService(ports);
  const feed = createFeed(ports, { settings });
  const chapter = (id: number, manga: number, name: string, foundAt: number | null, position = 0, extra: { read?: number; downloaded?: number } = {}) =>
    db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,position,found_at,read,downloaded) VALUES (?,?,?,?,?,?,?,?)', [id, manga, `k${id}`, name, position, foundAt, extra.read ?? 0, extra.downloaded ?? 0]);
  return { ports, db, settings, feed, chapter };
}

describe('feed', () => {
  it('lists new chapters newest first with series, cover and source', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'Alpha 5', T0 + 1000);
    await chapter(2, 2, 'Beta 9', T0 + 3000);
    await chapter(3, 1, 'Alpha 6', T0 + 2000);
    const items = await feed.feed({ limit: 10 });
    expect(items.map((i) => i.chapterName)).toEqual(['Beta 9', 'Alpha 6', 'Alpha 5']);
    expect(items[1]).toEqual({ chapterId: 3, mangaId: 1, mangaTitle: 'Alpha', coverUrl: 'https://img.example.invalid/a.jpg', chapterName: 'Alpha 6', sourceName: 'Safe Source', foundAt: T0 + 2000, read: false, downloaded: false });
    expect(items[0]?.coverUrl).toBeNull();
  });

  it('the first fetch of a series adds nothing: chapters without found_at never appear', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'Old', null);
    await chapter(2, 1, 'New', T0);
    expect((await feed.feed({ limit: 10 })).map((i) => i.chapterName)).toEqual(['New']);
  });

  it('chapters found in one refresh are grouped by series, newest chapter first', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'Alpha 7', T0, 1);
    await chapter(2, 1, 'Alpha 8', T0, 0);
    await chapter(3, 2, 'Beta 2', T0, 0);
    const names = (await feed.feed({ limit: 10 })).map((i) => i.chapterName);
    expect(names).toEqual(['Alpha 8', 'Alpha 7', 'Beta 2']);
  });

  it('only series in the library appear', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 4, 'Delta 1', T0);
    expect(await feed.feed({ limit: 10 })).toEqual([]);
  });

  it('before paginates by found_at and limit caps the page', async () => {
    const { feed, chapter } = await setup();
    for (let i = 1; i <= 5; i++) await chapter(i, 1, `Alpha ${i}`, T0 + i * 1000, 5 - i);
    const first = await feed.feed({ limit: 2 });
    expect(first.map((i) => i.chapterName)).toEqual(['Alpha 5', 'Alpha 4']);
    const second = await feed.feed({ before: first[1]?.foundAt, limit: 2 });
    expect(second.map((i) => i.chapterName)).toEqual(['Alpha 3', 'Alpha 2']);
    const third = await feed.feed({ before: second[1]?.foundAt, limit: 2 });
    expect(third.map((i) => i.chapterName)).toEqual(['Alpha 1']);
  });

  it('clamps the limit to a sane range', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'A', T0);
    expect(await feed.feed({ limit: 0 })).toHaveLength(1);
    expect(await feed.feed({ limit: -4 })).toHaveLength(1);
    expect(await feed.feed({ limit: 1_000_000 })).toHaveLength(1);
  });

  it('hideNsfw hides mixed and nsfw sources (on by default) and shows them when off', async () => {
    const { feed, chapter, settings } = await setup();
    await chapter(1, 1, 'Safe', T0);
    await chapter(2, 3, 'Mixed', T0 + 1);
    expect((await feed.feed({ limit: 10 })).map((i) => i.chapterName)).toEqual(['Safe']);
    await settings.set('hideNsfw', false);
    expect((await feed.feed({ limit: 10 })).map((i) => i.chapterName)).toEqual(['Mixed', 'Safe']);
  });

  it('unreadOnly leaves out the chapters that are already read', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'Alpha 5', T0 + 1000, 0, { read: 1 });
    await chapter(2, 1, 'Alpha 6', T0 + 2000);
    await chapter(3, 2, 'Beta 9', T0 + 3000, 0, { read: 1 });
    expect((await feed.feed({ limit: 10 })).map((i) => i.chapterName)).toEqual(['Beta 9', 'Alpha 6', 'Alpha 5']); // by default everything found
    expect((await feed.feed({ limit: 10, unreadOnly: true })).map((i) => i.chapterName)).toEqual(['Alpha 6']);
  });

  it('unreadOnly pages by found_at like the full feed', async () => {
    const { feed, chapter } = await setup();
    for (let i = 1; i <= 5; i++) await chapter(i, 1, `Alpha ${i}`, T0 + i * 1000, i, { read: i % 2 });
    const first = await feed.feed({ limit: 1, unreadOnly: true });
    expect(first.map((i) => i.chapterName)).toEqual(['Alpha 4']);
    const next = await feed.feed({ limit: 5, unreadOnly: true, before: first[0]!.foundAt });
    expect(next.map((i) => i.chapterName)).toEqual(['Alpha 2']);
  });

  it('reports the read and downloaded flags', async () => {
    const { feed, chapter } = await setup();
    await chapter(1, 1, 'Done', T0, 0, { read: 1, downloaded: 1 });
    expect((await feed.feed({ limit: 10 }))[0]).toMatchObject({ read: true, downloaded: true });
  });

  it('a series removed from the library drops out of the feed and returns with it', async () => {
    const { feed, chapter, db } = await setup();
    await chapter(1, 1, 'A', T0);
    await db.exec('UPDATE manga SET in_library = 0 WHERE id = 1');
    expect(await feed.feed({ limit: 10 })).toEqual([]);
    await db.exec('UPDATE manga SET in_library = 1 WHERE id = 1');
    expect(await feed.feed({ limit: 10 })).toHaveLength(1);
  });
});
