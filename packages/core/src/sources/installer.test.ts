import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_SDK } from '@ostrel/shared';
import { createCore } from '../core';
import type { Core } from '../core-api';
import { BodyTooLargeError, type Ports } from '../ports';
import { failOn } from '../testing/fault';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { buildPackage, buildRepo, buildZip, makeKeyPair, signPackage, type BuiltRepo, type KeyPair } from '../testing/fixtures';
import { AlreadyInstalledError, BadUrlError, DowngradeError, NotTrustedError, PackageHostError, PackageVerifyError, PlanConsumedError, ReapprovalRequiredError, RepoKeyChangedError, UnsupportedSdkError, UninstallBlockedError } from './errors';

const BASE = 'https://repo.example.invalid/main/';
const URL_ = `${BASE}catalog.json`;
const KEY_A = makeKeyPair(new Uint8Array(32).fill(1));
const KEY_B = makeKeyPair(new Uint8Array(32).fill(2));
const MB = 1024 * 1024;

type PkgOpts = { version?: number; domains?: string[]; permissions?: string[]; contentWarning?: string; sdk?: number; sources?: { key: string; name: string; lang: string }[]; code?: string };
const manifest = (id: string, o: PkgOpts = {}) => ({
  id,
  name: id,
  version: o.version ?? 1,
  sdk: o.sdk ?? SUPPORTED_SDK,
  contentWarning: o.contentWarning ?? 'safe',
  domains: o.domains ?? ['fixture.example.invalid'],
  permissions: o.permissions ?? ['net'],
  sources: o.sources ?? [{ key: 'main', name: id, lang: 'en' }],
});
const pkg = (id: string, o: PkgOpts = {}) => buildPackage({ manifest: manifest(id, o), code: o.code ?? `var __ostrel={default:{}};//${id}${o.version ?? 1}` });
const ID = 'com.example.alpha';

type Mutate = Parameters<typeof buildRepo>[0]['mutateEntry'];

async function setup(initial: { packages?: ReturnType<typeof pkg>[]; keys?: KeyPair; mutate?: Mutate; hosts?: string[] } = {}) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const state: { repo: BuiltRepo } = { repo: buildRepo({ name: 'R', keys: initial.keys ?? KEY_A, packages: initial.packages ?? [pkg(ID)], ...(initial.mutate ? { mutateEntry: initial.mutate } : {}), ...(initial.hosts ? { hosts: initial.hosts } : {}) }) };
  ports.http.route(
    (r) => r.url.host === 'repo.example.invalid',
    (r) => {
      const rel = r.url.pathAndQuery.startsWith('/main/') ? r.url.pathAndQuery.slice('/main/'.length) : null;
      const file = rel === null ? undefined : state.repo.files[rel];
      return file ? { status: 200, headers: {}, body: file } : { status: 404, headers: {}, body: new Uint8Array() };
    },
  );
  const repo = await core.repos.add(URL_, { understood: true });
  const serve = async (packages: ReturnType<typeof pkg>[], o: { keys?: KeyPair; mutate?: Mutate; hosts?: string[] } = {}) => {
    state.repo = buildRepo({ name: 'R', keys: o.keys ?? KEY_A, packages, ...(o.mutate ? { mutateEntry: o.mutate } : {}), ...(o.hosts ? { hosts: o.hosts } : {}) });
    return core.repos.refresh(repo.id);
  };
  return { ports, core, repo, state, serve };
}

const pkgRows = (ports: Ports) => ports.db.query<{ id: number; version: number; trusted_at: number | null; enabled: number; repo_id: number | null; sha256: string }>('SELECT * FROM source_pkg ORDER BY id');
const sourceRows = (ports: Ports) => ports.db.query<{ id: number; key: string; source_pkg_id: number; pinned: number }>('SELECT * FROM source ORDER BY id');
const planAndInstall = async (core: Core, repoId: number, pkgId = ID) => core.sources.install(await core.sources.planInstall(repoId, pkgId), true);

async function snapshot(ports: FakePorts) {
  const rows = await Promise.all(['repo', 'source_pkg', 'source', 'app_setting'].map((t) => ports.db.query(`SELECT * FROM ${t} ORDER BY 1`)));
  return JSON.stringify({ rows, sources: await ports.files.list('sources'), staging: await ports.files.list('staging') });
}

/** Re-sign an entry after changing a signed field, so only the manifest comparison can catch the difference. */
const resign = (e: Record<string, unknown>) => ({ ...e, signature: signPackage(KEY_A.privateKey, e['id'] as string, e['version'] as number, e['sha256'] as string) });

