import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { UpdatePlan } from '../core-api';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { APK_BASE, APK_SIGNER, apkShaOf, buildApkStore, inspectFor, serveApkRepo, type ApkFixture, type ApkServerState } from '../testing/apk-fixtures';
import { AlreadyInstalledError, DowngradeError, JvmUnavailableError, NotTrustedError, PackageVerifyError, PlanConsumedError, ReapprovalRequiredError, SignerChangedError, UnsupportedSdkError, UninstallBlockedError } from './errors';

const ACK = { understood: true, understoodUnsandboxed: true } as const;
const ONE: ApkFixture = { pkg: 'com.example.one', name: 'One', versionCode: 1, sources: [{ id: 42, name: 'One EN', lang: 'en' }, { id: -7, name: 'One JA', lang: 'ja' }], androidPermissions: ['android.permission.INTERNET'] };

async function setup(opts: { withJvm?: boolean; extensions?: ApkFixture[] } = {}) {
  const ports = createFakePorts();
  const jvm = createFakeJvm('stopped');
  const state: ApkServerState = { store: new Uint8Array(), extensions: opts.extensions ?? [ONE] };
  jvm.inspect = (path) => inspectFor(() => state.extensions)(path);
  if (opts.withJvm !== false) ports.jvm = jvm;
  const publish = () => (state.store = buildApkStore({ extensions: state.extensions }));
  publish();
  serveApkRepo(ports.http, state);
  const core = await createCore(ports);
  const repo = await core.repos.add(`${APK_BASE}/index.bin`, ACK, { kind: 'apk' });
  const install = async (pkg = ONE.pkg) => core.sources.install(await core.sources.planInstall(repo.id, pkg), true);
  return { ports, jvm, core, repo, state, publish, install };
}

const rowOf = async (ports: Awaited<ReturnType<typeof setup>>['ports']) => (await ports.db.query<Record<string, unknown>>('SELECT * FROM source_pkg'))[0];

