import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ApkRepoEntry } from '@ostrel/shared';
import type { AvailablePackage, InstallPlan, UpdatePlan } from '../core-api';
import type { RepoRow, SourcePkgRow } from '../db/schema';
import { MAX_REPO_BODY_BYTES, fetchRepoResource } from '../net/repo-fetch';
import { parseStrictUrl } from '../net/url';
import type { DbTx, JvmInstalled, JvmPort, Ports } from '../ports';
import { loadApkCache } from './apk-repo-manager';
import { AlreadyInstalledError, DowngradeError, JvmUnavailableError, NotTrustedError, PackageNotFoundError, PackageVerifyError, PlanConsumedError, ReapprovalRequiredError, RepoKeyChangedError, RepoNotFoundError, SignerChangedError, UnsupportedSdkError } from './errors';

// Installing Android extensions (decision D8, ITT-98 J5.2 and J5.3). Trust chain: TLS to the repository, then the APK's
// signer certificate (read from the APK by the JVM adapter) must equal the key pinned for the store, then the SHA-256 of
// the bytes, computed here and remembered, so the same version can never come back with different bytes. The store index
// carries no hash of its own. Nothing installs without an explicit confirmation; nothing updates by itself.

/** Extension library versions the runtime supports: 1.4 to 1.6, as 14 to 16. */
export const APK_LIB_MIN = 14;
export const APK_LIB_MAX = 16;
/** APKs are held in memory while they are hashed; larger than a catalog package. */
export const MAX_APK_BYTES = 32 * 1024 * 1024;
const PLAN_TTL_MS = 10 * 60 * 1000;

export type ApkInstallerContext = {
  ports: Ports;
  locked<T>(fn: () => Promise<T>): Promise<T>;
  repoById(id: number): Promise<RepoRow | undefined>;
  pkgById(id: number): Promise<SourcePkgRow | undefined>;
  existingFor(signingKey: string, pkgId: string): Promise<SourcePkgRow | null>;
  setting(key: string): Promise<string | undefined>;
  setSetting(tx: DbTx, key: string, value: string): Promise<void>;
  settingsKey: { maxVersion(signingKey: string, pkgId: string): string; codeSha(pkgRowId: number): string; removed(pkgRowId: number): string };
  randomId(): string;
};

type Held = { path: string; sha: string; repoId: number; signer: string; entry: ApkRepoEntry; info: JvmInstalled; expiresAt: number };

const hex = (b: Uint8Array) => bytesToHex(sha256(b));

/** What the runtime says the APK declares is untrusted text for the screen: plain permission names, bounded in number and length. */
const ANDROID_PERMISSION = /^[A-Za-z0-9._]{1,200}$/;
export const cleanPermissions = (list: readonly unknown[] | undefined): string[] => [...new Set((list ?? []).filter((p): p is string => typeof p === 'string' && ANDROID_PERMISSION.test(p)))].slice(0, 200);
const versionDir = (signer: string, pkg: string, code: number) => `sources/${signer}/${pkg}/${code}`;

