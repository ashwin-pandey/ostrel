import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';

const KEY = 'a'.repeat(64);

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await ports.db.exec(
    "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'com.example.s',1,1,?,'safe','[]','[]',?)",
    ['c'.repeat(64), KEY],
  );
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  return ports;
}

describe('schema', () => {
  it('deleting a repo keeps its packages and sets repo_id to NULL', async () => {
    const { db } = await setup();
    await db.exec('DELETE FROM repo WHERE id = 1');
    const rows = await db.query<{ repo_id: number | null }>('SELECT repo_id FROM source_pkg');
    expect(rows).toEqual([{ repo_id: null }]);
  });

  it('deleting a package cascades to its sub-sources', async () => {
    const { db } = await setup();
    await db.exec('DELETE FROM source_pkg WHERE id = 1');
    expect(await db.query('SELECT * FROM source')).toEqual([]);
  });

  it('rejects an unknown content_warning', async () => {
    const { db } = await setup();
    await expect(
      db.exec("INSERT INTO source_pkg(pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES ('com.example.t',1,1,?,'adult','[]','[]',?)", ['d'.repeat(64), KEY]),
    ).rejects.toThrow();
  });

  it('rejects a second package with the same signing key and package id', async () => {
    const { db } = await setup();
    await expect(
      db.exec("INSERT INTO source_pkg(pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES ('com.example.s',2,1,?,'safe','[]','[]',?)", ['e'.repeat(64), KEY]),
    ).rejects.toThrow();
  });

  it('rejects duplicate sub-source keys within a package', async () => {
    const { db } = await setup();
    await expect(db.exec("INSERT INTO source(source_pkg_id,key,name,lang) VALUES (1,'en','Again','en')")).rejects.toThrow();
  });

  it('rejects a duplicate repository URL', async () => {
    const { db } = await setup();
    await expect(db.exec('INSERT INTO repo(url,name,signing_key,added_at,consented_at) VALUES (?,?,?,2,2)', ['https://r.example.invalid/x', 'R2', KEY])).rejects.toThrow();
  });

  it('creates no rows at all on a fresh database (nothing is seeded)', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    for (const table of ['repo', 'source_pkg', 'source', 'app_setting']) {
      const rows = await ports.db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
      expect(rows[0]?.n, table).toBe(0);
    }
  });
});

describe('source state tables (migration 0004)', () => {
  it('source_cookie_jar and source_storage exist and cascade with their source', async () => {
    const { db } = await setup();
    await db.exec("INSERT INTO source_cookie_jar(source_id, blob, updated_at) VALUES (1, 'x', 1)");
    await db.exec("INSERT INTO source_storage(source_id, key, value) VALUES (1, 'k', 'v')");
    await db.exec('DELETE FROM source_pkg WHERE id = 1');
    expect(await db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
    expect(await db.query('SELECT * FROM source_storage')).toEqual([]);
  });

  it('one jar per source and one value per (source, key)', async () => {
    const { db } = await setup();
    await db.exec("INSERT INTO source_cookie_jar(source_id, blob, updated_at) VALUES (1, 'x', 1)");
    await expect(db.exec("INSERT INTO source_cookie_jar(source_id, blob, updated_at) VALUES (1, 'y', 2)")).rejects.toThrow();
    await db.exec("INSERT INTO source_storage(source_id, key, value) VALUES (1, 'k', 'v')");
    await expect(db.exec("INSERT INTO source_storage(source_id, key, value) VALUES (1, 'k', 'w')")).rejects.toThrow();
  });
});