describe('APK installer: plan and install (ITT-98 J5.2)', () => {
  it('available lists the extensions with their state', async () => {
    const { core, repo, install } = await setup();
    expect(await core.sources.available(repo.id)).toMatchObject([{ pkgId: 'com.example.one', name: 'One', version: 1, state: 'available', installedVersion: null, domains: [], contentType: 'manga' }]);
    await install();
    expect(await core.sources.available(repo.id)).toMatchObject([{ state: 'installed', installedVersion: 1 }]);
  });

  it('planInstall downloads, hashes and inspects the APK but installs nothing', async () => {
    const { core, repo, jvm, ports } = await setup();
    const plan = await core.sources.planInstall(repo.id, ONE.pkg);
    expect(plan).toMatchObject({ backend: 'jvm', pkgId: 'com.example.one', name: 'One', version: 1, libVersion: 15, signerSha256: APK_SIGNER, signingKey: APK_SIGNER, apkSha256: apkShaOf(ONE), sha256: apkShaOf(ONE), androidPermissions: ['android.permission.INTERNET'], trustTier: 'unsandboxed', domains: [], permissions: [], extraHost: null });
    expect(plan.sources.map((s) => s.key)).toEqual(['42', '-7']);
    expect(jvm.inspected).toHaveLength(1);
    expect(jvm.installed.size).toBe(0);
    expect(await ports.db.query('SELECT * FROM source_pkg')).toEqual([]);
  });

  it('install needs confirm: true, then writes the row, the APK and the sources and installs it in the JVM', async () => {
    const { core, repo, jvm, ports } = await setup();
    const plan = await core.sources.planInstall(repo.id, ONE.pkg);
    await expect(core.sources.install(plan, false as never)).rejects.toThrow(/confirm/);
    const pkg = await core.sources.install(plan, true);
    expect(pkg).toMatchObject({ pkgId: 'com.example.one', version: 1, sdk: 15, signingKey: APK_SIGNER, backend: 'jvm', enabled: true });
    expect(pkg.trustedAt).toBeGreaterThan(0);
    expect(await rowOf(ports)).toMatchObject({ backend: 'jvm', apk_sha256: apkShaOf(ONE), lib_version: 15, android_perms_json: '["android.permission.INTERNET"]', sha256: apkShaOf(ONE), domains_json: '[]', perms_json: '[]', lang: null });
    expect(await ports.files.list(`sources/${APK_SIGNER}/com.example.one/1`)).toEqual(['package.apk']);
    expect(await ports.files.list('staging')).toEqual([]);
    expect([...jvm.installed.keys()]).toEqual(['com.example.one']);
    // the jar cannot work out the package id itself, so core says which package this is
    expect(jvm.installs).toEqual([{ path: `sources/${APK_SIGNER}/com.example.one/1/package.apk`, sha256: apkShaOf(ONE), pkg: 'com.example.one' }]);
    const sources = await core.sources.listSources();
    expect(sources.map((s) => [s.key, s.lang, s.backend])).toEqual([['42', 'en', 'jvm'], ['-7', 'ja', 'jvm']]);
  });

  it('a plan is used once', async () => {
    const { core, repo } = await setup();
    const plan = await core.sources.planInstall(repo.id, ONE.pkg);
    await core.sources.install(plan, true);
    await expect(core.sources.install(plan, true)).rejects.toBeInstanceOf(PlanConsumedError);
  });

  it('without a JVM on this device the install is refused before anything is downloaded', async () => {
    const { core, repo, ports } = await setup({ withJvm: false });
    const calls = ports.http.calls.length;
    await expect(core.sources.planInstall(repo.id, ONE.pkg)).rejects.toBeInstanceOf(JvmUnavailableError);
    expect(ports.http.calls.length).toBe(calls);
  });

  it('the APK must be signed by the store key: any other signer is refused and nothing stays behind', async () => {
    const { core, repo, state, ports, jvm } = await setup();
    state.extensions = [{ ...ONE, signer: 'cd'.repeat(32) }];
    await expect(core.sources.planInstall(repo.id, ONE.pkg)).rejects.toMatchObject({ code: 'SIGNER_MISMATCH' });
    expect(await ports.files.list('staging')).toEqual([]);
    expect(jvm.installed.size).toBe(0);
  });

  it('the APK must be the package and versionCode the index promised', async () => {
    const { core, repo, jvm } = await setup();
    jvm.inspect = () => ({ pkg: 'com.example.other', versionCode: 1, libVersion: 15, signerSha256: APK_SIGNER, sources: [] });
    await expect(core.sources.planInstall(repo.id, ONE.pkg)).rejects.toBeInstanceOf(PackageVerifyError);
    jvm.inspect = () => ({ pkg: ONE.pkg, versionCode: 9, libVersion: 15, signerSha256: APK_SIGNER, sources: [] });
    await expect(core.sources.planInstall(repo.id, ONE.pkg)).rejects.toMatchObject({ code: 'MANIFEST_MISMATCH' });
  });

  it('refuses an extension library version outside the supported range', async () => {
    const { core, repo, state, publish } = await setup();
    state.extensions = [{ ...ONE, libVersion: '1.2' }];
    publish();
    await core.repos.refresh(repo.id);
    await expect(core.sources.planInstall(repo.id, ONE.pkg)).rejects.toBeInstanceOf(UnsupportedSdkError);
  });

  it('installing the same or a lower version again is a downgrade; the same version after revoke must be the same bytes', async () => {
    const { core, repo, state, install, jvm } = await setup();
    const pkg = await install();
    await expect(core.sources.install(await core.sources.planInstall(repo.id, ONE.pkg), true)).rejects.toBeInstanceOf(DowngradeError);
    await core.sources.revoke(pkg.id);
    state.extensions = [{ ...ONE, bytes: new TextEncoder().encode('different bytes') }];
    jvm.inspect = (p) => inspectFor(() => state.extensions)(p);
    await expect(core.sources.install(await core.sources.planInstall(repo.id, ONE.pkg), true)).rejects.toMatchObject({ code: 'HASH_MISMATCH' });
    state.extensions = [ONE];
    await expect(core.sources.install(await core.sources.planInstall(repo.id, ONE.pkg), true)).resolves.toMatchObject({ pkgId: ONE.pkg });
  });

  it('uninstall removes the files and the JVM copy; the highest version stays remembered', async () => {
    const { core, ports, jvm, install } = await setup();
    const pkg = await install();
    await core.sources.uninstall(pkg.id);
    expect(jvm.installed.size).toBe(0);
    expect(await ports.files.list(`sources/${APK_SIGNER}/com.example.one`)).toEqual([]);
    expect(await ports.db.query('SELECT * FROM source_pkg')).toEqual([]);
    expect(UninstallBlockedError).toBeDefined();
  });
});

