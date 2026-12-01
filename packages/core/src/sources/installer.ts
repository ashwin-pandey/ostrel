import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ManifestSchema, SUPPORTED_SDK, base64ToBytes, parseRepoIndex, signedMessage, type IndexSource, type Manifest, type Permission, type RepoIndex } from '@ostrel/shared';
import type { AvailablePackage, InstallPlan, SourceInfo, SourceService, UpdatePlan } from '../core-api';
import type { RepoRow, SourcePkgRow } from '../db/schema';
import { fetchRepoResource } from '../net/repo-fetch';
import { hostMatches, parseStrictUrl, resolveUrl } from '../net/url';
import type { DbTx, Ports } from '../ports';
import {
  AlreadyInstalledError,
  DowngradeError,
  NotTrustedError,
  PackageHostError,
  PackageNotFoundError,
  PackageVerifyError,
  PkgNotFoundError,
  PlanConsumedError,
  ReapprovalRequiredError,
  RepoKeyChangedError,
  RepoNotFoundError,
  UninstallBlockedError,
  UnsupportedSdkError,
} from './errors';
import { createApkInstaller } from './apk-installer';
import { toSourcePkg } from './rows';
import { verifyPackageSignature } from './signing';
import { extractPackage } from './zip-extract';

/** How long a verified package is held between `plan*` and `install`/`applyUpdate`. */
export const PLAN_TTL_MS = 10 * 60 * 1000;

export type InstallerOptions = {
  /** Number of library rows that use a package. Phase 3 wires the real query; until then nothing is in use. */
  libraryRowCount?: (pkgRowId: number) => Promise<number>;
  /**
   * Called after a package was revoked, disabled or uninstalled (no id: every package), so that its queued and running
   * calls can be cancelled. `createCore` wires it to the invoker's call registry.
   */
  onDeactivate?: (pkgRowId?: number) => void;
  /** Called after an Android package was unloaded from the JVM by an uninstall, so whatever is remembered about it can go. */
  onJvmUnload?: (pkg: string) => void;
};

type Extracted = { manifest: Uint8Array; code: Uint8Array; icon?: Uint8Array };
type Held = { bytes: Uint8Array; sha256: string; signature: string; publicKey: Uint8Array; signingKey: string; expiresAt: number };

const hex = (b: Uint8Array) => bytesToHex(sha256(b));
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/** Is domain pattern `d` already covered by something in `old`? (`*.x` covers `a.x` and `*.a.x`.) */
export function covered(d: string, old: readonly string[]): boolean {
  return old.some((o) => {
    if (o === d) return true;
    if (!o.startsWith('*.')) return false;
    const suffix = o.slice(1);
    return d.startsWith('*.') ? d.slice(1).endsWith(suffix) : d.endsWith(suffix);
  });
}

const settingsKey = {
  maxVersion: (signingKey: string, pkgId: string) => `pkg_max_version:${signingKey}:${pkgId}`,
  codeSha: (pkgRowId: number) => `pkg_code_sha256:${pkgRowId}`,
  /** Set when a package was removed but its record had to stay (series records point at it): such a package is installed again from scratch. */
  removed: (pkgRowId: number) => `pkg_removed:${pkgRowId}`,
};

const versionDir = (signingKey: string, pkgId: string, version: number) => `sources/${signingKey}/${pkgId}/${version}`;

