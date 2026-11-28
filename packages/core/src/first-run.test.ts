import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from './db/migrations';
import { createCore } from './core';
import { MIGRATIONS } from './db/migrations';
import { createFakePorts } from './testing/fakes';

describe('first run', () => {
  it('a fresh core has no repositories', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.repos.list()).toEqual([]);
  });

  it('a fresh core has no sources', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.sources.list()).toEqual([]);
  });

  it('creating the core twice on the same database is idempotent', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    await createCore(ports);
    const rows = await ports.db.query<{ n: number }>('SELECT COUNT(*) AS n FROM schema_migration');
    expect(rows[0]?.n).toBe(MIGRATIONS.length);
  });

  it('maps stored rows to Repo and SourcePkg values', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    await ports.db.exec(
      'INSERT INTO repo(id,url,name,badge_label,signing_key,added_at,consented_at,enabled,last_refreshed_at) VALUES (1,?,?,?,?,?,?,1,NULL)',
      ['https://repo.example.invalid/x', 'My Repo', 'MR', 'a'.repeat(64), 1000, 1001],
    );
    await ports.db.exec(
      "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,lang,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled,error_count_24h) VALUES (7,1,'com.example.s',3,1,'en',?, 'mixed', ?, ?, ?, 2000, 0, 4)",
      ['b'.repeat(64), JSON.stringify(['example.invalid']), JSON.stringify(['net', 'storage']), 'a'.repeat(64)],
    );
    const [repo] = await core.repos.list();
    expect(repo).toEqual({
      id: 1, url: 'https://repo.example.invalid/x', name: 'My Repo', badgeLabel: 'MR', signingKey: 'a'.repeat(64),
      addedAt: 1000, consentedAt: 1001, enabled: true, lastRefreshedAt: null, keyChanged: false, servedSigningKey: null,
    });
    const [pkg] = await core.sources.list();
    expect(pkg).toEqual({
      id: 7, repoId: 1, pkgId: 'com.example.s', version: 3, sdk: 1, lang: 'en', sha256: 'b'.repeat(64), contentType: 'manga', contentWarning: 'mixed',
      domains: ['example.invalid'], permissions: ['net', 'storage'], signingKey: 'a'.repeat(64), trustedAt: 2000, enabled: false, errorCount24h: 4,
    });
  });
});