export function createApkInstaller(ctx: ApkInstallerContext) {
  const { ports, locked, repoById, pkgById, existingFor, setting, setSetting, settingsKey } = ctx;
  const { db, files, clock } = ports;
  const held = new Map<string, Held>();

  const jvmOrThrow = (): JvmPort => {
    if (!ports.jvm) throw new JvmUnavailableError();
    return ports.jvm;
  };

  async function load(repoId: number) {
    const repo = await repoById(repoId);
    if (!repo) throw new RepoNotFoundError(repoId);
    if (repo.key_changed === 1) throw new RepoKeyChangedError();
    const cache = await loadApkCache(ports, repo);
    if (cache.store.signingKey !== repo.signing_key) throw new RepoKeyChangedError();
    return { repo, ...cache };
  }

  const entryOf = (extensions: ApkRepoEntry[], pkg: string): ApkRepoEntry => {
    const e = extensions.find((x) => x.pkg === pkg);
    if (!e) throw new PackageNotFoundError(pkg);
    if (e.libVersion < APK_LIB_MIN || e.libVersion > APK_LIB_MAX) throw new UnsupportedSdkError(e.libVersion);
    return e;
  };

  function purge(now: number): void {
    for (const [k, h] of held) {
      if (h.expiresAt > now) continue;
      held.delete(k);
      void files.removeRecursive(h.path.slice(0, h.path.lastIndexOf('/'))).catch(() => undefined);
    }
  }

  /** Downloads the APK into staging, hashes it, has the JVM adapter read it, and holds it for the confirmation. */
  async function stage(kind: 'i' | 'u', repo: RepoRow, entry: ApkRepoEntry) {
    const jvm = jvmOrThrow();
    const url = parseStrictUrl(entry.apkUrl);
    const repoHost = parseStrictUrl(repo.url).host;
    const res = await fetchRepoResource(ports, url, { accept: 'application/vnd.android.package-archive, application/octet-stream', maxBytes: Math.min(MAX_APK_BYTES, 4 * MAX_REPO_BODY_BYTES) });
    const sha = hex(res.body);
    const dir = `staging/${ctx.randomId()}`;
    const path = `${dir}/${entry.pkg}-${entry.versionCode}.apk`;
    try {
      await files.write(path, res.body);
      const info = await jvm.inspectApk({ path });
      if (info.pkg !== entry.pkg || info.versionCode !== entry.versionCode) throw new PackageVerifyError('MANIFEST_MISMATCH', 'the APK does not match the repository index');
      // The store key is the pinned identity: the certificate in the APK itself must be the same one.
      if (info.signerSha256 !== repo.signing_key) throw new PackageVerifyError('SIGNER_MISMATCH', 'the APK is not signed by the key this repository was added with');
      const now = clock.now().getTime();
      purge(now);
      held.set(`${kind}:${repo.id}:${entry.pkg}:${sha}`, { path, sha, repoId: repo.id, signer: repo.signing_key, entry, info, expiresAt: now + PLAN_TTL_MS });
      return { info, sha, extraHost: res.finalUrl.host === repoHost ? null : res.finalUrl.host };
    } catch (e) {
      await files.removeRecursive(dir).catch(() => undefined);
      throw e;
    }
  }

  /** Takes the held APK back and checks it again: bytes, signer and identity. The plan object is never evidence. */
  async function reverify(kind: 'i' | 'u', repoId: number, pkg: string, sha: string) {
    const key = `${kind}:${repoId}:${pkg}:${sha}`;
    const h = held.get(key);
    held.delete(key);
    if (!h || h.expiresAt <= clock.now().getTime()) {
      if (h) await files.removeRecursive(h.path.slice(0, h.path.lastIndexOf('/'))).catch(() => undefined);
      throw new PlanConsumedError();
    }
    const dir = h.path.slice(0, h.path.lastIndexOf('/'));
    try {
      const repo = await repoById(repoId);
      if (!repo) throw new RepoNotFoundError(repoId);
      if (repo.key_changed === 1 || repo.signing_key !== h.signer) throw new RepoKeyChangedError();
      if (hex(await files.read(h.path)) !== h.sha) throw new PackageVerifyError('HASH_MISMATCH', 'the staged APK changed');
      const info = await jvmOrThrow().inspectApk({ path: h.path });
      if (info.pkg !== pkg || info.versionCode !== h.entry.versionCode) throw new PackageVerifyError('MANIFEST_MISMATCH', 'the APK does not match the repository index');
      if (info.signerSha256 !== repo.signing_key) throw new PackageVerifyError('SIGNER_MISMATCH', 'the APK is not signed by the key this repository was added with');
      return { repo, held: h, info, dir };
    } catch (e) {
      await files.removeRecursive(dir).catch(() => undefined);
      throw e;
    }
  }

  /** Moves the APK into place, installs it in the JVM, then one transaction; any failure undoes the earlier steps. */
  async function commit(args: { repo: RepoRow; held: Held; info: JvmInstalled; stagingDir: string; existing: SourcePkgRow | null }): Promise<SourcePkgRow> {
    const { repo, held: h, info, stagingDir, existing } = args;
    const { entry } = h;
    const jvm = jvmOrThrow();
    const dir = versionDir(repo.signing_key, entry.pkg, entry.versionCode);
    const finalPath = `${dir}/package.apk`;
    const dirExisted = (await files.stat(dir)) !== null;
    try {
      await files.replace(h.path, finalPath);
    } catch (e) {
      await files.removeRecursive(stagingDir).catch(() => undefined);
      throw e;
    }
    await files.removeRecursive(stagingDir).catch(() => undefined);
    const undoFiles = async () => {
      if (!dirExisted) await files.removeRecursive(dir).catch(() => undefined);
    };
    try {
      await jvm.installApk({ path: finalPath, sha256: h.sha, pkg: entry.pkg });
    } catch (e) {
      await undoFiles();
      throw e;
    }
    const now = clock.now().getTime();
    const lang = entry.lang && entry.lang !== 'all' ? entry.lang : null;
    const perms = JSON.stringify(cleanPermissions(info.androidPermissions));
    let id: number;
    try {
      id = await db.transaction(async (tx) => {
        let rowId: number;
        if (existing) {
          rowId = existing.id;
          await tx.exec(
            "UPDATE source_pkg SET repo_id = ?, version = ?, sdk = ?, lang = ?, sha256 = ?, content_type = 'manga', content_warning = ?, domains_json = '[]', perms_json = '[]', trusted_at = ?, enabled = ?, backend = 'jvm', apk_sha256 = ?, lib_version = ?, android_perms_json = ? WHERE id = ?",
            [repo.id, entry.versionCode, entry.libVersion, lang, h.sha, entry.contentWarning, now, existing.trusted_at === null ? 1 : existing.enabled, h.sha, entry.libVersion, perms, rowId],
          );
        } else {
          await tx.exec(
            "INSERT INTO source_pkg(repo_id, pkg_id, version, sdk, lang, sha256, content_type, content_warning, domains_json, perms_json, signing_key, trusted_at, enabled, backend, apk_sha256, lib_version, android_perms_json) VALUES (?,?,?,?,?,?,'manga',?,'[]','[]',?,?,1,'jvm',?,?,?)",
            [repo.id, entry.pkg, entry.versionCode, entry.libVersion, lang, h.sha, entry.contentWarning, repo.signing_key, now, h.sha, entry.libVersion, perms],
          );
          rowId = ((await tx.query<{ id: number }>('SELECT id FROM source_pkg WHERE signing_key = ? AND pkg_id = ?', [repo.signing_key, entry.pkg]))[0] as { id: number }).id;
        }
        for (const s of entry.sources) {
          await tx.exec(
            `INSERT INTO source(source_pkg_id, key, name, lang, home_url, message) VALUES (?,?,?,?,?,NULL)
             ON CONFLICT(source_pkg_id, key) DO UPDATE SET name = excluded.name, lang = excluded.lang, home_url = excluded.home_url`,
            [rowId, s.key, s.name, s.lang, s.homeUrl ?? null],
          );
        }
        await setSetting(tx, settingsKey.maxVersion(repo.signing_key, entry.pkg), String(entry.versionCode));
        await tx.exec('DELETE FROM app_setting WHERE key = ?', [settingsKey.removed(rowId)]); // installed (again): no longer removed
        await setSetting(tx, settingsKey.codeSha(rowId), h.sha);
        return rowId;
      });
    } catch (e) {
      // Put the JVM back as it was: the previous version again, or nothing.
      if (!existing) await jvm.uninstallApk(entry.pkg).catch(() => undefined);
      await undoFiles();
      throw e;
    }
    for (const name of await files.list(`sources/${repo.signing_key}/${entry.pkg}`)) {
      if (name !== String(entry.versionCode)) await files.removeRecursive(`sources/${repo.signing_key}/${entry.pkg}/${name}`).catch(() => undefined);
    }
    return (await pkgById(id)) as SourcePkgRow;
  }

  const parseList = (json: string | null): string[] => {
    try {
      const v: unknown = JSON.parse(json ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  return {
    async available(repoId: number): Promise<AvailablePackage[]> {
      const repo = await repoById(repoId);
      if (!repo) throw new RepoNotFoundError(repoId);
      if (repo.key_changed === 1) return [];
      const { extensions } = await loadApkCache(ports, repo);
      // A package that was removed (its record kept for the series that point at it) is available to install again, as a fresh install.
      const removed = new Set((await db.query<{ key: string }>("SELECT key FROM app_setting WHERE key LIKE 'pkg_removed:%'")).map((r) => Number(r.key.slice('pkg_removed:'.length))));
      const installed = (await db.query<SourcePkgRow>('SELECT * FROM source_pkg WHERE signing_key = ?', [repo.signing_key])).filter((r) => !removed.has(r.id));
      return extensions.map((e) => {
        const row = installed.find((r) => r.pkg_id === e.pkg);
        const state: AvailablePackage['state'] = !row ? 'available' : row.version < e.versionCode ? 'update' : 'installed';
        return { pkgId: e.pkg, name: e.name, version: e.versionCode, contentType: 'manga', contentWarning: e.contentWarning, domains: [], sources: e.sources, icon: e.iconUrl ?? null, state, installedVersion: row?.version ?? null, pkgRowId: row?.id ?? null };
      });
    },

    async planInstall(repoId: number, pkgId: string): Promise<InstallPlan> {
      jvmOrThrow();
      const { repo, extensions } = await load(repoId);
      const entry = entryOf(extensions, pkgId);
      const { info, sha, extraHost } = await stage('i', repo, entry);
      return {
        repoId, pkgId, name: entry.name, version: entry.versionCode, contentType: 'manga', contentWarning: entry.contentWarning, domains: [], permissions: [], sha256: sha,
        sources: entry.sources, signingKey: repo.signing_key, extraHost,
        backend: 'jvm', signerSha256: info.signerSha256, apkSha256: sha, libVersion: entry.libVersion, androidPermissions: cleanPermissions(info.androidPermissions), trustTier: 'unsandboxed',
      };
    },

    install: (plan: InstallPlan) =>
      locked(async () => {
        const { repo, held: h, info, dir } = await reverify('i', plan.repoId, plan.pkgId, plan.sha256);
        try {
          const existing = await existingFor(repo.signing_key, h.entry.pkg);
          if (existing && (await setting(settingsKey.removed(existing.id))) !== undefined) {
            // Removed earlier, the record kept for the series that point at it: a fresh install, never older than any before.
            const max = await setting(settingsKey.maxVersion(repo.signing_key, h.entry.pkg));
            if (max !== undefined && h.entry.versionCode < Number(max)) throw new DowngradeError('a newer version of this package was installed before');
          } else if (existing) {
            if (existing.trusted_at === null && existing.version === h.entry.versionCode) {
              const stored = await setting(settingsKey.codeSha(existing.id));
              if (stored !== undefined && stored !== h.sha) throw new PackageVerifyError('HASH_MISMATCH', 'the APK differs from what was installed before');
            } else if (h.entry.versionCode <= existing.version) throw new DowngradeError();
            else throw new AlreadyInstalledError();
          } else {
            const max = await setting(settingsKey.maxVersion(repo.signing_key, h.entry.pkg));
            if (max !== undefined && h.entry.versionCode < Number(max)) throw new DowngradeError('a newer version of this package was installed before');
          }
          return await commit({ repo, held: h, info, stagingDir: dir, existing });
        } catch (e) {
          await files.removeRecursive(dir).catch(() => undefined);
          throw e;
        }
      }),

    async planUpdate(row: SourcePkgRow): Promise<UpdatePlan> {
      if (row.trusted_at === null) throw new NotTrustedError();
      if (row.repo_id === null) throw new RepoNotFoundError(null);
      const repo = await repoById(row.repo_id);
      if (!repo) throw new RepoNotFoundError(row.repo_id);
      const oldPerms = parseList(row.android_perms_json ?? null);
      if (repo.key_changed === 1) {
        // Informational only: from the cached (old-key) index, nothing is downloaded.
        const entry = entryOf((await loadApkCache(ports, repo)).extensions, row.pkg_id);
        return {
          pkgRowId: row.id, repoId: repo.id, pkgId: row.pkg_id, name: entry.name, fromVersion: row.version, toVersion: entry.versionCode, addedDomains: [], addedPermissions: [],
          contentWarning: entry.contentWarning === row.content_warning ? null : { from: row.content_warning, to: entry.contentWarning }, keyChanged: true, requiresReapproval: true, sha256: '', backend: 'jvm',
        };
      }
      const { extensions } = await load(repo.id);
      const entry = entryOf(extensions, row.pkg_id);
      if (entry.versionCode <= row.version) throw new DowngradeError();
      const { info, sha } = await stage('u', repo, entry);
      const addedAndroidPermissions = cleanPermissions(info.androidPermissions).filter((p) => !oldPerms.includes(p));
      const contentWarning = entry.contentWarning === row.content_warning ? null : { from: row.content_warning, to: entry.contentWarning };
      const signerChanged = info.signerSha256 !== row.signing_key;
      return {
        pkgRowId: row.id, repoId: repo.id, pkgId: row.pkg_id, name: entry.name, fromVersion: row.version, toVersion: entry.versionCode, addedDomains: [], addedPermissions: [], contentWarning,
        keyChanged: false, requiresReapproval: signerChanged || addedAndroidPermissions.length > 0 || contentWarning !== null, sha256: sha,
        backend: 'jvm', signerSha256: info.signerSha256, signerChanged, apkSha256: sha, addedAndroidPermissions,
      };
    },

    applyUpdate: (plan: UpdatePlan, opts?: { approveWidening?: boolean }) =>
      locked(async () => {
        if (plan.keyChanged) throw new RepoKeyChangedError();
        const { repo, held: h, info, dir } = await reverify('u', plan.repoId, plan.pkgId, plan.sha256);
        try {
          const existing = await pkgById(plan.pkgRowId);
          if (!existing) throw new PackageNotFoundError(plan.pkgId);
          if (existing.trusted_at === null) throw new NotTrustedError();
          if (existing.pkg_id !== h.entry.pkg) throw new RepoKeyChangedError();
          // A different certificate than the one pinned is never an approvable widening.
          if (existing.signing_key !== info.signerSha256 || existing.signing_key !== repo.signing_key) throw new SignerChangedError();
          if (h.entry.versionCode <= existing.version) throw new DowngradeError();
          const widening = {
            addedDomains: [] as string[],
            addedPermissions: [] as string[],
            addedAndroidPermissions: cleanPermissions(info.androidPermissions).filter((p) => !parseList(existing.android_perms_json ?? null).includes(p)),
            contentWarningChanged: h.entry.contentWarning !== existing.content_warning,
          };
          if ((widening.addedAndroidPermissions.length > 0 || widening.contentWarningChanged) && opts?.approveWidening !== true) throw new ReapprovalRequiredError(widening);
          return await commit({ repo, held: h, info, stagingDir: dir, existing });
        } catch (e) {
          await files.removeRecursive(dir).catch(() => undefined);
          throw e;
        }
      }),
  };
}
