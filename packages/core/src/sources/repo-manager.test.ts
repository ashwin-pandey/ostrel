import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { NOTICE_TEXT, RepoIndexError } from '@ostrel/shared';
import { createCore } from '../core';
import type { Core } from '../core-api';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { buildPackage, buildRepo, makeKeyPair, serveRepo, type KeyPair } from '../testing/fixtures';
import { BadUrlError, ConsentRequiredError, RepoExistsError } from './errors';

const BASE = 'https://repo.example.invalid/main/';
const URL_ = `${BASE}catalog.json`;
const KEY_A = makeKeyPair(new Uint8Array(32).fill(1));
const KEY_B = makeKeyPair(new Uint8Array(32).fill(2));
const KEY_C = makeKeyPair(new Uint8Array(32).fill(3));

const manifest = (id: string, contentWarning: 'safe' | 'mixed' | 'nsfw' = 'safe') => ({
  id,
  name: id,
  version: 1,
  sdk: 1,
  contentWarning,
  domains: ['fixture.example.invalid'],
  permissions: ['net'],
  sources: [{ key: 'main', name: id, lang: 'en' }],
});

function repoFor(keys: KeyPair, name = 'Fixture repo', warnings: ('safe' | 'mixed' | 'nsfw')[] = ['safe']) {
  return buildRepo({
    name,
    keys,
    packages: warnings.map((w, i) => buildPackage({ manifest: manifest(`com.example.s${i}`, w), code: `var __ostrel={};//${i}` })),
  });
}

async function setup(keys: KeyPair = KEY_A, opts: { name?: string; warnings?: ('safe' | 'mixed' | 'nsfw')[] } = {}) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const state = { repo: repoFor(keys, opts.name, opts.warnings) };
  // One route per request, reading the current repo so a test can swap what the "server" serves.
  ports.http.route(
    (r) => r.url.host === 'repo.example.invalid',
    (r) => {
      const prefix = '/main/';
      const rel = r.url.pathAndQuery.startsWith(prefix) ? r.url.pathAndQuery.slice(prefix.length) : null;
      const file = rel === null ? undefined : state.repo.files[rel];
      return file
        ? { status: 200, headers: {}, body: file }
        : { status: 404, headers: {}, body: new Uint8Array() };
    },
  );
  return { ports, core, state };
}

async function snapshot(ports: FakePorts) {
  const tables = ['repo', 'source_pkg', 'source', 'app_setting'];
  const rows = await Promise.all(tables.map((t) => ports.db.query(`SELECT * FROM ${t} ORDER BY 1`)));
  return JSON.stringify({ rows, root: await ports.files.list(''), repos: await ports.files.list('repos') });
}

describe('repos (fresh)', () => {
  it('repos.list is empty on a fresh core', async () => {
    const { core } = await setup();
    expect(await core.repos.list()).toEqual([]);
  });
});

describe('repos.preview', () => {
  it('preview writes nothing', async () => {
    const { ports, core } = await setup();
    const before = await snapshot(ports);
    await core.repos.preview(URL_);
    expect(await snapshot(ports)).toBe(before);
  });

  it('preview fetches no icons or packages, only the index', async () => {
    const { ports, core } = await setup();
    await core.repos.preview(URL_);
    expect(ports.http.calls.map((c) => c.url.pathAndQuery)).toEqual(['/main/catalog.json']);
  });

  it('returns name, notice, key, counts and no redirect for a direct address', async () => {
    const { core } = await setup(KEY_A, { name: 'My repo' });
    const p = await core.repos.preview(URL_);
    expect(p).toMatchObject({ name: 'My repo', host: 'repo.example.invalid', requestedHost: 'repo.example.invalid', redirected: false, sourceCount: 1, signingKey: KEY_A.signingKey, noticeText: NOTICE_TEXT });
  });

  it('reports redirected true with host and requestedHost when the final host differs from the typed host', async () => {
    const { ports, core, state } = await setup();
    ports.http.route(
      (r) => r.url.host === 'typed.example.invalid',
      () => ({ status: 302, headers: { Location: [`${BASE}catalog.json`] }, body: new Uint8Array() }),
    );
    void state;
    const p = await core.repos.preview('https://typed.example.invalid/catalog.json');
    expect(p).toMatchObject({ redirected: true, host: 'repo.example.invalid', requestedHost: 'typed.example.invalid' });
  });

  it('reports warningCounts per content warning', async () => {
    const { core } = await setup(KEY_A, { warnings: ['safe', 'safe', 'mixed', 'nsfw'] });
    const p = await core.repos.preview(URL_);
    expect(p.warningCounts).toEqual({ safe: 2, mixed: 1, nsfw: 1 });
    expect(p.sourceCount).toBe(4);
  });

  it('a non-https url is rejected', async () => {
    const { core } = await setup();
    await expect(core.repos.preview('http://repo.example.invalid/main/catalog.json')).rejects.toBeInstanceOf(BadUrlError);
    await expect(core.repos.add('http://repo.example.invalid/main/catalog.json', { understood: true })).rejects.toBeInstanceOf(BadUrlError);
  });
});