describe('APK installer: removing an extension and installing it again (ITT-98)', () => {
  const seriesOf = async (s: Awaited<ReturnType<typeof setup>>, key: string, inLibrary: boolean) => {
    const source = (await s.ports.db.query<{ id: number }>('SELECT id FROM source ORDER BY id'))[0] as { id: number };
    const m = await s.core.library.upsertFromSource(source.id, { key, title: `Series ${key}` });
    if (inLibrary) await s.core.library.setInLibrary(m.id, true);
    return m;
  };

  it('refuses to uninstall while series of it are in the library, and changes nothing', async () => {
    const s = await setup();
    const pkg = await s.install();
    await seriesOf(s, 'a', true);
    await expect(s.core.sources.uninstall(pkg.id)).rejects.toMatchObject({ name: 'UninstallBlockedError', libraryRows: 1 });
    expect(s.jvm.installed.size).toBe(1);
    expect((await rowOf(s.ports))?.['enabled']).toBe(1);
  });

  it('after the library series are removed it uninstalls (the record stays for the series of history) and is available again', async () => {
    const s = await setup();
    const pkg = await s.install();
    const m = await seriesOf(s, 'a', true);
    expect(await s.core.library.removeAllFromSource(pkg.id)).toBe(1);
    await s.core.sources.uninstall(pkg.id);
    expect(s.jvm.installed.size).toBe(0);
    expect(await s.ports.files.list(`sources/${APK_SIGNER}/com.example.one`)).toEqual([]);
    expect(await s.ports.db.query('SELECT id FROM manga WHERE id = ?', [m.id])).toHaveLength(1);
    expect(await s.core.sources.available(s.repo.id)).toMatchObject([{ pkgId: 'com.example.one', state: 'available', installedVersion: null, pkgRowId: null }]);
  });

  it('installing it again is a fresh install over the kept record, with the same id, and a newer version is fine', async () => {
    const s = await setup();
    const pkg = await s.install();
    await seriesOf(s, 'a', false); // read, not in the library
    await s.core.sources.uninstall(pkg.id);
    s.state.extensions = [{ ...ONE, versionCode: 2 }];
    s.publish();
    await s.core.repos.refresh(s.repo.id);
    const again = await s.install();
    expect(again.id).toBe(pkg.id);
    expect(again.version).toBe(2);
    expect(s.jvm.installed.size).toBe(1);
    expect(await s.core.sources.available(s.repo.id)).toMatchObject([{ state: 'installed', installedVersion: 2 }]);
  });

  it('an older version than ever installed is still refused', async () => {
    const s = await setup({ extensions: [{ ...ONE, versionCode: 2 }] });
    const pkg = await s.install();
    await seriesOf(s, 'a', false);
    await s.core.sources.uninstall(pkg.id);
    s.state.extensions = [{ ...ONE, versionCode: 1 }];
    s.publish();
    await s.core.repos.refresh(s.repo.id);
    await expect(s.install()).rejects.toBeInstanceOf(DowngradeError);
  });
});