describe('planInstall verification', () => {
  it('returns a plan from verified bytes and writes nothing to the database or the file store', async () => {
    const { ports, core, repo } = await setup();
    const before = await snapshot(ports);
    const plan = await core.sources.planInstall(repo.id, ID);
    expect(plan).toMatchObject({ repoId: repo.id, pkgId: ID, version: 1, contentWarning: 'safe', domains: ['fixture.example.invalid'], permissions: ['net'], signingKey: KEY_A.signingKey, extraHost: null });
    expect(plan.sources).toEqual([{ key: 'main', name: ID, lang: 'en' }]);
    expect(await snapshot(ports)).toBe(before);
  });

  it('sha256 mismatch rejects', async () => {
    const { core, repo } = await setup({ mutate: (e) => ({ ...e, sha256: '0'.repeat(64) }) });
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toMatchObject({ name: 'PackageVerifyError', code: 'HASH_MISMATCH' });
  });

  it('an HTML page served as the package is a typed error and nothing is stored', async () => {
    const { ports, core, repo, state } = await setup();
    for (const k of Object.keys(state.repo.files)) if (k.endsWith('.zip')) state.repo.files[k] = new TextEncoder().encode('<html>Service unavailable</html>');
    const before = await snapshot(ports);
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(PackageVerifyError);
    expect(await snapshot(ports)).toBe(before);
  });

  it('bad signature rejects', async () => {
    const { core, repo } = await setup({ mutate: (e) => ({ ...e, signature: signPackage(KEY_B.privateKey, ID, 1, e['sha256'] as string) }) });
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
  });

  it('signature over another id or version rejects', async () => {
    const a = await setup({ mutate: (e) => ({ ...e, signature: signPackage(KEY_A.privateKey, 'com.example.other', 1, e['sha256'] as string) }) });
    await expect(a.core.sources.planInstall(a.repo.id, ID)).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
    const b = await setup({ mutate: (e) => ({ ...e, signature: signPackage(KEY_A.privateKey, ID, 2, e['sha256'] as string) }) });
    await expect(b.core.sources.planInstall(b.repo.id, ID)).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
  });

  describe('manifest differing from the index entry rejects', () => {
    const cases: [string, ReturnType<typeof pkg>[], Mutate, string][] = [
      ['id', [pkg(ID)], (e) => resign({ ...e, id: 'com.example.other' }), 'com.example.other'],
      ['version', [pkg(ID)], (e) => resign({ ...e, version: 9 }), ID],
      ['sdk', [pkg(ID, { sdk: 2 })], (e) => ({ ...e, sdk: 1 }), ID],
      ['domains', [pkg(ID)], (e) => ({ ...e, domains: ['other.example.invalid'] }), ID],
      ['contentWarning', [pkg(ID)], (e) => ({ ...e, contentWarning: 'nsfw' }), ID],
    ];
    for (const [field, packages, mutate, id] of cases) {
      it(field, async () => {
        const { core, repo } = await setup({ packages, mutate });
        await expect(core.sources.planInstall(repo.id, id)).rejects.toMatchObject({ code: 'MANIFEST_MISMATCH' });
      });
    }
  });

  it('a manifest that fails the schema is MANIFEST_INVALID', async () => {
    const bad = buildPackage({ manifest: { ...manifest(ID), permissions: ['bogus'] }, code: 'x' });
    const { core, repo } = await setup({ packages: [bad] });
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('a package the repository does not list is PackageNotFoundError', async () => {
    const { core, repo } = await setup();
    await expect(core.sources.planInstall(repo.id, 'com.example.missing')).rejects.toMatchObject({ code: 'PACKAGE_NOT_FOUND' });
  });

  it('package host different from the repo host is rejected unless listed in hosts', async () => {
    const mutate: Mutate = (e) => ({ ...e, package: 'https://cdn.example.invalid/a.zip' });
    const a = await setup({ mutate });
    await expect(a.core.sources.planInstall(a.repo.id, ID)).rejects.toBeInstanceOf(PackageHostError);
    expect(a.ports.http.calls.some((c) => c.url.host === 'cdn.example.invalid')).toBe(false);

    const b = await setup({ mutate, hosts: ['cdn.example.invalid'] });
    const zip = Object.entries(b.state.repo.files).find(([k]) => k.endsWith('.zip'))?.[1] as Uint8Array;
    b.ports.http.route((r) => r.url.host === 'cdn.example.invalid', () => ({ status: 200, headers: {}, body: zip }));
    expect((await b.core.sources.planInstall(b.repo.id, ID)).extraHost).toBe('cdn.example.invalid');
  });

  it('a redirect of the package to an unlisted host is rejected at that hop', async () => {
    const { core, repo, ports } = await setup();
    const real = ports.http.request.bind(ports.http);
    ports.http.request = async (req, o) =>
      req.url.pathAndQuery.endsWith('.zip') ? { status: 302, headers: { Location: ['https://evil.example.invalid/a.zip'] }, body: new Uint8Array() } : real(req, o);
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(PackageHostError);
    expect(ports.http.calls.some((c) => c.url.host === 'evil.example.invalid')).toBe(false);
  });

  it('a relative package url resolves against the repo url', async () => {
    const { core, repo, ports } = await setup({ mutate: (e) => ({ ...e, package: `./pkg/../${e['package'] as string}` }) });
    await core.sources.planInstall(repo.id, ID);
    expect(ports.http.calls.at(-1)?.url.pathAndQuery).toMatch(/^\/main\/pkg\/com\.example\.alpha-1\.zip$/);
  });

  it('an http package url is rejected', async () => {
    const { core, repo } = await setup({ mutate: (e) => ({ ...e, package: 'http://repo.example.invalid/main/a.zip' }) });
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(BadUrlError);
  });

  it('a package larger than the 10 MB body cap throws BodyTooLargeError', async () => {
    const { core, repo, state } = await setup();
    for (const k of Object.keys(state.repo.files)) if (k.endsWith('.zip')) state.repo.files[k] = new Uint8Array(10 * MB + 1);
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it('a validly signed package with a forbidden archive entry surfaces the PackageError', async () => {
    const zip = buildZip({ 'manifest.json': JSON.stringify(manifest(ID)), 'index.js': 'x', 'evil.txt': 'y' });
    const built = { zip, sha256: createHash('sha256').update(zip).digest('hex'), manifest: manifest(ID) as Record<string, unknown> };
    const { core, repo, ports } = await setup({ packages: [built] });
    const before = await snapshot(ports);
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toMatchObject({ name: 'PackageError', code: 'BAD_NAME' });
    expect(await snapshot(ports)).toBe(before);
  });

  it('sdk newer than SUPPORTED_SDK is rejected before anything is downloaded', async () => {
    const { core, repo, ports } = await setup({ mutate: (e) => ({ ...e, sdk: SUPPORTED_SDK + 1 }) });
    const calls = ports.http.calls.length;
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(UnsupportedSdkError);
    expect(ports.http.calls.length).toBe(calls);
  });

  it('a key-changed repo cannot plan installs', async () => {
    const { core, repo, serve } = await setup();
    expect(await serve([pkg(ID)], { keys: KEY_B })).toBe('key-changed');
    await expect(core.sources.planInstall(repo.id, ID)).rejects.toBeInstanceOf(RepoKeyChangedError);
  });
});

describe('install', () => {
  it('creates source rows from manifest sources[] and a trusted, enabled package row', async () => {
    const sources = [{ key: 'en', name: 'A EN', lang: 'en' }, { key: 'fr', name: 'A FR', lang: 'fr' }];
    const { ports, core, repo } = await setup({ packages: [pkg(ID, { sources })] });
    const installed = await planAndInstall(core, repo.id);
    expect(installed).toMatchObject({ pkgId: ID, version: 1, enabled: true, signingKey: KEY_A.signingKey, repoId: repo.id });
    expect(installed.trustedAt).toBe(ports.clock.now().getTime());
    expect((await sourceRows(ports)).map((s) => s.key)).toEqual(['en', 'fr']);
    expect((await core.sources.listSources()).map((s) => [s.key, s.name, s.lang, s.enabled, s.pinned])).toEqual([['en', 'A EN', 'en', true, false], ['fr', 'A FR', 'fr', true, false]]);
  });

  it('stores the package under sources/<signingKey>/<pkgId>/<version>', async () => {
    const { ports, core, repo } = await setup();
    await planAndInstall(core, repo.id);
    const dir = `sources/${KEY_A.signingKey}/${ID}/1`;
    expect((await ports.files.list(dir)).sort()).toEqual(['index.js', 'manifest.json']);
    expect(new TextDecoder().decode(await ports.files.read(`${dir}/index.js`))).toContain('__ostrel');
    expect(await ports.files.list('staging')).toEqual([]);
  });

  it('install without confirm true does not compile (type test) and a runtime false throws', async () => {
    const { core, repo } = await setup();
    const plan = await core.sources.planInstall(repo.id, ID);
    // @ts-expect-error confirm must be the literal true
    await expect(core.sources.install(plan, false)).rejects.toThrow();
    expect(await core.sources.list()).toEqual([]);
    await core.sources.install(plan, true);
  });

  it('two concurrent installs of one plan install once and the second throws PlanConsumedError', async () => {
    const { ports, core, repo } = await setup();
    const plan = await core.sources.planInstall(repo.id, ID);
    const results = await Promise.allSettled([core.sources.install(plan, true), core.sources.install(plan, true)]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(PlanConsumedError);
    expect((await pkgRows(ports)).length).toBe(1);
  });

  it('a plan is not usable after 10 minutes', async () => {
    const { ports, core, repo } = await setup();
    const plan = await core.sources.planInstall(repo.id, ID);
    await ports.clock.advance(10 * 60 * 1000 + 1);
    await expect(core.sources.install(plan, true)).rejects.toBeInstanceOf(PlanConsumedError);
  });

  it('a plan for a repository removed in the meantime fails and installs nothing', async () => {
    const { ports, core, repo } = await setup();
    const plan = await core.sources.planInstall(repo.id, ID);
    await core.repos.remove(repo.id);
    await expect(core.sources.install(plan, true)).rejects.toThrow();
    expect(await pkgRows(ports)).toEqual([]);
  });

  it('a downgrade or replay of a lower or equal version is rejected', async () => {
    const { core, repo, serve } = await setup({ packages: [pkg(ID, { version: 2 })] });
    await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 1 })]);
    await expect(planAndInstall(core, repo.id)).rejects.toBeInstanceOf(DowngradeError);
    await serve([pkg(ID, { version: 2 })]);
    await expect(planAndInstall(core, repo.id)).rejects.toBeInstanceOf(DowngradeError);
  });

  it('installing a newer version of an installed package is not an update path (AlreadyInstalledError)', async () => {
    const { core, repo, serve } = await setup();
    await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 2 })]);
    await expect(planAndInstall(core, repo.id)).rejects.toBeInstanceOf(AlreadyInstalledError);
  });

  it('a lower version after uninstall is still rejected, the same version is allowed', async () => {
    const { ports, core, repo, serve } = await setup({ packages: [pkg(ID, { version: 2 })] });
    const first = await planAndInstall(core, repo.id);
    await core.sources.uninstall(first.id);
    expect(await pkgRows(ports)).toEqual([]);
    await serve([pkg(ID, { version: 1 })]);
    await expect(planAndInstall(core, repo.id)).rejects.toBeInstanceOf(DowngradeError);
    await serve([pkg(ID, { version: 2 })]);
    expect((await planAndInstall(core, repo.id)).version).toBe(2);
  });
});

