import type { Permission } from '@ostrel/shared';
import type { Runner } from '@ostrel/source-runtime';
import { runMigrations, type Migration } from './db/migrate';
import { MIGRATIONS } from './db/migrations';
import type { RepoRow, SourcePkgRow } from './db/schema';
import { createStubCore, type Core } from './core-api';
import type { Repo, SourcePkg } from './model';
import type { Ports } from './ports';

export type { Core } from './core-api';

export type CoreOptions = {
  migrations?: readonly Migration[];
  /** Sandbox runner used for source calls; absent in tests that never call a source. */
  runner?: Runner;
};

const toRepo = (r: RepoRow): Repo => ({
  id: r.id,
  url: r.url,
  name: r.name,
  badgeLabel: r.badge_label,
  signingKey: r.signing_key,
  addedAt: r.added_at,
  consentedAt: r.consented_at,
  enabled: r.enabled === 1,
  lastRefreshedAt: r.last_refreshed_at,
  keyChanged: r.key_changed === 1,
});

function parseList<T>(json: string, what: string): T[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new Error(`stored ${what} is not a list`);
  return value as T[];
}

const toSourcePkg = (r: SourcePkgRow): SourcePkg => ({
  id: r.id,
  repoId: r.repo_id,
  pkgId: r.pkg_id,
  version: r.version,
  sdk: r.sdk,
  lang: r.lang,
  sha256: r.sha256,
  contentType: r.content_type,
  contentWarning: r.content_warning,
  domains: parseList<string>(r.domains_json, 'domains'),
  permissions: parseList<Permission>(r.perms_json, 'permissions'),
  signingKey: r.signing_key,
  trustedAt: r.trusted_at,
  enabled: r.enabled === 1,
  errorCount24h: r.error_count_24h,
});

/** Opens core on the given ports: turns on foreign keys, runs migrations. Nothing is seeded. */
export async function createCore(ports: Ports, options: CoreOptions = {}): Promise<Core> {
  await ports.db.exec('PRAGMA foreign_keys = ON');
  await runMigrations(ports.db, ports.clock, options.migrations ?? MIGRATIONS);
  // Services not built yet come from the stub and throw NotImplementedError until their task replaces them.
  return createStubCore({
    repos: {
      list: async () => (await ports.db.query<RepoRow>('SELECT * FROM repo ORDER BY id')).map(toRepo),
    },
    sources: {
      list: async () => (await ports.db.query<SourcePkgRow>('SELECT * FROM source_pkg ORDER BY id')).map(toSourcePkg),
    },
  });
}