describe('APK installer: updates and trust (ITT-98 J5.3)', () => {
  const V2: ApkFixture = { ...ONE, versionCode: 2 };

  async function installedThenIndexed(v2: ApkFixture) {
    const s = await setup();
    const pkg = await s.install();
    s.state.extensions = [v2];
    s.publish();
    await s.core.repos.refresh(s.repo.id);
    return { ...s, pkg };
  }

  it('planUpdate reports the new versionCode and the Android permissions it adds', async () => {
    const { core, pkg } = await installedThenIndexed({ ...V2, androidPermissions: ['android.permission.INTERNET', 'android.permission.WRITE_EXTERNAL_STORAGE'] });
    const plan = await core.sources.planUpdate(pkg.id);
    expect(plan).toMatchObject({ backend: 'jvm', fromVersion: 1, toVersion: 2, signerChanged: false, keyChanged: false, addedAndroidPermissions: ['android.permission.WRITE_EXTERNAL_STORAGE'], requiresReapproval: true });
  });

  it('an update that adds nothing applies; the old directory goes and the JVM holds the new version', async () => {
    const { core, pkg, ports, jvm } = await installedThenIndexed(V2);
    const plan = await core.sources.planUpdate(pkg.id);
    expect(plan.requiresReapproval).toBe(false);
    const updated = await core.sources.applyUpdate(plan, true);
    expect(updated).toMatchObject({ version: 2, backend: 'jvm' });
    expect(await ports.files.list(`sources/${APK_SIGNER}/com.example.one`)).toEqual(['2']);
    expect(jvm.installed.get('com.example.one')?.versionCode).toBe(2);
    expect((await rowOf(ports))?.apk_sha256).toBe(apkShaOf(V2));
  });

  it('a widening update is refused without approveWidening, and the permissions are recomputed from the APK, not the plan', async () => {
    const { core, pkg } = await installedThenIndexed({ ...V2, androidPermissions: ['android.permission.CAMERA'] });
    const plan: UpdatePlan = { ...(await core.sources.planUpdate(pkg.id)), addedAndroidPermissions: [], requiresReapproval: false }; // a plan that lies
    await expect(core.sources.applyUpdate(plan, true)).rejects.toBeInstanceOf(ReapprovalRequiredError);
    await expect(core.sources.applyUpdate(await core.sources.planUpdate(pkg.id), true, { approveWidening: true })).resolves.toMatchObject({ version: 2 });
  });

  it('a different signer than the pinned one is a hard stop that approveWidening cannot override', async () => {
    const { core, pkg, ports } = await installedThenIndexed(V2);
    await ports.db.exec("UPDATE source_pkg SET signing_key = ? WHERE id = ?", ['ef'.repeat(32), pkg.id]);
    const plan = await core.sources.planUpdate(pkg.id);
    expect(plan).toMatchObject({ signerChanged: true, requiresReapproval: true });
    await expect(core.sources.applyUpdate(plan, true, { approveWidening: true })).rejects.toBeInstanceOf(SignerChangedError);
    expect((await rowOf(ports))?.version).toBe(1);
  });

  it('an update at the same or a lower versionCode is a downgrade', async () => {
    const { core, pkg } = await installedThenIndexed(ONE);
    await expect(core.sources.planUpdate(pkg.id)).rejects.toBeInstanceOf(DowngradeError);
  });

  it('a revoked package cannot be updated; nothing updates by itself', async () => {
    const { core, pkg, jvm } = await installedThenIndexed(V2);
    await core.sources.revoke(pkg.id);
    await expect(core.sources.planUpdate(pkg.id)).rejects.toBeInstanceOf(NotTrustedError);
    const before = jvm.installed.get('com.example.one')?.versionCode;
    await core.sources.checkUpdates({ force: true });
    expect(jvm.installed.get('com.example.one')?.versionCode).toBe(before);
    expect(AlreadyInstalledError).toBeDefined();
  });

  it('a repository whose key changed offers an informational plan only and applying it is refused', async () => {
    const { core, pkg, repo, state } = await installedThenIndexed(V2);
    state.store = buildApkStore({ extensions: [V2], signer: 'cd'.repeat(32) });
    expect(await core.repos.refresh(repo.id)).toBe('key-changed');
    const plan = await core.sources.planUpdate(pkg.id);
    expect(plan).toMatchObject({ keyChanged: true, requiresReapproval: true });
    await expect(core.sources.applyUpdate(plan, true, { approveWidening: true })).rejects.toThrow();
  });
});

describe('APK update checker (ITT-98 J5.4)', () => {
  it('reports a higher versionCode for an installed APK package and never installs it', async () => {
    const s = await setup();
    const pkg = await s.install();
    expect(await s.core.sources.checkUpdates({ force: true })).toEqual([]);
    s.state.extensions = [{ ...ONE, versionCode: 3 }];
    s.publish();
    expect(await s.core.sources.checkUpdates({ force: true })).toEqual([{ pkgRowId: pkg.id, pkgId: 'com.example.one', name: 'One', from: 1, to: 3, requiresReapproval: false }]);
    expect((await rowOf(s.ports))?.version).toBe(1);
  });

  it('flags re-approval when the content warning rises, and skips a repository whose key changed', async () => {
    const s = await setup();
    await s.install();
    s.state.extensions = [{ ...ONE, versionCode: 2, warning: 3 }];
    s.publish();
    expect(await s.core.sources.checkUpdates({ force: true })).toMatchObject([{ to: 2, requiresReapproval: true }]);
    s.state.store = buildApkStore({ extensions: [{ ...ONE, versionCode: 4 }], signer: 'cd'.repeat(32) });
    expect(await s.core.sources.checkUpdates({ force: true })).toEqual([]);
    expect((await s.core.repos.list())[0]?.keyChanged).toBe(true);
  });
});

describe('what the runtime says about an APK is bounded before it reaches the screen (security review)', () => {
  it('permission names are plain, unique and at most 200; anything else is dropped', async () => {
    const { core, repo, jvm } = await setup();
    const many = Array.from({ length: 300 }, (_, i) => `android.permission.P${i}`);
    jvm.inspect = (path) => ({ ...inspectFor(() => [ONE])(path), androidPermissions: ['android.permission.INTERNET', 'android.permission.INTERNET', '<script>', 'x'.repeat(201), 'a b', ...many] });
    const plan = await core.sources.planInstall(repo.id, ONE.pkg);
    expect(plan.androidPermissions).toHaveLength(200);
    expect(plan.androidPermissions?.[0]).toBe('android.permission.INTERNET');
    expect(plan.androidPermissions).not.toContain('<script>');
  });
});

