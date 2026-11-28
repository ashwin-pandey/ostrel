import { describe, expect, it } from 'vitest';
import { SUPPORTED_SDK } from '@ostrel/shared';
import { createCore } from '../core';
import { BodyTooLargeError } from '../ports';
import { createFakePorts } from '../testing/fakes';
import { buildPackage, buildRepo, makeKeyPair, signPackage, type BuiltRepo, type KeyPair } from '../testing/fixtures';

const BASE = 'https://repo.example.invalid/main/';
const URL_ = `${BASE}catalog.json`;
const KEY_A = makeKeyPair(new Uint8Array(32).fill(1));
const KEY_B = makeKeyPair(new Uint8Array(32).fill(2));
const DAY = 24 * 60 * 60 * 1000;
const ID = 'com.example.alpha';

type PkgOpts = { version?: number; domains?: string[]; contentWarning?: string };
const pkg = (id = ID, o: PkgOpts = {}) =>
  buildPackage({
    manifest: {
      id,
      name: id,
      version: o.version ?? 1,
      sdk: SUPPORTED_SDK,
      contentWarning: o.contentWarning ?? 'safe',
      domains: o.domains ?? ['fixture.example.invalid'],
      permissions: ['net'],
      sources: [{ key: 'main', name: id, lang: 'en' }],
    },
    code: `var __ostrel={default:{}};//${id}${o.version ?? 1}`,
  });

type Mutate = Parameters<typeof buildRepo>[0]['mutateEntry'];

async function setup(initial: ReturnType<typeof pkg>[] = [pkg()]) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const state: { repo: BuiltRepo; down: boolean } = { repo: buildRepo({ name: 'R', keys: KEY_A, packages: initial }), down: false };
  ports.http.route(
    (r) => r.url.host === 'repo.example.invalid',
    (r) => {
      if (state.down) return { status: 503, headers: {}, body: new Uint8Array() };
      const rel = r.url.pathAndQuery.startsWith('/main/') ? r.url.pathAndQuery.slice('/main/'.length) : null;
      const file = rel === null ? undefined : state.repo.files[rel];
      return file ? { status: 200, headers: {}, body: file } : { status: 404, headers: {}, body: new Uint8Array() };
    },
  );
  const repo = await core.repos.add(URL_, { understood: true });
  const installed = await core.sources.install(await core.sources.planInstall(repo.id, ID), true);
  const publish = (packages: ReturnType<typeof pkg>[], o: { keys?: KeyPair; mutate?: Mutate } = {}) => {
    state.repo = buildRepo({ name: 'R', keys: o.keys ?? KEY_A, packages, ...(o.mutate ? { mutateEntry: o.mutate } : {}) });
  };
  const indexRequests = () => ports.http.calls.filter((c) => c.url.pathAndQuery.endsWith('catalog.json')).length;
  return { ports, core, repo, installed, state, publish, indexRequests };
}

describe('checkUpdates throttle', () => {
  it('a second call within 24 h makes no request and returns an empty list', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    expect(await t.core.sources.checkUpdates()).toHaveLength(1);
    const requests = t.indexRequests();
    expect(await t.core.sources.checkUpdates()).toEqual([]);
    expect(t.indexRequests()).toBe(requests);
  });

  it('force bypasses the throttle', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    await t.core.sources.checkUpdates();
    const again = await t.core.sources.checkUpdates({ force: true });
    expect(again.map((u) => u.to)).toEqual([2]);
  });

  it('after 24 h it checks again', async () => {
    const t = await setup();
    await t.core.sources.checkUpdates();
    t.publish([pkg(ID, { version: 2 })]);
    await t.ports.clock.advance(DAY - 1);
    expect(await t.core.sources.checkUpdates()).toEqual([]);
    await t.ports.clock.advance(2);
    expect((await t.core.sources.checkUpdates()).map((u) => u.to)).toEqual([2]);
  });

  it('a clock that moved backwards does not wedge the throttle', async () => {
    const t = await setup();
    await t.core.sources.checkUpdates();
    const stored = (await t.ports.db.query<{ value: string }>("SELECT value FROM app_setting WHERE key = 'last_update_check'"))[0]?.value;
    await t.ports.db.exec("UPDATE app_setting SET value = ? WHERE key = 'last_update_check'", [String(Number(stored) + 40 * DAY)]);
    t.publish([pkg(ID, { version: 2 })]);
    expect((await t.core.sources.checkUpdates()).map((u) => u.to)).toEqual([2]);
    // and the stored time is corrected to now, so the throttle works again afterwards
    expect(await t.core.sources.checkUpdates()).toEqual([]);
  });

  it('a last_update_check in the future is treated as stale; garbage is too', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    await t.ports.db.exec("INSERT INTO app_setting(key, value) VALUES ('last_update_check', 'not a number')");
    expect(await t.core.sources.checkUpdates()).toHaveLength(1);
  });

  it('a check where every repository failed does not use up the day', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    t.state.down = true;
    expect(await t.core.sources.checkUpdates()).toEqual([]);
    t.state.down = false;
    expect((await t.core.sources.checkUpdates()).map((u) => u.to)).toEqual([2]);
  });

  it('two simultaneous calls share one check', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    const before = t.indexRequests();
    const [a, b] = await Promise.all([t.core.sources.checkUpdates(), t.core.sources.checkUpdates()]);
    expect(a).toEqual(b);
    expect(t.indexRequests() - before).toBe(1);
  });
});

