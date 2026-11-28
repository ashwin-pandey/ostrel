import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeClock, createFakePorts } from '../testing/fakes';
import { BackupFormatError, BackupVersionError } from './format';

const KEY = 'a'.repeat(64);
const dec = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const enc = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));

/** One repo, one package with two sub-sources, two series (one in two categories), progress, history and sentinels. */
async function seeded() {
  const ports = createFakePorts({ clock: createFakeClock(new Date('2026-03-04T05:06:07Z')) });
  const core = await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://repo.example.invalid/main/catalog.json', 'Main Repo', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (1,1,'com.example.pkg',1,1,?,'safe','[]','[]',?,5)", ['c'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S1','en'), (2,1,'es','S2','es')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,cover_url,author,description,status,genres_json,in_library,added_at,reading_mode) VALUES (1,1,'/a','Alpha','https://img.example.invalid/a.jpg','Au','Desc','ongoing','[\"g1\"]',1,100,'webtoon'), (2,2,'/b','Beta',NULL,NULL,NULL,'unknown','[]',1,200,NULL), (3,1,'/c','Not In Library',NULL,NULL,NULL,'unknown','[]',0,NULL,NULL)");
  for (const [id, manga, key, read, bm, page] of [[1, 1, 'c1', 1, 0, 9], [2, 1, 'c2', 0, 1, 0], [3, 1, 'c3', 0, 0, 0], [4, 2, 'd1', 0, 0, 4]] as const) {
    await db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,read,bookmark,last_page_read,position) VALUES (?,?,?,?,?,?,?,?)', [id, manga, key, `Ch ${key}`, read, bm, page, id]);
  }
  await db.exec("INSERT INTO category(id,name,sort,hidden) VALUES (1,'Reading',0,0), (2,'Secret',1,1)");
  await db.exec('INSERT INTO manga_category(manga_id,category_id) VALUES (1,1), (1,2), (2,2)');
  await db.exec('INSERT INTO history(chapter_id,day,read_at,duration_s) VALUES (1,20000,1700000000000,120), (4,20001,1700086400000,30)');
  // things a backup must never contain
  await db.exec("INSERT INTO app_setting(key,value) VALUES ('cookie-jar-key','SENTINEL_COOKIEKEY'), ('last_error:1','SENTINEL_ERRORTEXT'), ('hideNsfw','false')");
  await ports.secrets.set('cookie-jar-key', 'SENTINEL_SECRET');
  await ports.files.write(`sources/${KEY}/com.example.pkg/1/index.js`, new TextEncoder().encode('SENTINEL_SOURCE_CODE'));
  return { ports, core, db };
}