describe('update', () => {
  it('keeps the source_pkg id and its source rows, and replaces the files', async () => {
    const { ports, core, repo, serve } = await setup();
    const v1 = await planAndInstall(core, repo.id);
    const before = await sourceRows(ports);
    await ports.db.exec('UPDATE source SET pinned = 1');
    await ports.clock.advance(1000);
    await serve([pkg(ID, { version: 2 })]);
    const plan = await core.sources.planUpdate(v1.id);
    expect(plan).toMatchObject({ pkgRowId: v1.id, fromVersion: 1, toVersion: 2, keyChanged: false, requiresReapproval: false });
    const v2 = await core.sources.applyUpdate(plan, true);
    expect(v2).toMatchObject({ id: v1.id, version: 2 });
    expect(v2.trustedAt).toBe(ports.clock.now().getTime());
    expect((await sourceRows(ports)).map((s) => [s.id, s.pinned])).toEqual(before.map((s) => [s.id, 1]));
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual(['2']);
    expect((await ports.db.query<{ value: string }>("SELECT value FROM app_setting WHERE key = ?", [`pkg_max_version:${KEY_A.signingKey}:${ID}`]))[0]?.value).toBe('2');
  });

  it('an update that drops a sub-source key keeps that source row', async () => {
    const two = [{ key: 'en', name: 'EN', lang: 'en' }, { key: 'fr', name: 'FR', lang: 'fr' }];
    const { ports, core, repo, serve } = await setup({ packages: [pkg(ID, { sources: two })] });
    const v1 = await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 2, sources: [two[0] as (typeof two)[0]] })]);
    await core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true);
    expect((await sourceRows(ports)).map((s) => s.key)).toEqual(['en', 'fr']);
  });

  const reapproval: [string, PkgOpts, boolean][] = [
    ['a new domain', { domains: ['fixture.example.invalid', 'extra.example.invalid'] }, true],
    ['a domain widened to a wildcard', { domains: ['*.example.invalid'] }, true],
    ['a new permission', { permissions: ['net', 'storage'] }, true],
    ['a changed contentWarning', { contentWarning: 'mixed' }, true],
    ['only removed domains and permissions', { domains: ['fixture.example.invalid'], permissions: ['net'] }, false],
    ['identical domains, permissions and contentWarning', {}, false],
  ];
  for (const [name, change, needs] of reapproval) {
    it(`${name} ${needs ? 'requires' : 'does not require'} reapproval`, async () => {
      const base: PkgOpts = name.startsWith('only removed') ? { domains: ['fixture.example.invalid', 'old.example.invalid'], permissions: ['net', 'storage'] } : {};
      const { core, repo, serve } = await setup({ packages: [pkg(ID, base)] });
      const v1 = await planAndInstall(core, repo.id);
      await serve([pkg(ID, { ...change, version: 2 })]);
      const plan = await core.sources.planUpdate(v1.id);
      expect(plan.requiresReapproval).toBe(needs);
      if (name === 'a new domain') expect(plan.addedDomains).toEqual(['extra.example.invalid']);
      if (name === 'a new permission') expect(plan.addedPermissions).toEqual(['storage']);
      if (name === 'a changed contentWarning') expect(plan.contentWarning).toEqual({ from: 'safe', to: 'mixed' });
    });
  }

  // S1-05 (security review, Phase 1): applyUpdate used to apply a widening update with the same bare confirm: true.
  describe('a widening update needs explicit re-approval', () => {
    const widenings: [string, PkgOpts][] = [
      ['a new domain', { domains: ['fixture.example.invalid', 'extra.example.invalid'] }],
      ['a new permission', { permissions: ['net', 'storage'] }],
      ['a changed contentWarning', { contentWarning: 'mixed' }],
    ];
    for (const [name, change] of widenings) {
      it(`${name}: refused with ReapprovalRequiredError without approveWidening, applied with it`, async () => {
        const { ports, core, repo, serve } = await setup();
        const v1 = await planAndInstall(core, repo.id);
        await serve([pkg(ID, { ...change, version: 2 })]);
        await expect(core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true)).rejects.toBeInstanceOf(ReapprovalRequiredError);
        await expect(core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true, { approveWidening: false })).rejects.toBeInstanceOf(ReapprovalRequiredError);
        expect((await pkgRows(ports))[0]?.version).toBe(1);
        const v2 = await core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true, { approveWidening: true });
        expect(v2.version).toBe(2);
      });
    }

    it('the check does not trust the plan: a plan edited to say requiresReapproval false is still refused', async () => {
      const { ports, core, repo, serve } = await setup();
      const v1 = await planAndInstall(core, repo.id);
      await serve([pkg(ID, { permissions: ['net', 'storage'], version: 2 })]);
      const plan = await core.sources.planUpdate(v1.id);
      const forged = { ...plan, requiresReapproval: false, addedPermissions: [] };
      await expect(core.sources.applyUpdate(forged, true)).rejects.toBeInstanceOf(ReapprovalRequiredError);
      expect((await pkgRows(ports))[0]?.version).toBe(1);
    });

    it('an update that does not widen applies without approveWidening', async () => {
      const { core, repo, serve } = await setup();
      const v1 = await planAndInstall(core, repo.id);
      await serve([pkg(ID, { version: 2 })]);
      expect((await core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true)).version).toBe(2);
    });

    it('only the boolean true counts as approval', async () => {
      const { core, repo, serve } = await setup();
      const v1 = await planAndInstall(core, repo.id);
      await serve([pkg(ID, { permissions: ['net', 'storage'], version: 2 })]);
      await expect(core.sources.applyUpdate(await core.sources.planUpdate(v1.id), true, { approveWidening: 'yes' as unknown as true })).rejects.toBeInstanceOf(ReapprovalRequiredError);
    });
  });

  // S1-06 (security review, Phase 1): sources of a key-changed repository stayed listed with no sign of the problem.
  it('sources of a key-changed repository stay listed but are marked blocked, and are unblocked when the original key returns', async () => {
    const { core, repo, serve } = await setup();
    await planAndInstall(core, repo.id);
    expect((await core.sources.listSources()).map((s) => s.blocked)).toEqual([undefined]);
    expect(await serve([pkg(ID, { version: 2 })], { keys: KEY_B })).toBe('key-changed');
    expect((await core.sources.listSources()).map((s) => s.blocked)).toEqual(['key-changed']);
    await serve([pkg(ID, { version: 1 })], { keys: KEY_A });
    expect((await core.sources.listSources()).map((s) => s.blocked)).toEqual([undefined]);
  });

  it('planUpdate rejects a version that is not newer', async () => {
    const { core, repo } = await setup();
    const v1 = await planAndInstall(core, repo.id);
    await expect(core.sources.planUpdate(v1.id)).rejects.toBeInstanceOf(DowngradeError);
  });

  it('planUpdate on a key-changed repository returns keyChanged true without downloading and applyUpdate rejects it', async () => {
    const { ports, core, repo, serve } = await setup();
    const v1 = await planAndInstall(core, repo.id);
    expect(await serve([pkg(ID, { version: 2 })], { keys: KEY_B })).toBe('key-changed');
    const calls = ports.http.calls.length;
    const plan = await core.sources.planUpdate(v1.id);
    expect(plan).toMatchObject({ keyChanged: true, requiresReapproval: true, fromVersion: 1 });
    expect(ports.http.calls.length).toBe(calls);
    await expect(core.sources.applyUpdate(plan, true)).rejects.toBeInstanceOf(RepoKeyChangedError);
    expect((await pkgRows(ports))[0]?.version).toBe(1);
  });

  it('no update is applied without an explicit applyUpdate call', async () => {
    const { ports, core, repo, serve } = await setup();
    await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 2 })]);
    expect((await pkgRows(ports))[0]?.version).toBe(1);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual(['1']);
  });

  it('a revoked package cannot be updated, only reinstalled', async () => {
    const { core, repo, serve } = await setup();
    const v1 = await planAndInstall(core, repo.id);
    await core.sources.revoke(v1.id);
    await serve([pkg(ID, { version: 2 })]);
    await expect(core.sources.planUpdate(v1.id)).rejects.toBeInstanceOf(NotTrustedError);
  });

  it('an update racing a revoke ends consistent: new version, no trust', async () => {
    const { ports, core, repo, serve } = await setup();
    const v1 = await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 2 })]);
    const plan = await core.sources.planUpdate(v1.id);
    await Promise.all([core.sources.applyUpdate(plan, true), core.sources.revoke(v1.id)]);
    expect((await pkgRows(ports))[0]).toMatchObject({ version: 2, trusted_at: null, enabled: 0 });
  });
});