describe('checkUpdates reports', () => {
  it('reports a higher index version and ignores equal and lower', async () => {
    const t = await setup();
    expect(await t.core.sources.checkUpdates()).toEqual([]); // equal
    t.publish([pkg(ID, { version: 2 })]);
    const [u] = await t.core.sources.checkUpdates({ force: true });
    expect(u).toEqual({ pkgRowId: t.installed.id, pkgId: ID, name: ID, from: 1, to: 2, requiresReapproval: false });
    t.publish([pkg(ID, { version: 1 })]);
    expect(await t.core.sources.checkUpdates({ force: true })).toEqual([]);
  });

  it('a package that is not installed is not reported', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 1 }), pkg('com.example.other', { version: 5 })]);
    expect(await t.core.sources.checkUpdates({ force: true })).toEqual([]);
  });

  it('a revoked package is not reported (it cannot be updated until trusted again)', async () => {
    const t = await setup();
    await t.core.sources.revoke(t.installed.id);
    t.publish([pkg(ID, { version: 2 })]);
    expect(await t.core.sources.checkUpdates({ force: true })).toEqual([]);
  });

  it('a disabled but still trusted package is reported', async () => {
    const t = await setup();
    await t.core.sources.setEnabled(t.installed.id, false);
    t.publish([pkg(ID, { version: 2 })]);
    expect(await t.core.sources.checkUpdates({ force: true })).toHaveLength(1);
  });

  it('requiresReapproval is true when index domains changed', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2, domains: ['fixture.example.invalid', 'cdn.example.invalid'] })]);
    expect((await t.core.sources.checkUpdates())[0]?.requiresReapproval).toBe(true);
  });

  it('requiresReapproval is true when the content warning changed', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2, contentWarning: 'mixed' })]);
    expect((await t.core.sources.checkUpdates())[0]?.requiresReapproval).toBe(true);
  });

  it('narrowing the domains alone does not need re-approval', async () => {
    const t = await setup([pkg(ID, { domains: ['a.example.invalid', 'b.example.invalid'] })]);
    t.publish([pkg(ID, { version: 2, domains: ['a.example.invalid'] })]);
    expect((await t.core.sources.checkUpdates())[0]?.requiresReapproval).toBe(false);
  });

  it('an index entry whose signature does not verify is not reported', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })], { mutate: (e) => ({ ...e, signature: signPackage(KEY_B.privateKey, ID, 2, e['sha256'] as string) }) });
    expect(await t.core.sources.checkUpdates()).toEqual([]);
  });

  it('refreshes the cached catalog so planUpdate sees the new version', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })]);
    await t.core.sources.checkUpdates();
    const plan = await t.core.sources.planUpdate(t.installed.id);
    expect(plan).toMatchObject({ fromVersion: 1, toVersion: 2, keyChanged: false });
  });
});