describe('repos.add', () => {
  it('add without understood throws and stores nothing', async () => {
    const { ports, core } = await setup();
    const before = await snapshot(ports);
    await expect(core.repos.add(URL_, {} as { understood: true })).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(core.repos.add(URL_, { understood: false } as unknown as { understood: true })).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(await snapshot(ports)).toBe(before);
  });

  it('add pins the key of the index that preview showed even if the repository now serves another key', async () => {
    const { core, state } = await setup(KEY_A);
    await core.repos.preview(URL_);
    state.repo = repoFor(KEY_B);
    const repo = await core.repos.add(URL_, { understood: true });
    expect(repo.signingKey).toBe(KEY_A.signingKey);
  });

  it('add without a recent preview fetches and pins the fresh index', async () => {
    const { core, state } = await setup(KEY_A);
    state.repo = repoFor(KEY_B);
    expect((await core.repos.add(URL_, { understood: true })).signingKey).toBe(KEY_B.signingKey);
  });

  it('a preview older than 10 minutes is not reused', async () => {
    const { ports, core, state } = await setup(KEY_A);
    await core.repos.preview(URL_);
    await ports.clock.advance(10 * 60 * 1000 + 1);
    state.repo = repoFor(KEY_B);
    expect((await core.repos.add(URL_, { understood: true })).signingKey).toBe(KEY_B.signingKey);
  });

  it('a preview within 10 minutes is reused without another fetch', async () => {
    const { ports, core } = await setup(KEY_A);
    await core.repos.preview(URL_);
    await ports.clock.advance(9 * 60 * 1000);
    const calls = ports.http.calls.length;
    await core.repos.add(URL_, { understood: true });
    expect(ports.http.calls.length).toBe(calls);
  });

  it('add stores consented_at from ClockPort, the canonical url and the cached index', async () => {
    const { ports, core } = await setup(KEY_A, { name: 'Named' });
    const repo = await core.repos.add(URL_, { understood: true });
    const now = ports.clock.now().getTime();
    expect(repo).toMatchObject({ url: URL_, name: 'Named', consentedAt: now, addedAt: now, enabled: true, keyChanged: false, signingKey: KEY_A.signingKey });
    expect((await core.repos.list()).length).toBe(1);
    expect((await ports.files.read(`repos/${repo.id}/catalog.json`)).length).toBeGreaterThan(10);
  });

  it('add never installs a source', async () => {
    const { ports, core } = await setup();
    await core.repos.add(URL_, { understood: true });
    expect(await ports.db.query('SELECT * FROM source_pkg')).toEqual([]);
    expect(await ports.db.query('SELECT * FROM source')).toEqual([]);
    expect(ports.http.calls.every((c) => c.url.pathAndQuery.endsWith('catalog.json'))).toBe(true);
  });

  it('typed variants (spaces, HTTPS://, upper-case host, trailing dot, :443, fragment) all add the same canonical repo once', async () => {
    const { core } = await setup();
    const variants = [` ${URL_} `, 'HTTPS://repo.example.invalid/main/catalog.json', 'https://REPO.Example.Invalid/main/catalog.json', 'https://repo.example.invalid./main/catalog.json', 'https://repo.example.invalid:443/main/catalog.json', `${URL_}#top`];
    const first = await core.repos.add(variants[0] as string, { understood: true });
    for (const v of variants.slice(1)) await expect(core.repos.add(v, { understood: true })).rejects.toBeInstanceOf(RepoExistsError);
    const all = await core.repos.list();
    expect(all.map((r) => r.url)).toEqual([URL_]);
    expect(all[0]?.id).toBe(first.id);
  });

  it('a second add of the same canonical url throws RepoExistsError', async () => {
    const { core } = await setup();
    await core.repos.add(URL_, { understood: true });
    await expect(core.repos.add(URL_, { understood: true })).rejects.toBeInstanceOf(RepoExistsError);
  });

  it('two concurrent adds of one url store one row', async () => {
    const { core } = await setup();
    const results = await Promise.allSettled([core.repos.add(URL_, { understood: true }), core.repos.add(URL_, { understood: true })]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    expect((await core.repos.list()).length).toBe(1);
  });

  it('an HTML page served with status 200 as the index throws RepoIndexError and stores nothing', async () => {
    const { ports, core, state } = await setup();
    state.repo = { index: new Uint8Array(), files: { 'catalog.json': new TextEncoder().encode('<html><body>Welcome</body></html>') } };
    const before = await snapshot(ports);
    await expect(core.repos.add(URL_, { understood: true })).rejects.toBeInstanceOf(RepoIndexError);
    await expect(core.repos.preview(URL_)).rejects.toBeInstanceOf(RepoIndexError);
    expect(await snapshot(ports)).toBe(before);
  });

  it('a truncated index is rejected and stores nothing', async () => {
    const { ports, core, state } = await setup();
    const full = repoFor(KEY_A).index;
    state.repo = { index: full, files: { 'catalog.json': full.slice(0, Math.floor(full.length / 2)) } };
    const before = await snapshot(ports);
    await expect(core.repos.add(URL_, { understood: true })).rejects.toBeInstanceOf(RepoIndexError);
    expect(await snapshot(ports)).toBe(before);
  });

  it('a gzip bomb index is rejected', async () => {
    const { core, state } = await setup();
    const bomb = gzipSync(new Uint8Array(6 * 1024 * 1024));
    state.repo = { index: bomb, files: { 'catalog.json': bomb } };
    await expect(core.repos.preview(URL_)).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('a failure while caching the index leaves no repository row', async () => {
    const { ports, core } = await setup();
    const realWrite = ports.files.write.bind(ports.files);
    ports.files.write = async () => {
      throw new Error('disk full');
    };
    await expect(core.repos.add(URL_, { understood: true })).rejects.toThrow('disk full');
    ports.files.write = realWrite;
    expect(await core.repos.list()).toEqual([]);
  });
});

describe('repos.refresh and remove', () => {
  async function added(keys: KeyPair = KEY_A) {
    const s = await setup(keys, { name: 'Original' });
    const repo = await s.core.repos.add(URL_, { understood: true });
    return { ...s, repo };
  }

  it('refresh with the same key updates the name, the cache and last_refreshed_at', async () => {
    const { ports, core, state, repo } = await added();
    await ports.clock.advance(60_000);
    state.repo = repoFor(KEY_A, 'Renamed', ['safe', 'mixed']);
    expect(await core.repos.refresh(repo.id)).toBe('ok');
    const [after] = await core.repos.list();
    expect(after).toMatchObject({ name: 'Renamed', keyChanged: false, lastRefreshedAt: ports.clock.now().getTime() });
    expect(Array.from(await ports.files.read(`repos/${repo.id}/catalog.json`))).toEqual(Array.from(state.repo.index));
  });

  it('refresh with a changed key returns key-changed and leaves the saved key, name and cache unchanged', async () => {
    const { ports, core, state, repo } = await added();
    const cached = await ports.files.read(`repos/${repo.id}/catalog.json`);
    state.repo = repoFor(KEY_B, 'Hijacked');
    expect(await core.repos.refresh(repo.id)).toBe('key-changed');
    const [after] = await core.repos.list();
    expect(after).toMatchObject({ signingKey: KEY_A.signingKey, name: 'Original', keyChanged: true });
    expect(Array.from(await ports.files.read(`repos/${repo.id}/catalog.json`))).toEqual(Array.from(cached));
  });

  it('keyChanged is true on the Repo after a key-changed refresh and survives a restart', async () => {
    const { ports, core, state, repo } = await added();
    state.repo = repoFor(KEY_B);
    await core.repos.refresh(repo.id);
    const reopened: Core = await createCore(ports);
    expect((await reopened.repos.list())[0]?.keyChanged).toBe(true);
  });

  it('refresh with the original key again clears keyChanged', async () => {
    const { core, state, repo } = await added();
    state.repo = repoFor(KEY_B);
    await core.repos.refresh(repo.id);
    state.repo = repoFor(KEY_A, 'Back');
    expect(await core.repos.refresh(repo.id)).toBe('ok');
    expect((await core.repos.list())[0]).toMatchObject({ keyChanged: false, name: 'Back' });
  });

  it('a key-changed refresh records the key now being served, and it survives a restart', async () => {
    const { ports, core, state, repo } = await added();
    expect((await core.repos.list())[0]?.servedSigningKey).toBeNull();
    state.repo = repoFor(KEY_B);
    await core.repos.refresh(repo.id);
    expect((await core.repos.list())[0]?.servedSigningKey).toBe(KEY_B.signingKey);
    const reopened: Core = await createCore(ports);
    expect((await reopened.repos.list())[0]?.servedSigningKey).toBe(KEY_B.signingKey);
  });

  it('serving yet another key updates the recorded key, and the original key again clears it', async () => {
    const { core, state, repo } = await added();
    state.repo = repoFor(KEY_B);
    await core.repos.refresh(repo.id);
    state.repo = repoFor(KEY_C);
    await core.repos.refresh(repo.id);
    expect((await core.repos.list())[0]?.servedSigningKey).toBe(KEY_C.signingKey);
    state.repo = repoFor(KEY_A);
    expect(await core.repos.refresh(repo.id)).toBe('ok');
    expect((await core.repos.list())[0]).toMatchObject({ keyChanged: false, servedSigningKey: null });
  });

  it('a failed refresh (network or bad index) changes nothing', async () => {
    const { ports, core, state, repo } = await added();
    const before = await snapshot(ports);
    state.repo = { index: new Uint8Array(), files: {} };
    await expect(core.repos.refresh(repo.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    state.repo = { index: new Uint8Array(), files: { 'catalog.json': new TextEncoder().encode('nope') } };
    await expect(core.repos.refresh(repo.id)).rejects.toBeInstanceOf(RepoIndexError);
    expect(await snapshot(ports)).toBe(before);
  });

  it('refresh of an unknown id throws RepoNotFoundError', async () => {
    const { core } = await setup();
    await expect(core.repos.refresh(999)).rejects.toMatchObject({ code: 'REPO_NOT_FOUND' });
  });

  it('remove disables its installed sources, keeps their source rows and deletes the repo and its cache', async () => {
    const { ports, core, repo } = await added();
    await ports.db.exec(
      "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (7,?,'com.example.s0',1,1,?,'safe','[]','[]',?,1)",
      [repo.id, 'c'.repeat(64), KEY_A.signingKey],
    );
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (9,7,'main','S','en')");
    await core.repos.remove(repo.id);
    expect(await core.repos.list()).toEqual([]);
    expect(await ports.db.query('SELECT repo_id, enabled FROM source_pkg')).toEqual([{ repo_id: null, enabled: 0 }]);
    expect((await ports.db.query('SELECT id FROM source')).length).toBe(1);
    expect(await ports.files.list(`repos/${repo.id}`)).toEqual([]);
  });

  it('a removed repo can be added again', async () => {
    const { core, repo } = await added();
    await core.repos.remove(repo.id);
    await core.repos.add(URL_, { understood: true });
    expect((await core.repos.list()).length).toBe(1);
  });
});

// serveRepo is the shared helper other tasks use; make sure this suite and it agree on the layout.
describe('serveRepo layout', () => {
  it('serves the index where the manager looks for it', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    serveRepo(ports.http, BASE, repoFor(KEY_A, 'Via helper'));
    expect((await core.repos.preview(URL_)).name).toBe('Via helper');
  });
});
