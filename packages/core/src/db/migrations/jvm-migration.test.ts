import { describe, expect, it } from 'vitest';
import { createCore } from '../../core';
import { createFakePorts } from '../../testing/fakes';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from './index';

const columns = async (db: ReturnType<typeof createFakePorts>['db'], table: string) => (await db.query<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)).map((r) => r.name);

describe('0030_jvm_sources (ITT-98 J1.5)', () => {
  it('adds repo.kind and the backend columns on source_pkg with js and catalog defaults', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    expect(await columns(ports.db, 'repo')).toContain('kind');
    expect(await columns(ports.db, 'source_pkg')).toEqual(expect.arrayContaining(['backend', 'apk_sha256', 'lib_version', 'android_perms_json']));
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
    await ports.db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'com.example.s',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), 'a'.repeat(64)]);
    expect(await ports.db.query('SELECT kind FROM repo')).toEqual([{ kind: 'catalog' }]);
    expect(await ports.db.query('SELECT backend, apk_sha256, lib_version, android_perms_json FROM source_pkg')).toEqual([{ backend: 'js', apk_sha256: null, lib_version: null, android_perms_json: null }]);
  });

  it('rejects an unknown repo kind or backend', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    await expect(ports.db.exec("INSERT INTO repo(url,name,signing_key,added_at,consented_at,kind) VALUES ('https://r.example.invalid/y','R','k',1,1,'zip')")).rejects.toThrow();
    await ports.db.exec("INSERT INTO repo(id,url,name,signing_key,added_at,consented_at,kind) VALUES (2,'https://r.example.invalid/z','R','k',1,1,'apk')");
    await expect(ports.db.exec("INSERT INTO source_pkg(repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,backend) VALUES (2,'p',1,1,'x','safe','[]','[]','k','wasm')")).rejects.toThrow();
  });

  it('source_contacted_domain keeps one row per source and domain and cascades with the source', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    const { db } = ports;
    await db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'p',1,1,'x','safe','[]','[]','k')");
    await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    expect(await columns(db, 'source_contacted_domain')).toEqual(['source_id', 'domain', 'first_at', 'last_at', 'count', 'state']);
    await db.exec("INSERT INTO source_contacted_domain(source_id,domain,first_at,last_at) VALUES (1,'cdn.example.invalid',5,5)");
    await expect(db.exec("INSERT INTO source_contacted_domain(source_id,domain,first_at,last_at) VALUES (1,'cdn.example.invalid',6,6)")).rejects.toThrow();
    expect(await db.query('SELECT count FROM source_contacted_domain')).toEqual([{ count: 1 }]);
    await db.exec('DELETE FROM source WHERE id = 1');
    expect(await db.query('SELECT * FROM source_contacted_domain')).toEqual([]);
  });

  it('applies on top of an existing 0022 database and keeps its rows', async () => {
    const ports = createFakePorts();
    await runMigrations(ports.db, ports.clock, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === '0022_download_pages_key') + 1));
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
    await runMigrations(ports.db, ports.clock, MIGRATIONS);
    expect(await ports.db.query('SELECT id, kind FROM repo')).toEqual([{ id: 1, kind: 'catalog' }]);
  });

  it('0031_strict_mode: contacted domains get a state, and approved hosts are kept per package and cascade with it', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    const { db } = ports;
    await db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'p',1,1,'x','safe','[]','[]','k')");
    await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'a','S','en')");
    await db.exec("INSERT INTO source_contacted_domain(source_id,domain,first_at,last_at) VALUES (1,'a.example.invalid',1,1)");
    expect(await db.query('SELECT state FROM source_contacted_domain')).toEqual([{ state: 'seen' }]);
    await expect(db.exec("UPDATE source_contacted_domain SET state = 'blocked'")).rejects.toThrow();
    await db.exec("UPDATE source_contacted_domain SET state = 'pending'");
    expect(await columns(db, 'source_pkg_host')).toEqual(['source_pkg_id', 'host', 'approved_at']);
    await db.exec("INSERT INTO source_pkg_host(source_pkg_id,host,approved_at) VALUES (1,'h.example.invalid',5)");
    await expect(db.exec("INSERT INTO source_pkg_host(source_pkg_id,host,approved_at) VALUES (1,'h.example.invalid',6)")).rejects.toThrow();
    await db.exec('DELETE FROM source_pkg WHERE id = 1');
    expect(await db.query('SELECT * FROM source_pkg_host')).toEqual([]);
  });
});