describe('checkUpdates and repositories', () => {
  it('a repo serving another key is flagged keyChanged and skipped', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 })], { keys: KEY_B });
    expect(await t.core.sources.checkUpdates()).toEqual([]);
    const row = (await t.ports.db.query<{ key_changed: number }>('SELECT key_changed FROM repo WHERE id = ?', [t.repo.id]))[0];
    expect(row?.key_changed).toBe(1);
  });

  it('a repo already flagged keyChanged and a disabled repo are not fetched at all', async () => {
    const t = await setup();
    await t.ports.db.exec('UPDATE repo SET key_changed = 1 WHERE id = ?', [t.repo.id]);
    const before = t.indexRequests();
    await t.core.sources.checkUpdates({ force: true });
    expect(t.indexRequests()).toBe(before);
    await t.ports.db.exec('UPDATE repo SET key_changed = 0, enabled = 0 WHERE id = ?', [t.repo.id]);
    await t.core.sources.checkUpdates({ force: true });
    expect(t.indexRequests()).toBe(before);
  });

  it('one failing repo does not hide the others', async () => {
    const t = await setup();
    const second = buildRepo({ name: 'R2', keys: KEY_B, packages: [pkg('com.example.beta', { version: 1 })] });
    t.ports.http.route(
      (r) => r.url.host === 'second.example.invalid',
      (r) => {
        const file = second.files[r.url.pathAndQuery.replace(/^\/x\//, '')];
        return file ? { status: 200, headers: {}, body: file } : { status: 404, headers: {}, body: new Uint8Array() };
      },
    );
    const repo2 = await t.core.repos.add('https://second.example.invalid/x/catalog.json', { understood: true });
    const beta = await t.core.sources.install(await t.core.sources.planInstall(repo2.id, 'com.example.beta'), true);

    // repo 1 starts failing with an exception from the port; repo 2 has an update
    const original = t.ports.http.request.bind(t.ports.http);
    t.ports.http.request = async (req, opts) => {
      if (req.url.host === 'repo.example.invalid') throw new BodyTooLargeError();
      return original(req, opts);
    };
    const secondV2 = buildRepo({ name: 'R2', keys: KEY_B, packages: [pkg('com.example.beta', { version: 2 })] });
    Object.assign(second.files, secondV2.files);

    const updates = await t.core.sources.checkUpdates({ force: true });
    expect(updates.map((u) => [u.pkgRowId, u.to])).toEqual([[beta.id, 2]]);
  });
});

describe('checkUpdates side effects', () => {
  it('never installs, never writes under sources/ and never changes trusted_at', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2, domains: ['x.example.invalid'] })]);
    const files = await t.ports.files.list('sources');
    const tree = JSON.stringify(await t.ports.files.list(`sources/${KEY_A.signingKey}/${ID}`));
    const rows = JSON.stringify(await t.ports.db.query('SELECT id, version, trusted_at, enabled FROM source_pkg'));
    await t.core.sources.checkUpdates();
    expect(await t.ports.files.list('sources')).toEqual(files);
    expect(JSON.stringify(await t.ports.files.list(`sources/${KEY_A.signingKey}/${ID}`))).toBe(tree);
    expect(JSON.stringify(await t.ports.db.query('SELECT id, version, trusted_at, enabled FROM source_pkg'))).toBe(rows);
    expect(await t.ports.files.list('staging')).toEqual([]);
  });

  it('an install racing a check leaves one consistent state', async () => {
    const t = await setup();
    t.publish([pkg(ID, { version: 2 }), pkg('com.example.beta', { version: 1 })]);
    await t.core.repos.refresh(t.repo.id);
    const plan = await t.core.sources.planInstall(t.repo.id, 'com.example.beta');
    const [updates] = await Promise.all([t.core.sources.checkUpdates({ force: true }), t.core.sources.install(plan, true)]);
    expect(updates.map((u) => u.pkgId)).toEqual([ID]); // beta is current, alpha has an update
    const rows = await t.ports.db.query<{ pkg_id: string; version: number; trusted_at: number | null }>('SELECT pkg_id, version, trusted_at FROM source_pkg ORDER BY pkg_id');
    expect(rows.map((r) => [r.pkg_id, r.version, r.trusted_at !== null])).toEqual([
      [ID, 1, true],
      ['com.example.beta', 1, true],
    ]);
    expect(await t.ports.files.list('staging')).toEqual([]);
  });
});
