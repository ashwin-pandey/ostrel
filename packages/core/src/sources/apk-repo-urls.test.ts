import { describe, expect, it } from 'vitest';
import { ApkIndexError } from '@ostrel/shared';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { APK_SIGNER, buildApkStore } from '../testing/apk-fixtures';
import { RepoExistsError, RepoFetchError } from './errors';
import { BadUrlError } from './errors';

const H = 'https://apk-repo.example.invalid';
const ACK = { understood: true, understoodUnsandboxed: true } as const;
const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const META = enc({ meta: { name: 'Old Store', shortName: 'OS', website: 'https://old.example.invalid/', signingKeyFingerprint: APK_SIGNER } });
const LIST = enc([{ name: 'Tachiyomi: Old One', pkg: 'com.example.old', apk: 'old-v1.5.3.apk', lang: 'en', code: 3, version: '1.5.3', nsfw: 0, sources: [{ id: 5, lang: 'en', name: 'Old One', baseUrl: 'http://old.example.invalid' }] }]);
const status = (code: number) => ({ status: code, headers: {}, body: new Uint8Array() });
const ok = (body: Uint8Array) => ({ status: 200, headers: {}, body });

/** A server with the given files: path to bytes. Everything else is 404. */
async function setup(files: Record<string, Uint8Array>) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const asked: string[] = [];
  ports.http.route(() => true, (r) => {
    asked.push(r.url.pathAndQuery);
    const body = files[r.url.pathAndQuery];
    return body ? ok(body) : status(404);
  });
  return { ports, core, asked };
}
const LEGACY = { '/main/repo.json': META, '/main/index.min.json': LIST, '/main/index.json': LIST };

describe('every spelling of a legacy repository address reaches the same repository (ITT-98 L17)', () => {
  for (const spelling of ['/main', '/main/', '/main/repo.json', '/main/index.json', '/main/index.min.json']) {
    it(`${spelling}`, async () => {
      const { core } = await setup(LEGACY);
      const preview = await core.repos.preview(`${H}${spelling}`, { kind: 'apk' });
      expect(preview).toMatchObject({ name: 'Old Store', sourceCount: 1, signingKey: APK_SIGNER, kind: 'apk' });
      const repo = await core.repos.add(`${H}${spelling}`, ACK, { kind: 'apk' });
      expect(repo.url).toBe(`${H}/main/index.min.json`); // canonical, whatever was typed
    });
  }

  it('the same repository typed another way is already there', async () => {
    const { core } = await setup(LEGACY);
    await core.repos.add(`${H}/main/`, ACK, { kind: 'apk' });
    await expect(core.repos.add(`${H}/main/repo.json`, ACK, { kind: 'apk' })).rejects.toBeInstanceOf(RepoExistsError);
    await expect(core.repos.add(`${H}/main/index.min.json`, ACK, { kind: 'apk' })).rejects.toBeInstanceOf(RepoExistsError);
  });

  it('a legacy repo.json at any address gives its sibling index.min.json', async () => {
    const { core } = await setup({ '/x/custom.json': META, '/x/index.min.json': LIST });
    const repo = await core.repos.add(`${H}/x/custom.json`, ACK, { kind: 'apk' });
    expect(repo.url).toBe(`${H}/x/index.min.json`);
  });

  it('a query string or fragment on the typed address does not matter', async () => {
    const { core } = await setup(LEGACY);
    expect((await core.repos.preview(`${H}/main/repo.json?x=1#top`, { kind: 'apk' })).name).toBe('Old Store');
  });

  it('the cached copy works after adding: refresh and the install list read it back', async () => {
    const { core } = await setup(LEGACY);
    const repo = await core.repos.add(`${H}/main`, ACK, { kind: 'apk' });
    expect(await core.repos.refresh(repo.id)).toBe('ok');
    expect(await core.sources.available(repo.id)).toMatchObject([{ pkgId: 'com.example.old', name: 'Old One' }]);
  });
});

describe('a new-style store is still accepted where it is typed (ITT-98 L17)', () => {
  const store = buildApkStore({ extensions: [{ pkg: 'com.example.one', versionCode: 1 }], gzip: false });
  const jsonStore = enc({ name: 'Json Store', badgeLabel: 'JS', signingKey: APK_SIGNER, contact: { website: 'https://j.example.invalid/' }, extensionList: { extensions: [] } });

  it('a protobuf store at any file name', async () => {
    const { core } = await setup({ '/new/store.bin': store });
    expect((await core.repos.add(`${H}/new/store.bin`, ACK, { kind: 'apk' })).url).toBe(`${H}/new/store.bin`);
  });

  it('a JSON store typed as index.json, and a directory that only has an index.json', async () => {
    const { core } = await setup({ '/new/index.json': jsonStore });
    expect((await core.repos.preview(`${H}/new/index.json`, { kind: 'apk' })).name).toBe('Json Store');
    const repo = await core.repos.add(`${H}/new/`, ACK, { kind: 'apk' });
    expect(repo.url).toBe(`${H}/new/index.json`);
  });
});

describe('failures say what is wrong in plain words (ITT-98 L17)', () => {
  it('nothing at the address: a plain not-found message, the technical text stays in message', async () => {
    const { core } = await setup({});
    const e = await core.repos.preview(`${H}/nope/`, { kind: 'apk' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RepoFetchError);
    expect((e as RepoFetchError).userMessage).toBe('Nothing was found at this address. Try the address that ends in index.min.json.');
    expect((e as RepoFetchError).message).toMatch(/not found/);
  });

  it('a legacy repo.json whose index is missing', async () => {
    const { core } = await setup({ '/main/repo.json': META });
    const e = await core.repos.preview(`${H}/main/repo.json`, { kind: 'apk' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RepoFetchError);
  });

  it('a document that is not a repository index', async () => {
    const { core } = await setup({ '/p/page.html': new TextEncoder().encode('<html>hello</html>') });
    const e = await core.repos.preview(`${H}/p/page.html`, { kind: 'apk' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApkIndexError);
    expect((e as ApkIndexError).userMessage).toBe('This address is not a repository index. Try the address that ends in index.min.json.');
  });

  it('every code has a short plain message and none shows a technical word', () => {
    const codes = ['NOT_FOUND', 'HTTP_STATUS', 'NETWORK', 'TOO_MANY_REDIRECTS', 'DOWNGRADE'] as const;
    for (const c of codes) {
      const m = new RepoFetchError(c, 'technical detail 502 x').userMessage;
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toMatch(/technical|502|ENOTFOUND|\bHTTP\b/);
    }
    for (const c of ['INVALID', 'TOO_LARGE', 'BAD_KEY'] as const) expect(new ApkIndexError(c, 'bad varint').userMessage.length).toBeGreaterThan(10);
    expect(new BadUrlError('not a valid https address: backslash').userMessage).toBe('This is not a valid https address.');
  });
});
