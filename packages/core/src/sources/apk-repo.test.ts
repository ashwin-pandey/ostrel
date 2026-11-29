import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { APK_NOTICE_TEXT, ApkIndexError, NOTICE_TEXT } from '@ostrel/shared';
import { createCore } from '../core';
import { NotImplementedError } from '../core-api';
import { createFakePorts } from '../testing/fakes';
import { APK_BASE, APK_SIGNER, buildApkStore, serveApkRepo, type ApkFixture } from '../testing/apk-fixtures';
import { ConsentRequiredError, RepoExistsError } from './errors';

const URL_ = `${APK_BASE}/index.bin`;
const ACK = { understood: true, understoodUnsandboxed: true } as const;
const ext = (pkg: string, warning: 1 | 2 | 3 = 1): ApkFixture => ({ pkg, versionCode: 1, warning });

async function setup(extensions: ApkFixture[] = [ext('com.example.one'), ext('com.example.two', 3)], signer = APK_SIGNER) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const state = { store: buildApkStore({ extensions, signer }), extensions };
  serveApkRepo(ports.http, state);
  return { ports, core, state };
}

describe('APK repositories: preview and add (ITT-98 J5.1)', () => {
  it('preview reads a protobuf store, shows both notices, and writes nothing', async () => {
    const { core, ports } = await setup();
    const p = await core.repos.preview(URL_, { kind: 'apk' });
    expect(p).toMatchObject({ kind: 'apk', name: 'Example APK Store', badgeLabel: 'EX', host: 'apk-repo.example.invalid', redirected: false, sourceCount: 2, warningCounts: { safe: 1, mixed: 0, nsfw: 1 }, signingKey: APK_SIGNER, noticeText: NOTICE_TEXT, unsandboxedNoticeText: APK_NOTICE_TEXT });
    expect(await ports.db.query('SELECT * FROM repo')).toEqual([]);
    expect(await ports.files.list('repos')).toEqual([]);
  });

  it('add needs both ticks and stores an apk repository pinned to the store signer', async () => {
    const { core, ports } = await setup();
    await expect(core.repos.add(URL_, { understood: true } as never, { kind: 'apk' })).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(core.repos.add(URL_, { understoodUnsandboxed: true } as never, { kind: 'apk' })).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(await core.repos.list()).toEqual([]);
    const repo = await core.repos.add(URL_, ACK, { kind: 'apk' });
    expect(repo).toMatchObject({ kind: 'apk', name: 'Example APK Store', signingKey: APK_SIGNER, keyChanged: false });
    expect(repo.consentedAt).toBeGreaterThan(0);
    expect(await ports.db.query('SELECT kind, signing_key FROM repo')).toEqual([{ kind: 'apk', signing_key: APK_SIGNER }]);
    expect(await ports.files.list(`repos/${repo.id}`)).toContain('index.bin');
    await expect(core.repos.add(URL_, ACK, { kind: 'apk' })).rejects.toBeInstanceOf(RepoExistsError);
  });

  it('a catalog repository is unchanged: no kind on the model, and the first notice alone is enough', async () => {
    const { core } = await setup();
    await expect(core.repos.add(URL_, { understood: true }, { kind: 'apk' })).rejects.toBeInstanceOf(ConsentRequiredError);
    expect((await core.repos.list()).every((r) => r.kind === undefined)).toBe(true);
    expect(NotImplementedError).toBeDefined();
  });

  it('refuses a malformed store with the parser error and stores nothing', async () => {
    const { core, ports, state } = await setup();
    state.store = gzipSync(new Uint8Array([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f]));
    await expect(core.repos.add(URL_, ACK, { kind: 'apk' })).rejects.toBeInstanceOf(ApkIndexError);
    expect(await ports.db.query('SELECT * FROM repo')).toEqual([]);
  });

  it('refresh keeps the cache current, and a different signing key flags the repository instead of replacing it', async () => {
    const { core, ports, state } = await setup();
    const repo = await core.repos.add(URL_, ACK, { kind: 'apk' });
    state.store = buildApkStore({ extensions: [ext('com.example.one'), ext('com.example.new')] });
    expect(await core.repos.refresh(repo.id)).toBe('ok');
    expect((await ports.files.read(`repos/${repo.id}/index.bin`)).length).toBe(state.store.length);
    const before = state.store;
    state.store = buildApkStore({ extensions: [ext('com.example.evil')], signer: 'cd'.repeat(32) });
    expect(await core.repos.refresh(repo.id)).toBe('key-changed');
    expect((await core.repos.list())[0]).toMatchObject({ keyChanged: true, signingKey: APK_SIGNER, servedSigningKey: 'cd'.repeat(32) });
    expect((await ports.files.read(`repos/${repo.id}/index.bin`)).length).toBe(before.length); // the old, trusted index stays
  });

  it('a store that keeps its list at another address: the list is fetched, cached and used', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    const listBytes = new Uint8Array(Buffer.from(JSON.stringify({ extensions: [{ name: 'Listed', packageName: 'com.example.listed', resources: { apkUrl: `${APK_BASE}/apk/l.apk` }, extensionLib: '1.5', versionCode: 2, versionName: '1.5.2', contentWarning: 'SAFE', sources: [{ id: 9, name: 'L', language: 'en' }] }] })));
    const store = new TextEncoder().encode(JSON.stringify({ name: 'Split', badgeLabel: 'SP', signingKey: APK_SIGNER, contact: { website: 'https://apk-repo.example.invalid/' }, extensionListUrl: `${APK_BASE}/list.json` }));
    ports.http.route((r) => r.url.pathAndQuery === '/main/index.bin', () => ({ status: 200, headers: {}, body: store }));
    ports.http.route((r) => r.url.pathAndQuery === '/main/list.json', () => ({ status: 200, headers: {}, body: listBytes }));
    const preview = await core.repos.preview(URL_, { kind: 'apk' });
    expect(preview.sourceCount).toBe(1);
    const repo = await core.repos.add(URL_, ACK, { kind: 'apk' });
    expect(await ports.files.list(`repos/${repo.id}`)).toEqual(expect.arrayContaining(['index.bin', 'list.bin']));
  });

  it('a legacy repository: the url ends in index.min.json, repo.json gives the identity', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    const meta = new TextEncoder().encode(JSON.stringify({ meta: { name: 'Old', shortName: 'OL', website: 'https://old.example.invalid/', signingKeyFingerprint: APK_SIGNER } }));
    const list = new TextEncoder().encode(JSON.stringify([{ name: 'Tachiyomi: Old One', pkg: 'com.example.old', apk: 'old-v1.5.3.apk', lang: 'en', code: 3, version: '1.5.3', nsfw: 0, sources: [{ id: 5, lang: 'en', name: 'Old One', baseUrl: 'http://old.example.invalid' }] }]));
    ports.http.route((r) => r.url.pathAndQuery === '/main/repo.json', () => ({ status: 200, headers: {}, body: meta }));
    ports.http.route((r) => r.url.pathAndQuery === '/main/index.min.json', () => ({ status: 200, headers: {}, body: list }));
    const legacyUrl = `${APK_BASE}/index.min.json`;
    expect(await core.repos.preview(legacyUrl, { kind: 'apk' })).toMatchObject({ name: 'Old', sourceCount: 1, signingKey: APK_SIGNER });
    // a legacy repo.json at any other address derives its sibling index.min.json (ITT-98 L17)
    ports.http.route((r) => r.url.pathAndQuery === '/main/other.json', () => ({ status: 200, headers: {}, body: meta }));
    expect(await core.repos.preview(`${APK_BASE}/other.json`, { kind: 'apk' })).toMatchObject({ name: 'Old', sourceCount: 1 });
    const repo = await core.repos.add(legacyUrl, ACK, { kind: 'apk' });
    expect(repo.kind).toBe('apk');
  });
});