describe('available', () => {
  it('marks installed, update and available states', async () => {
    const a = pkg('com.example.aa'), b = pkg('com.example.bb'), c = pkg('com.example.cc');
    const { core, repo, serve } = await setup({ packages: [a, b, c] });
    await planAndInstall(core, repo.id, 'com.example.aa');
    await planAndInstall(core, repo.id, 'com.example.bb');
    await serve([a, pkg('com.example.bb', { version: 2 }), c]);
    const list = await core.sources.available(repo.id);
    expect(list.map((p) => [p.pkgId, p.state, p.installedVersion, p.version])).toEqual([
      ['com.example.aa', 'installed', 1, 1],
      ['com.example.bb', 'update', 1, 2],
      ['com.example.cc', 'available', null, 1],
    ]);
  });

  it('carries the row id of installed and updatable packages and null for available ones', async () => {
    const a = pkg('com.example.aa'), b = pkg('com.example.bb'), c = pkg('com.example.cc');
    const { core, repo, serve } = await setup({ packages: [a, b, c] });
    await planAndInstall(core, repo.id, 'com.example.aa');
    await planAndInstall(core, repo.id, 'com.example.bb');
    await serve([a, pkg('com.example.bb', { version: 2 }), c]);
    const rows = await core.sources.list();
    const idOf = (pkgId: string) => rows.find((r) => r.pkgId === pkgId)?.id;
    const list = await core.sources.available(repo.id);
    expect(list.map((p) => [p.pkgId, p.pkgRowId])).toEqual([
      ['com.example.aa', idOf('com.example.aa')],
      ['com.example.bb', idOf('com.example.bb')],
      ['com.example.cc', null],
    ]);
  });

  it('is empty while the repository is keyChanged', async () => {
    const { core, repo, serve } = await setup();
    await serve([pkg(ID)], { keys: KEY_B });
    expect(await core.sources.available(repo.id)).toEqual([]);
  });
});

