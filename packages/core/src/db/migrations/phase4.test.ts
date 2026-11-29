import { describe, expect, it } from 'vitest';
import { createCore } from '../../core';
import { createFakePorts } from '../../testing/fakes';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from './index';

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'com.example.s',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), 'a'.repeat(64)]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title) VALUES (1,1,'m1','Title')");
  await db.exec("INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES (1,1,'c1','Chapter 1',0)");
  return ports;
}

const columns = async (db: Awaited<ReturnType<typeof setup>>['db'], table: string) => (await db.query<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)).map((r) => r.name);

describe('phase 4 migrations', () => {
  it('fresh core has the download and download_page tables', async () => {
    const { db } = await setup();
    expect(await columns(db, 'download')).toEqual(['id', 'chapter_id', 'state', 'page_count', 'bytes', 'error', 'attempts', 'priority', 'queued_at', 'started_at', 'finished_at', 'pages_key']);
    expect(await columns(db, 'download_page')).toEqual(['download_id', 'idx', 'file', 'mime', 'bytes']);
    const idx = await db.query<{ name: string }>("SELECT name FROM pragma_index_list('download')");
    expect(idx.length).toBeGreaterThanOrEqual(2); // the UNIQUE(chapter_id) index and the queue index
    const queueIndex = (await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'download' AND sql IS NOT NULL")).map((r) => r.name);
    expect(queueIndex).toHaveLength(1);
  });

  it('deleting a chapter cascades to its download and pages', async () => {
    const { db } = await setup();
    await db.exec("INSERT INTO download(id,chapter_id,state,queued_at) VALUES (1,1,'done',5)");
    await db.exec("INSERT INTO download_page(download_id,idx,file,mime,bytes) VALUES (1,1,'0001.jpg','image/jpeg',10)");
    await db.exec('DELETE FROM chapter WHERE id = 1');
    expect(await db.query('SELECT * FROM download')).toEqual([]);
    expect(await db.query('SELECT * FROM download_page')).toEqual([]);
  });

  it('download.state rejects an unknown value', async () => {
    const { db } = await setup();
    await expect(db.exec("INSERT INTO download(chapter_id,state,queued_at) VALUES (1,'paused',5)")).rejects.toThrow();
    for (const state of ['queued', 'running', 'done', 'failed']) {
      await db.exec('DELETE FROM download');
      await db.exec('INSERT INTO download(chapter_id,state,queued_at) VALUES (1,?,5)', [state]);
    }
  });

  it('a chapter has at most one download row and the defaults are 0 and NULL', async () => {
    const { db } = await setup();
    await db.exec("INSERT INTO download(chapter_id,state,queued_at) VALUES (1,'queued',5)");
    await expect(db.exec("INSERT INTO download(chapter_id,state,queued_at) VALUES (1,'queued',6)")).rejects.toThrow();
    expect(await db.query('SELECT bytes, attempts, priority, page_count, error, started_at, finished_at FROM download')).toEqual([
      { bytes: 0, attempts: 0, priority: 0, page_count: null, error: null, started_at: null, finished_at: null },
    ]);
  });

  it('chapter.found_at and manga.last_new_chapter_at exist and default to NULL', async () => {
    const { db } = await setup();
    expect(await db.query('SELECT found_at FROM chapter')).toEqual([{ found_at: null }]);
    expect(await db.query('SELECT last_new_chapter_at FROM manga')).toEqual([{ last_new_chapter_at: null }]);
    const names = (await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_chapter_found_at'")).map((r) => r.name);
    expect(names).toEqual(['idx_chapter_found_at']);
  });

  it('migrations 0020 and 0021 apply after 0011 on an existing library database and are idempotent', async () => {
    const ports = createFakePorts();
    await ports.db.exec('PRAGMA foreign_keys = ON');
    const upTo0012 = MIGRATIONS.filter((m) => m.id <= '0012');
    expect(MIGRATIONS.map((m) => m.id)).toEqual(expect.arrayContaining(['0020_downloads', '0021_updates', '0022_download_pages_key']));
    await runMigrations(ports.db, ports.clock, upTo0012);
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'com.example.s',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), 'a'.repeat(64)]);
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    await ports.db.exec("INSERT INTO manga(id,source_id,remote_key,title,in_library) VALUES (1,1,'m1','Kept',1)");
    await ports.db.exec("INSERT INTO chapter(id,manga_id,remote_key,name,position,downloaded) VALUES (1,1,'c1','Ch',0,0)");
    await runMigrations(ports.db, ports.clock, MIGRATIONS);
    await runMigrations(ports.db, ports.clock, MIGRATIONS);
    const applied = (await ports.db.query<{ id: string }>('SELECT id FROM schema_migration ORDER BY id')).map((r) => r.id);
    expect(applied).toEqual(MIGRATIONS.map((m) => m.id));
    expect(await ports.db.query('SELECT title, in_library, last_new_chapter_at FROM manga')).toEqual([{ title: 'Kept', in_library: 1, last_new_chapter_at: null }]);
    expect(await ports.db.query('SELECT name, found_at FROM chapter')).toEqual([{ name: 'Ch', found_at: null }]);
  });
});

describe('0022_download_pages_key', () => {
  it('download.pages_key exists and is NULL until the page list is first fetched', async () => {
    const { db } = await setup();
    await db.exec("INSERT INTO download(chapter_id,state,queued_at) VALUES (1,'queued',5)");
    expect(await db.query('SELECT pages_key FROM download')).toEqual([{ pages_key: null }]);
  });

  it('applies on a database that already has 0020 and 0021 with rows in download, keeping them', async () => {
    const ports = createFakePorts();
    await ports.db.exec('PRAGMA foreign_keys = ON');
    await runMigrations(ports.db, ports.clock, MIGRATIONS.filter((m) => m.id <= '0021_updates'));
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'com.example.s',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), 'a'.repeat(64)]);
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    await ports.db.exec("INSERT INTO manga(id,source_id,remote_key,title) VALUES (1,1,'m1','T')");
    await ports.db.exec("INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES (1,1,'c1','Ch',0)");
    await ports.db.exec("INSERT INTO download(chapter_id,state,queued_at,page_count) VALUES (1,'running',5,12)");
    await runMigrations(ports.db, ports.clock, MIGRATIONS);
    expect(await ports.db.query('SELECT state, page_count, pages_key FROM download')).toEqual([{ state: 'running', page_count: 12, pages_key: null }]);
  });
});

describe('StorageFullError', () => {
  it('is an Error named StorageFullError that adapters can throw and core can match by class', async () => {
    const { StorageFullError } = await import('../../ports');
    const e = new StorageFullError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('StorageFullError');
  });
});
