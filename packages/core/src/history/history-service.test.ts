import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts } from '../testing/fakes';
import { createHistoryService, localDay } from './history-service';

const KEY = 'a'.repeat(64);

/** One series with three chapters under source 1; a second series under source 2. */
async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S1','en'), (2,1,'es','S2','es')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,cover_url,in_library) VALUES (1,1,'a','Alpha Series','https://img.example.invalid/a.jpg',1), (2,2,'b','Beta_Story 100%',NULL,1)");
  for (const [id, manga, name] of [[1, 1, 'Ch 1'], [2, 1, 'Ch 2'], [3, 1, 'Ch 3'], [4, 2, 'Beta 1']] as const) {
    await db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES (?,?,?,?,?)', [id, manga, `c${id}`, name, id]);
  }
  const settings = createSettingsService(ports);
  const history = createHistoryService(ports, { settings });
  return { ports, db, settings, history };
}

const NEXT_DAY = 24 * 60 * 60 * 1000;

describe('localDay', () => {
  it('counts calendar days in local time: two instants either side of local midnight differ by one', () => {
    const noon = new Date(2026, 5, 10, 12, 0, 0); // local noon
    const lateNight = new Date(2026, 5, 10, 23, 59, 59);
    const nextMorning = new Date(2026, 5, 11, 0, 0, 1);
    expect(localDay(lateNight)).toBe(localDay(noon));
    expect(localDay(nextMorning)).toBe(localDay(noon) + 1);
  });
});

describe('HistoryService.record', () => {
  it('record twice on the same day sums duration into one row (history unique per chapter per day)', async () => {
    const { history, db } = await setup();
    await history.record(1, 30);
    await history.record(1, 45);
    const rows = await db.query<{ duration_s: number }>('SELECT duration_s FROM history');
    expect(rows).toEqual([{ duration_s: 75 }]);
  });

  it('the row keeps the latest read time and the local day number', async () => {
    const { history, db, ports } = await setup();
    await history.record(1, 1);
    await ports.clock.advance(60_000);
    await history.record(1, 1);
    const [row] = await db.query<{ read_at: number; day: number }>('SELECT read_at, day FROM history');
    expect(row?.read_at).toBe(ports.clock.now().getTime());
    expect(row?.day).toBe(localDay(ports.clock.now()));
  });

  it('record on a new day adds a row', async () => {
    const { history, db, ports } = await setup();
    await history.record(1, 10);
    await ports.clock.advance(NEXT_DAY);
    await history.record(1, 10);
    expect(await db.query('SELECT id FROM history')).toHaveLength(2);
  });

  it('two chapters on one day are two rows', async () => {
    const { history, db } = await setup();
    await history.record(1, 10);
    await history.record(2, 10);
    expect(await db.query('SELECT id FROM history')).toHaveLength(2);
  });

  it('incognito makes record a no-op', async () => {
    const { history, db, settings } = await setup();
    await settings.set('incognito', true);
    await history.record(1, 10);
    expect(await db.query('SELECT id FROM history')).toEqual([]);
    await settings.set('incognito', false);
    await history.record(1, 10);
    expect(await db.query('SELECT id FROM history')).toHaveLength(1);
  });

  it('works without a settings service (incognito then never applies)', async () => {
    const { ports, db } = await setup();
    await createHistoryService(ports).record(1, 5);
    expect(await db.query('SELECT id FROM history')).toHaveLength(1);
  });

  it('rejects an unknown chapter and an invalid duration, writing nothing', async () => {
    const { history, db } = await setup();
    await expect(history.record(99, 5)).rejects.toThrow(/chapter 99/);
    await expect(history.record(1, -1)).rejects.toThrow(/duration/);
    await expect(history.record(1, Number.NaN)).rejects.toThrow(/duration/);
    expect(await db.query('SELECT id FROM history')).toEqual([]);
  });

  it('rounds a fractional duration to whole seconds', async () => {
    const { history, db } = await setup();
    await history.record(1, 2.6);
    expect((await db.query<{ duration_s: number }>('SELECT duration_s FROM history'))[0]?.duration_s).toBe(3);
  });
});

describe('HistoryService.list', () => {
  it('lists newest first with series, chapter, cover and source', async () => {
    const { history, ports } = await setup();
    await history.record(1, 10);
    await ports.clock.advance(1000);
    await history.record(4, 20);
    const items = await history.list({ limit: 10 });
    expect(items.map((i) => i.chapterName)).toEqual(['Beta 1', 'Ch 1']);
    expect(items[1]).toMatchObject({ chapterId: 1, mangaId: 1, sourceId: 1, mangaTitle: 'Alpha Series', coverUrl: 'https://img.example.invalid/a.jpg', durationS: 10 });
    expect(items[0]).toMatchObject({ sourceId: 2, coverUrl: null });
  });

  it('filters by series title, case-insensitively, with % and _ escaped', async () => {
    const { history } = await setup();
    await history.record(1, 1);
    await history.record(4, 1);
    expect((await history.list({ search: 'ALPHA', limit: 10 })).map((i) => i.mangaId)).toEqual([1]);
    expect((await history.list({ search: '_story 100%', limit: 10 })).map((i) => i.mangaId)).toEqual([2]);
    expect(await history.list({ search: '%', limit: 10 })).toHaveLength(1);
    expect(await history.list({ search: 'zzz', limit: 10 })).toEqual([]);
  });

  it('pages with before (exclusive) and limit', async () => {
    const { history, ports } = await setup();
    for (const id of [1, 2, 3]) {
      await history.record(id, 1);
      await ports.clock.advance(1000);
    }
    const first = await history.list({ limit: 2 });
    expect(first.map((i) => i.chapterName)).toEqual(['Ch 3', 'Ch 2']);
    const second = await history.list({ before: first[1]?.readAt, limit: 2 });
    expect(second.map((i) => i.chapterName)).toEqual(['Ch 1']);
  });

  it('clamps the limit to a sane range', async () => {
    const { history } = await setup();
    await history.record(1, 1);
    expect(await history.list({ limit: 0 })).toHaveLength(1);
    expect(await history.list({ limit: -5 })).toHaveLength(1);
    expect(await history.list({ limit: 1_000_000 })).toHaveLength(1);
  });

  it('a series removed from the library still shows its history', async () => {
    const { history, db } = await setup();
    await history.record(1, 1);
    await db.exec('UPDATE manga SET in_library = 0');
    expect(await history.list({ limit: 10 })).toHaveLength(1);
  });
});

describe('HistoryService.remove and clear', () => {
  it('remove deletes one row and nothing else', async () => {
    const { history } = await setup();
    await history.record(1, 1);
    await history.record(2, 1);
    const [a, b] = await history.list({ limit: 10 });
    await history.remove(a!.id);
    expect((await history.list({ limit: 10 })).map((i) => i.id)).toEqual([b!.id]);
    await history.remove(99999); // unknown id is not an error
  });

  it('clear removes all rows but keeps chapters and series', async () => {
    const { history, db } = await setup();
    await history.record(1, 1);
    await history.record(4, 1);
    await history.clear();
    expect(await history.list({ limit: 10 })).toEqual([]);
    expect(await db.query('SELECT id FROM chapter')).toHaveLength(4);
    expect(await db.query('SELECT id FROM manga')).toHaveLength(2);
  });

  it('deleting a chapter cascades to its history', async () => {
    const { history, db } = await setup();
    await history.record(1, 1);
    await db.exec('DELETE FROM chapter WHERE id = 1');
    expect(await history.list({ limit: 10 })).toEqual([]);
  });
});