describe('revoke, enable, uninstall', () => {
  it('revoke disables the package, drops trust and keeps its source rows', async () => {
    const { ports, core, repo } = await setup();
    const p = await planAndInstall(core, repo.id);
    await core.sources.revoke(p.id);
    expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 0, trusted_at: null });
    expect((await sourceRows(ports)).length).toBe(1);
  });

  it('revokeAll revokes every package', async () => {
    const { ports, core, repo } = await setup({ packages: [pkg('com.example.aa'), pkg('com.example.bb')] });
    await planAndInstall(core, repo.id, 'com.example.aa');
    await planAndInstall(core, repo.id, 'com.example.bb');
    await core.sources.revokeAll();
    expect((await pkgRows(ports)).map((r) => [r.enabled, r.trusted_at])).toEqual([[0, null], [0, null]]);
  });

  it('setEnabled(true) on a revoked package throws NotTrustedError', async () => {
    const { core, repo } = await setup();
    const p = await planAndInstall(core, repo.id);
    await core.sources.revoke(p.id);
    await expect(core.sources.setEnabled(p.id, true)).rejects.toBeInstanceOf(NotTrustedError);
  });

  it('reinstalling the same version of a revoked package through planInstall and install restores trust on the same row', async () => {
    const { ports, core, repo } = await setup();
    const p = await planAndInstall(core, repo.id);
    await core.sources.revoke(p.id);
    await ports.clock.advance(5000);
    const again = await planAndInstall(core, repo.id);
    expect(again).toMatchObject({ id: p.id, enabled: true });
    expect(again.trustedAt).toBe(ports.clock.now().getTime());
    expect((await pkgRows(ports)).length).toBe(1);
    expect((await sourceRows(ports)).length).toBe(1);
  });

  it('setEnabled toggles a trusted package without touching trust', async () => {
    const { ports, core, repo } = await setup();
    const p = await planAndInstall(core, repo.id);
    await core.sources.setEnabled(p.id, false);
    expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 0, trusted_at: p.trustedAt });
    await core.sources.setEnabled(p.id, true);
    expect((await pkgRows(ports))[0]?.enabled).toBe(1);
  });

  it('setPinned flips the pinned flag of one source', async () => {
    const { core, repo } = await setup();
    await planAndInstall(core, repo.id);
    const [s] = await core.sources.listSources();
    await core.sources.setPinned(s?.id as number, true);
    expect((await core.sources.listSources())[0]?.pinned).toBe(true);
  });

  it('uninstall removes the package, its files and its source rows', async () => {
    const { ports, core, repo } = await setup();
    const p = await planAndInstall(core, repo.id);
    await core.sources.uninstall(p.id);
    expect(await pkgRows(ports)).toEqual([]);
    expect(await sourceRows(ports)).toEqual([]);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]);
  });

  it('uninstall with library rows (injected libraryRowCount) throws UninstallBlockedError', async () => {
    const { ports, repo } = await setup();
    const blocked = await createCore(ports, { libraryRowCount: async () => 3 });
    const p = await planAndInstall(blocked, repo.id);
    await expect(blocked.sources.uninstall(p.id)).rejects.toBeInstanceOf(UninstallBlockedError);
    expect((await pkgRows(ports)).length).toBe(1);
    expect((await ports.files.list(`sources/${KEY_A.signingKey}/${ID}/1`)).length).toBe(2);
  });

  it('uninstall with keepLibrary deletes the files and keeps the rows disabled', async () => {
    const { ports, repo } = await setup();
    const core = await createCore(ports, { libraryRowCount: async () => 3 });
    const p = await planAndInstall(core, repo.id);
    await core.sources.uninstall(p.id, { keepLibrary: true });
    expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 0, trusted_at: null });
    expect((await sourceRows(ports)).length).toBe(1);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]);
    // the way back is a reinstall of the same version
    expect((await planAndInstall(core, repo.id)).enabled).toBe(true);
  });

  describe('removing a source and the series of your library (real counting, no injected count)', () => {
    const seriesOf = async (core: Core, ports: Ports, key: string, inLibrary: boolean) => {
      const source = (await sourceRows(ports))[0] as { id: number };
      const m = await core.library.upsertFromSource(source.id, { key, title: `Series ${key}` });
      if (inLibrary) await core.library.setInLibrary(m.id, true);
      return m;
    };

    it('refuses to uninstall a source while series from it are in the library, and changes nothing', async () => {
      const { ports, core, repo } = await setup();
      const p = await planAndInstall(core, repo.id);
      await seriesOf(core, ports, 'a', true);
      await seriesOf(core, ports, 'b', true);
      await expect(core.sources.uninstall(p.id)).rejects.toMatchObject({ name: 'UninstallBlockedError', libraryRows: 2 });
      expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 1 });
      expect((await ports.files.list(`sources/${KEY_A.signingKey}/${ID}/1`)).length).toBe(2);
    });

    it('a series that is only browsed or read (not in the library) does not block it, and its record and history stay', async () => {
      const { ports, core, repo } = await setup();
      const p = await planAndInstall(core, repo.id);
      const m = await seriesOf(core, ports, 'a', false);
      await expect(core.sources.uninstall(p.id)).resolves.toBeUndefined();
      expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]); // the package files are gone
      expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 0, trusted_at: null }); // the record stays: the series points at it
      expect(await ports.db.query('SELECT id FROM manga WHERE id = ?', [m.id])).toHaveLength(1);
    });

    it('with no series at all the package is deleted completely', async () => {
      const { ports, core, repo } = await setup();
      const p = await planAndInstall(core, repo.id);
      await core.sources.uninstall(p.id);
      expect(await pkgRows(ports)).toEqual([]);
    });

    it('removeAllFromSource takes every series of the package out of the library, keeps their records, and returns how many', async () => {
      const { ports, core, repo } = await setup();
      await planAndInstall(core, repo.id);
      const a = await seriesOf(core, ports, 'a', true);
      await seriesOf(core, ports, 'b', true);
      await seriesOf(core, ports, 'c', false);
      const pkgRowId = (await pkgRows(ports))[0]!.id;
      expect(await core.library.removeAllFromSource(pkgRowId)).toBe(2);
      expect(await ports.db.query('SELECT id FROM manga WHERE in_library = 1')).toEqual([]);
      expect(await ports.db.query('SELECT id FROM manga WHERE id = ?', [a.id])).toHaveLength(1);
      expect(await core.library.removeAllFromSource(pkgRowId)).toBe(0);
    });

    it('after the library series are removed the source can be uninstalled, and installed again from the repository as a fresh install', async () => {
      const { ports, core, repo } = await setup();
      const p = await planAndInstall(core, repo.id);
      await seriesOf(core, ports, 'a', true);
      await core.library.removeAllFromSource(p.id);
      await core.sources.uninstall(p.id);
      expect((await core.sources.available(repo.id))[0]).toMatchObject({ state: 'available', pkgRowId: null });
      const again = await planAndInstall(core, repo.id);
      expect(again.id).toBe(p.id); // the same record, so the series records are connected again
      expect((await core.sources.available(repo.id))[0]).toMatchObject({ state: 'installed' });
    });
  });

  describe('a source removed while library series use it can be installed again from its repository, as a fresh install', () => {
    const removedWithLibrary = async (packages = [pkg(ID)]) => {
      const env = await setup({ packages });
      const core = await createCore(env.ports, { libraryRowCount: async () => 3 });
      const first = await planAndInstall(core, env.repo.id);
      await core.sources.uninstall(first.id, { keepLibrary: true });
      return { ...env, core, firstId: first.id };
    };

    it('the repository lists it as available to install again, not as installed', async () => {
      const { core, repo } = await removedWithLibrary();
      const [entry] = await core.sources.available(repo.id);
      expect(entry).toMatchObject({ pkgId: ID, state: 'available', installedVersion: null, pkgRowId: null });
    });

    it('installing it again re-uses the same record, so the library series are connected to it again', async () => {
      const { ports, core, repo, firstId } = await removedWithLibrary();
      const again = await planAndInstall(core, repo.id);
      expect(again.id).toBe(firstId);
      expect(await pkgRows(ports)).toHaveLength(1);
      expect((await pkgRows(ports))[0]).toMatchObject({ enabled: 1 });
      expect((await pkgRows(ports))[0]?.trusted_at).not.toBeNull();
      expect((await core.sources.available(repo.id))[0]).toMatchObject({ state: 'installed', pkgRowId: firstId });
    });

    it('a newer version in the repository installs as a fresh install, not as "already installed"', async () => {
      const { ports, core, repo, serve, firstId } = await removedWithLibrary();
      await serve([pkg(ID, { version: 2 })]);
      const again = await planAndInstall(core, repo.id);
      expect(again).toMatchObject({ id: firstId, version: 2 });
      expect((await pkgRows(ports))[0]).toMatchObject({ version: 2, enabled: 1 });
    });

    it('the code check of the earlier install does not block a fresh install of the same version', async () => {
      const { core, repo, serve } = await removedWithLibrary([pkg(ID, { code: 'var __ostrel={default:{}};//first' })]);
      await serve([pkg(ID, { code: 'var __ostrel={default:{}};//rebuilt' })]);
      await expect(planAndInstall(core, repo.id)).resolves.toMatchObject({ version: 1 });
    });

    it('an older version than ever installed before is still refused', async () => {
      const { core, repo, serve } = await removedWithLibrary([pkg(ID, { version: 2 })]);
      await serve([pkg(ID, { version: 1 })]);
      await expect(planAndInstall(core, repo.id)).rejects.toBeInstanceOf(DowngradeError);
    });

    it('a package that was only revoked (not removed) is still listed as installed', async () => {
      const { core, repo } = await setup();
      const p = await planAndInstall(core, repo.id);
      await core.sources.revoke(p.id);
      expect((await core.sources.available(repo.id))[0]).toMatchObject({ state: 'installed', pkgRowId: p.id });
    });
  });

  it('repo removal leaves the installed package disabled with repo_id NULL', async () => {
    const { ports, core, repo } = await setup();
    await planAndInstall(core, repo.id);
    await core.repos.remove(repo.id);
    expect((await pkgRows(ports))[0]).toMatchObject({ repo_id: null, enabled: 0 });
    expect((await ports.files.list(`sources/${KEY_A.signingKey}/${ID}/1`)).length).toBe(2);
  });
});