describe('BackupService.export', () => {
  it('writes the ostrel-backup v1 header and the creation time from the clock', async () => {
    const { core } = await seeded();
    const b = dec(await core.backup.export());
    expect(b).toMatchObject({ format: 'ostrel-backup', version: 1, createdAt: '2026-03-04T05:06:07.000Z' });
  });

  it('contains repos, categories, library and history', async () => {
    const { core } = await seeded();
    const b = dec(await core.backup.export());
    expect(b.repos).toEqual([{ url: 'https://repo.example.invalid/main/catalog.json', name: 'Main Repo' }]);
    expect(b.categories).toEqual([{ name: 'Reading', sort: 0, hidden: false }, { name: 'Secret', sort: 1, hidden: true }]);
    expect(b.library).toHaveLength(2); // the series that is not in the library is left out
    const alpha = b.library.find((e: { title: string }) => e.title === 'Alpha');
    expect(alpha).toMatchObject({
      source: { signingKey: KEY, pkgId: 'com.example.pkg', sourceKey: 'en' },
      remoteKey: '/a',
      contentType: 'manga',
      author: 'Au',
      description: 'Desc',
      status: 'ongoing',
      genres: ['g1'],
      addedAt: 100,
      readingMode: 'webtoon',
      categories: ['Reading', 'Secret'],
    });
    expect(alpha.chapters).toEqual([
      { remoteKey: 'c1', read: true, bookmark: false, lastPageRead: 9 },
      { remoteKey: 'c2', read: false, bookmark: true, lastPageRead: 0 },
    ]); // chapters without any state are not listed
    expect(b.history).toEqual([
      { source: { signingKey: KEY, pkgId: 'com.example.pkg', sourceKey: 'en' }, mangaKey: '/a', chapterKey: 'c1', day: 20000, readAt: 1700000000000, durationS: 120 },
      { source: { signingKey: KEY, pkgId: 'com.example.pkg', sourceKey: 'es' }, mangaKey: '/b', chapterKey: 'd1', day: 20001, readAt: 1700086400000, durationS: 30 },
    ]);
  });

  it('refers to sources by signing key, package id and source key, never by row id', async () => {
    const { core } = await seeded();
    const text = new TextDecoder().decode(await core.backup.export());
    for (const e of dec(enc(text)).library) {
      expect(Object.keys(e)).not.toContain('sourceId');
      expect(Object.keys(e)).not.toContain('id');
    }
  });

  it('contains no secrets, cookies, settings, error text or package files', async () => {
    const { core } = await seeded();
    const text = new TextDecoder().decode(await core.backup.export());
    for (const sentinel of ['SENTINEL_COOKIEKEY', 'SENTINEL_ERRORTEXT', 'SENTINEL_SECRET', 'SENTINEL_SOURCE_CODE', 'cookie', 'hideNsfw', 'trusted_at', 'sha256']) {
      expect(text).not.toContain(sentinel);
    }
  });

  it('is stable for the same data and clock', async () => {
    const { core } = await seeded();
    const a = await core.backup.export();
    const b = await core.backup.export();
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('exports an empty app as empty lists', async () => {
    const core = await createCore(createFakePorts());
    expect(dec(await core.backup.export())).toMatchObject({ repos: [], categories: [], library: [], history: [] });
  });
});

describe('BackupService.restore', () => {
  it('returns the repositories in pendingRepos and adds none', async () => {
    const { core } = await seeded();
    const data = await core.backup.export();
    const fresh = createFakePorts();
    const other = await createCore(fresh);
    const res = await other.backup.restore(data);
    expect(res.pendingRepos).toEqual([{ url: 'https://repo.example.invalid/main/catalog.json', name: 'Main Repo' }]);
    expect(await other.repos.list()).toEqual([]);
    expect(await fresh.db.query('SELECT id FROM repo')).toEqual([]);
  });

  it('leaves out repositories that are already added', async () => {
    const { core } = await seeded();
    const res = await core.backup.restore(await core.backup.export());
    expect(res.pendingRepos).toEqual([]);
  });

  it('never installs a source or touches packages and files', async () => {
    const { core } = await seeded();
    const data = await core.backup.export();
    const fresh = createFakePorts();
    const other = await createCore(fresh);
    await other.backup.restore(data);
    expect(await fresh.db.query('SELECT id FROM source_pkg')).toEqual([]);
    expect(await fresh.db.query('SELECT id FROM source')).toEqual([]);
    expect(await fresh.files.list('sources')).toEqual([]);
    expect(fresh.http.calls).toEqual([]); // restore never touches the network
  });

  it('restores categories in order with their hidden flag, and reports library 0 and history 0 in Phase 2', async () => {
    const { core } = await seeded();
    const data = await core.backup.export();
    const other = await createCore(createFakePorts());
    const res = await other.backup.restore(data);
    expect(res).toMatchObject({ categories: 2, library: 0, history: 0 });
    expect(await other.categories.list()).toMatchObject([{ name: 'Reading', hidden: false }, { name: 'Secret', hidden: true }]);
  });

  it('restoring twice does not duplicate categories', async () => {
    const { core } = await seeded();
    const data = await core.backup.export();
    const other = await createCore(createFakePorts());
    await other.backup.restore(data);
    const second = await other.backup.restore(data);
    expect(second.categories).toBe(0);
    expect(await other.categories.list()).toHaveLength(2);
  });

  it('keeps existing categories as they are and appends new ones after them', async () => {
    const { core } = await seeded();
    const data = await core.backup.export();
    const other = await createCore(createFakePorts());
    await other.categories.create('Mine');
    await other.categories.create('reading'); // same name as a backup category, different case
    await other.categories.setHidden((await other.categories.list())[1]!.id, true);
    const res = await other.backup.restore(data);
    expect(res.categories).toBe(1); // only Secret is new
    expect((await other.categories.list()).map((c) => [c.name, c.hidden])).toEqual([['Mine', false], ['reading', true], ['Secret', true]]);
  });

  it('rejects a file with another format, a newer version, bad JSON or the wrong shape, changing nothing', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    await expect(core.backup.restore(enc({ format: 'something-else', version: 1 }))).rejects.toThrow(BackupFormatError);
    await expect(core.backup.restore(enc({ format: 'ostrel-backup', version: 2, repos: [], categories: [], library: [], history: [] }))).rejects.toThrow(BackupVersionError);
    await expect(core.backup.restore(enc({ format: 'ostrel-backup', version: 0, repos: [], categories: [], library: [], history: [] }))).rejects.toThrow(BackupFormatError);
    await expect(core.backup.restore(enc('{nope'))).rejects.toThrow(BackupFormatError);
    await expect(core.backup.restore(enc('[]'))).rejects.toThrow(BackupFormatError);
    await expect(core.backup.restore(enc({ format: 'ostrel-backup', version: 1, repos: 'x', categories: [], library: [], history: [] }))).rejects.toThrow(BackupFormatError);
    await expect(core.backup.restore(new Uint8Array([0xff, 0xfe, 0x00]))).rejects.toThrow(BackupFormatError);
    expect(await ports.db.query('SELECT id FROM category')).toEqual([]);
  });

  it('treats the file as untrusted: bad repo addresses and category names are skipped, lists are capped', async () => {
    const core = await createCore(createFakePorts());
    const res = await core.backup.restore(
      enc({
        format: 'ostrel-backup',
        version: 1,
        createdAt: 'x',
        repos: [
          { url: 'http://repo.example.invalid/x', name: 'plain http' },
          { url: 'https://127.0.0.1/x', name: 'ip' },
          { url: 'https://user@repo.example.invalid/x', name: 'userinfo' },
          { url: 'https://Good.Example.Invalid/x', name: 'Good' },
          { url: 'https://good.example.invalid/x', name: 'Duplicate' },
          { url: 'https://ok2.example.invalid/x', name: 'n'.repeat(500) },
          { url: 42, name: 'not a string' },
        ],
        categories: [{ name: '' }, { name: '   ' }, { name: 'x'.repeat(500) }, { name: 'Fine', sort: 'nope', hidden: 'yes' }, { name: 'fine' }, 7, null],
        library: [],
        history: [],
      }),
    );
    expect(res.pendingRepos.map((r) => r.url)).toEqual(['https://good.example.invalid/x', 'https://ok2.example.invalid/x']);
    expect(res.pendingRepos[1]?.name).toHaveLength(200);
    expect(res.categories).toBe(1);
    expect((await core.categories.list()).map((c) => [c.name, c.hidden])).toEqual([['Fine', false]]);
  });

  it('refuses a file that is far too large before parsing it', async () => {
    const core = await createCore(createFakePorts());
    await expect(core.backup.restore(new Uint8Array(21 * 1024 * 1024))).rejects.toThrow(BackupFormatError);
  });

  it('a failure while writing categories leaves none behind (all or nothing)', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    await ports.db.exec("CREATE TRIGGER fail_on_third BEFORE INSERT ON category WHEN NEW.name = 'Boom' BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await expect(core.backup.restore(enc({ format: 'ostrel-backup', version: 1, repos: [], categories: [{ name: 'One' }, { name: 'Two' }, { name: 'Boom' }], library: [], history: [] }))).rejects.toThrow();
    expect(await core.categories.list()).toEqual([]);
  });
});
