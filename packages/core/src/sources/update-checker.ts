import { base64ToBytes, parseRepoIndex } from '@ostrel/shared';
import type { RepoService, SourceService, SourceUpdateInfo } from '../core-api';
import type { RepoRow, SourcePkgRow } from '../db/schema';
import type { Ports } from '../ports';
import { covered } from './installer';
import { loadApkCache } from './apk-repo-manager';
import { verifyIndexSource } from './signing';

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = 'last_update_check';

/**
 * `checkUpdates`: looks at every enabled repository (through `repos.refresh`, which also keeps the cached catalog
 * current and flags a changed key) and reports installed packages whose index version is higher. It only reads
 * package rows: it never installs, never writes package files and never touches `trusted_at`. Permission changes
 * cannot be seen in the index; `planUpdate` finds them when it downloads the new manifest (amendments m4).
 */
export function createUpdateChecker(ports: Ports, repos: Pick<RepoService, 'refresh'>): Pick<SourceService, 'checkUpdates'> {
  const { db, files, clock } = ports;
  let inflight: Promise<SourceUpdateInfo[]> | undefined;

  /** True when a check ran less than 24 h ago. A stored time in the future (clock moved back) or garbage counts as stale. */
  async function throttled(): Promise<boolean> {
    const row = (await db.query<{ value: string }>('SELECT value FROM app_setting WHERE key = ?', [LAST_CHECK_KEY]))[0];
    if (!row) return false;
    const last = Number(row.value);
    const now = clock.now().getTime();
    return Number.isFinite(last) && last <= now && now - last < UPDATE_CHECK_INTERVAL_MS;
  }

  async function updatesFor(repo: RepoRow): Promise<SourceUpdateInfo[] | 'skipped'> {
    if ((await repos.refresh(repo.id)) === 'key-changed') return 'skipped'; // refresh recorded keyChanged
    if (repo.kind === 'apk') {
      // Android extensions: a higher versionCode. The signer is the store's pinned key, checked again when the APK is staged;
      // Android permissions only show once the APK is read, so the plan finds them, not the index.
      const { extensions } = await loadApkCache(ports, repo);
      const rows = await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE repo_id = ? AND trusted_at IS NOT NULL ORDER BY id', [repo.id]);
      const out: SourceUpdateInfo[] = [];
      for (const row of rows) {
        const e = extensions.find((x) => x.pkg === row.pkg_id);
        if (!e || e.versionCode <= row.version) continue;
        out.push({ pkgRowId: row.id, pkgId: row.pkg_id, name: e.name, from: row.version, to: e.versionCode, requiresReapproval: e.contentWarning !== row.content_warning });
      }
      return out;
    }
    const index = parseRepoIndex(await files.read(`repos/${repo.id}/catalog.json`));
    const publicKey = base64ToBytes(index.publicKey);
    const installed = await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE repo_id = ? AND trusted_at IS NOT NULL ORDER BY id', [repo.id]);

    const found: SourceUpdateInfo[] = [];
    for (const row of installed) {
      const entry = index.sources.find((s) => s.id === row.pkg_id);
      if (!entry || entry.version <= row.version || !verifyIndexSource(publicKey, entry)) continue;
      const oldDomains = JSON.parse(row.domains_json) as string[];
      found.push({
        pkgRowId: row.id,
        pkgId: row.pkg_id,
        name: entry.name,
        from: row.version,
        to: entry.version,
        requiresReapproval: entry.domains.some((d) => !covered(d, oldDomains)) || entry.contentWarning !== row.content_warning,
      });
    }
    return found;
  }

  async function check(): Promise<SourceUpdateInfo[]> {
    const eligible = await db.query<RepoRow>('SELECT * FROM repo WHERE enabled = 1 AND key_changed = 0 ORDER BY id');
    const updates: SourceUpdateInfo[] = [];
    let answered = 0;
    for (const repo of eligible) {
      try {
        const result = await updatesFor(repo);
        answered++;
        if (result !== 'skipped') updates.push(...result);
      } catch {
        // an unreachable or broken repository is skipped; the others still count
      }
    }
    // A check where every repository failed (offline) must not use up the day.
    if (eligible.length === 0 || answered > 0) {
      await db.exec('INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [LAST_CHECK_KEY, String(clock.now().getTime())]);
    }
    return updates;
  }

  return {
    async checkUpdates(opts) {
      if (inflight) return inflight;
      if (!opts?.force && (await throttled())) return [];
      if (inflight) return inflight; // another call started while this one read the throttle
      const run = check().finally(() => {
        inflight = undefined;
      });
      inflight = run;
      return run;
    },
  };
}