describe('failure and crash safety', () => {
  it('a FilePort failure mid-install leaves no source_pkg row and no files', async () => {
    const { ports, repo } = await setup();
    const faulty = await createCore({ ...ports, files: failOn(ports.files, 'write', 2) });
    const plan = await faulty.sources.planInstall(repo.id, ID);
    await expect(faulty.sources.install(plan, true)).rejects.toThrow('injected');
    expect(await pkgRows(ports)).toEqual([]);
    expect(await sourceRows(ports)).toEqual([]);
    expect(await ports.files.list('staging')).toEqual([]);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]);
  });

  it('a failure while moving files into place leaves no row and no files', async () => {
    const { ports, repo } = await setup();
    const faulty = await createCore({ ...ports, files: failOn(ports.files, 'replace', 2) });
    const plan = await faulty.sources.planInstall(repo.id, ID);
    await expect(faulty.sources.install(plan, true)).rejects.toThrow('injected');
    expect(await pkgRows(ports)).toEqual([]);
    expect(await ports.files.list('staging')).toEqual([]);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]);
  });

  it('a DB failure after the replace removes the new version directory', async () => {
    const { ports, repo } = await setup();
    const faulty = await createCore({ ...ports, db: failOn(ports.db, 'transaction', 1) });
    const plan = await faulty.sources.planInstall(repo.id, ID);
    await expect(faulty.sources.install(plan, true)).rejects.toThrow('injected');
    expect(await pkgRows(ports)).toEqual([]);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual([]);
    expect(await ports.files.list('staging')).toEqual([]);
  });

  it('a failed update keeps the old version, its files and its row untouched', async () => {
    const { ports, repo, serve } = await setup();
    const core = await createCore(ports);
    const v1 = await planAndInstall(core, repo.id);
    await serve([pkg(ID, { version: 2 })]);
    const faulty = await createCore({ ...ports, db: failOn(ports.db, 'transaction', 1) });
    const plan = await faulty.sources.planUpdate(v1.id);
    await expect(faulty.sources.applyUpdate(plan, true)).rejects.toThrow('injected');
    expect((await pkgRows(ports))[0]?.version).toBe(1);
    expect(await ports.files.list(`sources/${KEY_A.signingKey}/${ID}`)).toEqual(['1']);
  });

  it('crash between the replace and the commit is cleaned up by recoverInstalls on the next createCore', async () => {
    const { ports, core, repo } = await setup();
    await planAndInstall(core, repo.id);
    const base = `sources/${KEY_A.signingKey}`;
    for (const dir of [`${base}/${ID}/7`, `${base}/com.example.ghost/1`]) await ports.files.write(`${dir}/index.js`, new Uint8Array([1]));
    await createCore(ports);
    expect(await ports.files.list(`${base}/${ID}`)).toEqual(['1']);
    expect(await ports.files.list(`${base}/com.example.ghost`)).toEqual([]);
  });

  it('recoverInstalls removes leftover staging directories', async () => {
    const { ports } = await setup();
    await ports.files.write('staging/abc/index.js', new Uint8Array([1]));
    await ports.files.write('staging/def/manifest.json', new Uint8Array([1]));
    await createCore(ports);
    expect(await ports.files.list('staging')).toEqual([]);
  });
});