export function createSourceInstaller(
  ports: Ports,
  options: InstallerOptions = {},
): Pick<SourceService, 'list' | 'listSources' | 'available' | 'planInstall' | 'install' | 'planUpdate' | 'applyUpdate' | 'setEnabled' | 'setPinned' | 'revoke' | 'revokeAll' | 'uninstall'> {
  const { db, files, clock } = ports;
  const libraryRowCount = options.libraryRowCount ?? (async () => 0);
  const held = new Map<string, Held>();

  // One mutation at a time: install, update, revoke and uninstall never interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const locked = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  const repoById = async (id: number) => (await db.query<RepoRow>('SELECT * FROM repo WHERE id = ?', [id]))[0];
  const pkgById = async (id: number) => (await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE id = ?', [id]))[0];
  const setting = async (key: string) => (await db.query<{ value: string }>('SELECT value FROM app_setting WHERE key = ?', [key]))[0]?.value;

  async function loadRepo(id: number): Promise<{ repo: RepoRow; index: RepoIndex; publicKey: Uint8Array }> {
    const repo = await repoById(id);
    if (!repo) throw new RepoNotFoundError(id);
    if (repo.key_changed === 1) throw new RepoKeyChangedError();
    const index = parseRepoIndex(await files.read(`repos/${id}/catalog.json`));
    if (index.signingKey !== repo.signing_key) throw new RepoKeyChangedError();
    return { repo, index, publicKey: base64ToBytes(index.publicKey) };
  }

  const entryOf = (index: RepoIndex, pkgId: string): IndexSource => {
    const entry = index.sources.find((s) => s.id === pkgId);
    if (!entry) throw new PackageNotFoundError(pkgId);
    if (entry.sdk > SUPPORTED_SDK) throw new UnsupportedSdkError(entry.sdk);
    return entry;
  };

  function parseManifest(bytes: Uint8Array): Manifest {
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new PackageVerifyError('MANIFEST_INVALID', 'manifest.json is not valid JSON');
    }
    const parsed = ManifestSchema.safeParse(json);
    if (!parsed.success) throw new PackageVerifyError('MANIFEST_INVALID', `invalid manifest: ${parsed.error.issues[0]?.message ?? ''}`);
    return parsed.data;
  }

  function checkAgainstIndex(manifest: Manifest, entry: IndexSource): void {
    const same =
      manifest.id === entry.id &&
      manifest.version === entry.version &&
      manifest.sdk === entry.sdk &&
      manifest.contentWarning === entry.contentWarning &&
      manifest.contentType === entry.contentType &&
      sameSet(manifest.domains, entry.domains);
    if (!same) throw new PackageVerifyError('MANIFEST_MISMATCH', 'the package manifest does not match the repository index');
  }

  /** Hash, signature, extraction and manifest checks on bytes that are about to be trusted. Pure: touches nothing. */
  async function verifyBytes(bytes: Uint8Array, entry: IndexSource, publicKey: Uint8Array): Promise<{ extracted: Extracted; manifest: Manifest }> {
    if (hex(bytes) !== entry.sha256) throw new PackageVerifyError('HASH_MISMATCH', 'the downloaded package does not match the repository index');
    if (!verifyPackageSignature(publicKey, signedMessage(entry.id, entry.version, entry.sha256), base64ToBytes(entry.signature))) {
      throw new PackageVerifyError('BAD_SIGNATURE', 'the package signature is not valid for the repository key');
    }
    const extracted = await extractPackage(bytes);
    const manifest = parseManifest(extracted.manifest);
    checkAgainstIndex(manifest, entry);
    return { extracted, manifest };
  }

  async function downloadAndHold(kind: 'i' | 'u', repo: RepoRow, index: RepoIndex, publicKey: Uint8Array, entry: IndexSource) {
    const repoUrl = parseStrictUrl(repo.url);
    const allowed = (host: string) => host === repoUrl.host || hostMatches(host, index.hosts ?? []);
    const pkgUrl = resolveUrl(repoUrl, entry.package);
    if (!allowed(pkgUrl.host)) throw new PackageHostError(pkgUrl.host);
    const res = await fetchRepoResource(ports, pkgUrl, {
      accept: 'application/zip, application/octet-stream',
      checkHop: (next) => {
        if (!allowed(next.host)) throw new PackageHostError(next.host);
      },
    });
    const verified = await verifyBytes(res.body, entry, publicKey);
    const now = clock.now().getTime();
    for (const [k, h] of held) if (h.expiresAt <= now) held.delete(k);
    held.set(`${kind}:${repo.id}:${entry.id}:${entry.sha256}`, { bytes: res.body, sha256: entry.sha256, signature: entry.signature, publicKey, signingKey: repo.signing_key, expiresAt: now + PLAN_TTL_MS });
    return { ...verified, extraHost: pkgUrl.host === repoUrl.host ? null : pkgUrl.host };
  }

  function take(key: string): Held {
    const h = held.get(key);
    held.delete(key);
    if (!h || h.expiresAt <= clock.now().getTime()) throw new PlanConsumedError();
    return h;
  }

  /** Re-verifies the held bytes (never trusts the plan object) and returns what to write. */
  async function reverify(kind: 'i' | 'u', repoId: number, pkgId: string, sha: string) {
    const h = take(`${kind}:${repoId}:${pkgId}:${sha}`);
    const repo = await repoById(repoId);
    if (!repo) throw new RepoNotFoundError(repoId);
    if (repo.key_changed === 1 || repo.signing_key !== h.signingKey) throw new RepoKeyChangedError();
    // Hash and signature are checked again against the held bytes; identity comes from the bytes, not the plan.
    if (hex(h.bytes) !== h.sha256) throw new PackageVerifyError('HASH_MISMATCH', 'the held package changed');
    const extracted = await extractPackage(h.bytes);
    const manifest = parseManifest(extracted.manifest);
    if (manifest.id !== pkgId) throw new PackageVerifyError('MANIFEST_MISMATCH', 'the package id changed');
    if (!verifyPackageSignature(h.publicKey, signedMessage(manifest.id, manifest.version, h.sha256), base64ToBytes(h.signature))) {
      throw new PackageVerifyError('BAD_SIGNATURE', 'the package signature is not valid for the repository key');
    }
    return { repo, extracted, manifest, sha: h.sha256 };
  }

  const randomId = () => (globalThis.crypto?.randomUUID?.() ?? `${clock.now().getTime()}-${Math.random().toString(36).slice(2)}`).replace(/[^a-z0-9-]/gi, '');

  /** Writes the three files to staging, then moves them into the version directory. Cleans up after itself on failure. */
  async function writeVersion(signingKey: string, pkgId: string, version: number, extracted: Extracted): Promise<string> {
    const staging = `staging/${randomId()}`;
    const dir = versionDir(signingKey, pkgId, version);
    const existed = (await files.stat(dir)) !== null;
    try {
      const entries: [string, Uint8Array][] = [['manifest.json', extracted.manifest], ['index.js', extracted.code]];
      if (extracted.icon) entries.push(['icon.png', extracted.icon]);
      for (const [name, data] of entries) await files.write(`${staging}/${name}`, data);
      for (const [name] of entries) await files.replace(`${staging}/${name}`, `${dir}/${name}`);
    } catch (e) {
      if (!existed) await files.removeRecursive(dir).catch(() => undefined);
      throw e;
    } finally {
      await files.removeRecursive(staging).catch(() => undefined);
    }
    return dir;
  }

  async function upsertSources(tx: DbTx, pkgRowId: number, manifest: Manifest): Promise<void> {
    for (const s of manifest.sources) {
      await tx.exec(
        `INSERT INTO source(source_pkg_id, key, name, lang, home_url, message) VALUES (?,?,?,?,?,?)
         ON CONFLICT(source_pkg_id, key) DO UPDATE SET name = excluded.name, lang = excluded.lang, home_url = excluded.home_url, message = excluded.message`,
        [pkgRowId, s.key, s.name, s.lang, s.homeUrl ?? null, s.message ?? null],
      );
    }
  }

  const setSetting = (tx: DbTx, key: string, value: string) =>
    tx.exec('INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);

  /** Files first, then one transaction; a failed transaction removes the new directory again. */
  async function commit(args: { repo: RepoRow; manifest: Manifest; extracted: Extracted; sha: string; existing: SourcePkgRow | null }): Promise<SourcePkgRow> {
    const { repo, manifest, extracted, sha, existing } = args;
    const dir = await writeVersion(repo.signing_key, manifest.id, manifest.version, extracted);
    const sameDir = existing !== null && existing.version === manifest.version;
    const langs = new Set(manifest.sources.map((s) => s.lang));
    const lang = langs.size === 1 ? ([...langs][0] as string) : null;
    const now = clock.now().getTime();
    let id: number;
    try {
      id = await db.transaction(async (tx) => {
        let rowId: number;
        const common = [manifest.sdk, lang, sha, manifest.contentType, manifest.contentWarning, JSON.stringify(manifest.domains), JSON.stringify(manifest.permissions as Permission[])];
        if (existing) {
          rowId = existing.id;
          await tx.exec(
            'UPDATE source_pkg SET repo_id = ?, version = ?, sdk = ?, lang = ?, sha256 = ?, content_type = ?, content_warning = ?, domains_json = ?, perms_json = ?, trusted_at = ?, enabled = ? WHERE id = ?',
            [repo.id, manifest.version, ...common, now, existing.trusted_at === null ? 1 : existing.enabled, rowId],
          );
        } else {
          await tx.exec(
            'INSERT INTO source_pkg(repo_id, pkg_id, version, sdk, lang, sha256, content_type, content_warning, domains_json, perms_json, signing_key, trusted_at, enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)',
            [repo.id, manifest.id, manifest.version, ...common, repo.signing_key, now],
          );
          rowId = ((await tx.query<{ id: number }>('SELECT id FROM source_pkg WHERE signing_key = ? AND pkg_id = ?', [repo.signing_key, manifest.id]))[0] as { id: number }).id;
        }
        await upsertSources(tx, rowId, manifest);
        await setSetting(tx, settingsKey.maxVersion(repo.signing_key, manifest.id), String(manifest.version));
        await setSetting(tx, settingsKey.codeSha(rowId), hex(extracted.code));
        await tx.exec('DELETE FROM app_setting WHERE key = ?', [settingsKey.removed(rowId)]); // installed (again): no longer removed
        return rowId;
      });
    } catch (e) {
      if (!sameDir) await files.removeRecursive(dir).catch(() => undefined);
      throw e;
    }
    // Committed: older version directories are no longer needed (a crash here is cleaned up at the next start).
    for (const name of await files.list(`sources/${repo.signing_key}/${manifest.id}`)) {
      if (name !== String(manifest.version)) await files.removeRecursive(`sources/${repo.signing_key}/${manifest.id}/${name}`).catch(() => undefined);
    }
    return (await pkgById(id)) as SourcePkgRow;
  }

  const existingFor = async (signingKey: string, pkgId: string) =>
    (await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE signing_key = ? AND pkg_id = ?', [signingKey, pkgId]))[0] ?? null;

  /** Row ids of packages that were removed while series records still pointed at them (see `settingsKey.removed`). */
  const removedPackageIds = async (): Promise<Set<number>> =>
    new Set((await db.query<{ key: string }>("SELECT key FROM app_setting WHERE key LIKE 'pkg_removed:%'")).map((r) => Number(r.key.slice('pkg_removed:'.length))));

  const unconfirmed = (confirm: unknown): Promise<never> | null =>
    confirm === true ? null : Promise.reject(new Error('an explicit confirmation (confirm: true) is required'));

  const apk = createApkInstaller({ ports, locked, repoById, pkgById, existingFor, setting, setSetting, settingsKey, randomId });
  const isApkRepo = async (repoId: number) => (await repoById(repoId))?.kind === 'apk';

  return {
    list: async () => (await db.query<SourcePkgRow>('SELECT * FROM source_pkg ORDER BY id')).map(toSourcePkg),

    async listSources(): Promise<SourceInfo[]> {
      const rows = await db.query<{ id: number; source_pkg_id: number; key: string; name: string; lang: string; home_url: string | null; message: string | null; pinned: number; content_type: SourceInfo['contentType']; content_warning: SourceInfo['contentWarning']; enabled: number; backend: 'js' | 'jvm'; key_changed: number }>(
        'SELECT s.id, s.source_pkg_id, s.key, s.name, s.lang, s.home_url, s.message, s.pinned, p.content_type, p.content_warning, p.enabled, p.backend, COALESCE(r.key_changed, 0) AS key_changed FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id LEFT JOIN repo r ON r.id = p.repo_id ORDER BY s.id',
      );
      return rows.map((r) => ({ id: r.id, pkgRowId: r.source_pkg_id, key: r.key, name: r.name, lang: r.lang, homeUrl: r.home_url, message: r.message, pinned: r.pinned === 1, contentType: r.content_type, contentWarning: r.content_warning, enabled: r.enabled === 1, ...(r.backend === 'jvm' ? { backend: 'jvm' as const } : {}), ...(r.key_changed === 1 ? { blocked: 'key-changed' as const } : {}) }));
    },

    async available(repoId: number): Promise<AvailablePackage[]> {
      const repo = await repoById(repoId);
      if (!repo) throw new RepoNotFoundError(repoId);
      if (repo.kind === 'apk') return apk.available(repoId);
      if (repo.key_changed === 1) return [];
      const removedIds = await removedPackageIds();
      const index = parseRepoIndex(await files.read(`repos/${repoId}/catalog.json`));
      const installed = (await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE signing_key = ?', [repo.signing_key])).filter((r) => !removedIds.has(r.id));
      return index.sources.map((s) => {
        const row = installed.find((r) => r.pkg_id === s.id);
        const state: AvailablePackage['state'] = !row ? 'available' : row.version < s.version ? 'update' : 'installed';
        return { pkgId: s.id, name: s.name, version: s.version, contentType: s.contentType, contentWarning: s.contentWarning, domains: s.domains, sources: s.sources, icon: s.icon ?? null, state, installedVersion: row?.version ?? null, pkgRowId: row?.id ?? null };
      });
    },

    async planInstall(repoId: number, pkgId: string): Promise<InstallPlan> {
      if (await isApkRepo(repoId)) return apk.planInstall(repoId, pkgId);
      const { repo, index, publicKey } = await loadRepo(repoId);
      const entry = entryOf(index, pkgId);
      const { manifest, extraHost } = await downloadAndHold('i', repo, index, publicKey, entry);
      return {
        repoId,
        pkgId,
        name: manifest.name,
        version: manifest.version,
        contentType: manifest.contentType,
        contentWarning: manifest.contentWarning,
        domains: manifest.domains,
        permissions: manifest.permissions,
        sha256: entry.sha256,
        sources: manifest.sources,
        signingKey: repo.signing_key,
        extraHost,
      };
    },

    install: (plan: InstallPlan, confirm: true) => {
      const refused = unconfirmed(confirm);
      if (refused) return refused;
      if (plan.backend === 'jvm') return apk.install(plan).then(toSourcePkg);
      return locked(async () => {
        const { repo, extracted, manifest, sha } = await reverify('i', plan.repoId, plan.pkgId, plan.sha256);
        const existing = await existingFor(repo.signing_key, manifest.id);
        if (existing && (await setting(settingsKey.removed(existing.id))) !== undefined) {
          // Removed earlier, the record kept for the series that point at it: a fresh install, never older than any before.
          const max = await setting(settingsKey.maxVersion(repo.signing_key, manifest.id));
          if (max !== undefined && manifest.version < Number(max)) throw new DowngradeError('a newer version of this package was installed before');
        } else if (existing) {
          if (existing.trusted_at === null && existing.version === manifest.version) {
            const stored = await setting(settingsKey.codeSha(existing.id));
            if (stored !== undefined && stored !== hex(extracted.code)) throw new PackageVerifyError('HASH_MISMATCH', 'the code differs from what was installed before');
          } else if (manifest.version <= existing.version) {
            throw new DowngradeError();
          } else {
            throw new AlreadyInstalledError();
          }
        } else {
          const max = await setting(settingsKey.maxVersion(repo.signing_key, manifest.id));
          if (max !== undefined && manifest.version < Number(max)) throw new DowngradeError('a newer version of this package was installed before');
        }
        return toSourcePkg(await commit({ repo, manifest, extracted, sha, existing }));
      });
    },

    async planUpdate(pkgRowId: number): Promise<UpdatePlan> {
      const row = await pkgById(pkgRowId);
      if (!row) throw new PkgNotFoundError(pkgRowId);
      if (row.backend === 'jvm') return apk.planUpdate(row);
      if (row.trusted_at === null) throw new NotTrustedError();
      if (row.repo_id === null) throw new RepoNotFoundError(null);
      const repo = await repoById(row.repo_id);
      if (!repo) throw new RepoNotFoundError(row.repo_id);
      const oldDomains = JSON.parse(row.domains_json) as string[];
      const oldPerms = JSON.parse(row.perms_json) as Permission[];

      if (repo.key_changed === 1) {
        // Informational only: built from the cached (old-key) index, nothing is downloaded.
        const entry = entryOf(parseRepoIndex(await files.read(`repos/${repo.id}/catalog.json`)), row.pkg_id);
        return {
          pkgRowId, repoId: repo.id, pkgId: row.pkg_id, name: entry.name, fromVersion: row.version, toVersion: entry.version,
          addedDomains: entry.domains.filter((d) => !covered(d, oldDomains)), addedPermissions: [],
          contentWarning: entry.contentWarning === row.content_warning ? null : { from: row.content_warning, to: entry.contentWarning },
          keyChanged: true, requiresReapproval: true, sha256: entry.sha256,
        };
      }

      const { index, publicKey } = await loadRepo(repo.id);
      const entry = entryOf(index, row.pkg_id);
      if (entry.version <= row.version) throw new DowngradeError();
      const { manifest } = await downloadAndHold('u', repo, index, publicKey, entry);
      const addedDomains = manifest.domains.filter((d) => !covered(d, oldDomains));
      const addedPermissions = manifest.permissions.filter((p) => !oldPerms.includes(p));
      const contentWarning = manifest.contentWarning === row.content_warning ? null : { from: row.content_warning, to: manifest.contentWarning };
      return {
        pkgRowId, repoId: repo.id, pkgId: row.pkg_id, name: manifest.name, fromVersion: row.version, toVersion: manifest.version,
        addedDomains, addedPermissions, contentWarning, keyChanged: false,
        requiresReapproval: addedDomains.length > 0 || addedPermissions.length > 0 || contentWarning !== null,
        sha256: entry.sha256,
      };
    },

    applyUpdate: (plan: UpdatePlan, confirm: true, opts?: { approveWidening?: boolean }) => {
      const refused = unconfirmed(confirm);
      if (refused) return refused;
      if (plan.keyChanged) return Promise.reject(new RepoKeyChangedError());
      // A plan that claims the wrong backend finds no held package under the other installer and is refused there.
      if (plan.backend === 'jvm') return apk.applyUpdate(plan, opts).then(toSourcePkg);
      return locked(async () => {
        const { repo, extracted, manifest, sha } = await reverify('u', plan.repoId, plan.pkgId, plan.sha256);
        const existing = await pkgById(plan.pkgRowId);
        if (!existing) throw new PkgNotFoundError(plan.pkgRowId);
        if (existing.trusted_at === null) throw new NotTrustedError();
        if (existing.signing_key !== repo.signing_key || existing.pkg_id !== manifest.id) throw new RepoKeyChangedError();
        if (manifest.version <= existing.version) throw new DowngradeError();
        // Recomputed from the verified manifest: the plan the caller holds is not evidence of what it approved.
        const oldDomains = JSON.parse(existing.domains_json) as string[];
        const oldPerms = JSON.parse(existing.perms_json) as Permission[];
        const widening = {
          addedDomains: manifest.domains.filter((d) => !covered(d, oldDomains)),
          addedPermissions: manifest.permissions.filter((p) => !oldPerms.includes(p)),
          contentWarningChanged: manifest.contentWarning !== existing.content_warning,
        };
        if ((widening.addedDomains.length > 0 || widening.addedPermissions.length > 0 || widening.contentWarningChanged) && opts?.approveWidening !== true) {
          throw new ReapprovalRequiredError(widening);
        }
        return toSourcePkg(await commit({ repo, manifest, extracted, sha, existing }));
      });
    },

    setEnabled: (pkgRowId: number, enabled: boolean) =>
      locked(async () => {
        const row = await pkgById(pkgRowId);
        if (!row) throw new PkgNotFoundError(pkgRowId);
        if (enabled && row.trusted_at === null) throw new NotTrustedError();
        await db.exec('UPDATE source_pkg SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, pkgRowId]);
        if (!enabled) options.onDeactivate?.(pkgRowId);
      }),

    setPinned: async (sourceId: number, pinned: boolean) => {
      await db.exec('UPDATE source SET pinned = ? WHERE id = ?', [pinned ? 1 : 0, sourceId]);
    },

    revoke: (pkgRowId: number) =>
      locked(async () => {
        if (!(await pkgById(pkgRowId))) throw new PkgNotFoundError(pkgRowId);
        await db.exec('UPDATE source_pkg SET enabled = 0, trusted_at = NULL WHERE id = ?', [pkgRowId]);
        options.onDeactivate?.(pkgRowId);
      }),

    revokeAll: () =>
      locked(async () => {
        await db.exec('UPDATE source_pkg SET enabled = 0, trusted_at = NULL');
        options.onDeactivate?.();
      }),

    uninstall: (pkgRowId: number, opts?: { keepLibrary?: boolean }) =>
      locked(async () => {
        const row = await pkgById(pkgRowId);
        if (!row) throw new PkgNotFoundError(pkgRowId);
        const used = await libraryRowCount(pkgRowId);
        if (used > 0 && !opts?.keepLibrary) throw new UninstallBlockedError(used);
        // A record that series (in the library or not) still point at cannot be deleted: the package's files go, the record stays
        // switched off and marked as removed, and installing the package again is a fresh install over it.
        const pointedAt = opts?.keepLibrary || (await db.query('SELECT 1 FROM manga m JOIN source s ON s.id = m.source_id WHERE s.source_pkg_id = ? LIMIT 1', [pkgRowId])).length > 0;
        await db.transaction(async (tx) => {
          for (const key of [settingsKey.codeSha(pkgRowId), `last_error:${pkgRowId}`, `error_window:${pkgRowId}`]) await tx.exec('DELETE FROM app_setting WHERE key = ?', [key]);
          if (pointedAt) {
            await tx.exec('UPDATE source_pkg SET enabled = 0, trusted_at = NULL WHERE id = ?', [pkgRowId]);
            await setSetting(tx, settingsKey.removed(pkgRowId), '1');
          } else {
            await tx.exec('DELETE FROM source_pkg WHERE id = ?', [pkgRowId]);
          }
        });
        options.onDeactivate?.(pkgRowId);
        if (row.backend === 'jvm') {
          await ports.jvm?.uninstallApk(row.pkg_id).catch(() => undefined);
          options.onJvmUnload?.(row.pkg_id);
        }
        // The highest-installed-version memory is deliberately kept.
        await files.removeRecursive(`sources/${row.signing_key}/${row.pkg_id}`);
      }),
  };
}

/**
 * Startup recovery: forget half-finished installs. Everything under `staging/` goes, and so does every
 * `sources/<key>/<pkgId>/<version>/` directory that no `source_pkg` row points at (a crash between the file move
 * and the database commit, or before old versions were pruned).
 */
export async function recoverInstalls(ports: Ports): Promise<void> {
  const { db, files } = ports;
  await files.removeRecursive('staging');
  const rows = await db.query<{ signing_key: string; pkg_id: string; version: number }>('SELECT signing_key, pkg_id, version FROM source_pkg');
  const keep = new Set(rows.map((r) => `${r.signing_key}/${r.pkg_id}/${r.version}`));
  for (const key of await files.list('sources')) {
    for (const pkgId of await files.list(`sources/${key}`)) {
      for (const version of await files.list(`sources/${key}/${pkgId}`)) {
        if (!keep.has(`${key}/${pkgId}/${version}`)) await files.removeRecursive(`sources/${key}/${pkgId}/${version}`);
      }
    }
  }
}
