import { describe, expect, it } from 'vitest';
import * as ed from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { unzipSync } from 'fflate';
import { base64ToBytes, parseRepoIndex, signedMessage } from '@ostrel/shared';
import { createFakeHttp } from './fake-http';
import { buildPackage, buildRepo, buildZip, bundleSource, makeKeyPair, serveRepo, signPackage } from './fixtures';
import { startFixtureServer } from './fixture-server';
import { fileURLToPath } from 'node:url';

const MANIFEST = {
  id: 'com.example.one',
  name: 'One',
  version: 2,
  sdk: 1,
  contentWarning: 'safe',
  domains: ['fixture.example.invalid'],
  permissions: ['net'],
  sources: [{ key: 'main', name: 'One', lang: 'en' }],
};

function declaredSizes(zip: Uint8Array): { local: number[]; central: number[] } {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const local: number[] = [];
  const central: number[] = [];
  let o = 0;
  while (v.getUint32(o, true) === 0x04034b50) {
    local.push(v.getUint32(o + 22, true));
    o += 30 + v.getUint16(o + 26, true) + v.getUint16(o + 28, true) + v.getUint32(o + 18, true);
  }
  while (v.getUint32(o, true) === 0x02014b50) {
    central.push(v.getUint32(o + 24, true));
    o += 46 + v.getUint16(o + 28, true) + v.getUint16(o + 30, true) + v.getUint16(o + 32, true);
  }
  return { local, central };
}

describe('makeKeyPair', () => {
  it('is deterministic for a seed and its signingKey is the fingerprint of the public key', () => {
    const a = makeKeyPair(new Uint8Array(32).fill(7));
    const b = makeKeyPair(new Uint8Array(32).fill(7));
    expect(a.publicKeyB64).toBe(b.publicKeyB64);
    expect(a.signingKey).toBe(bytesToHex(sha256(a.publicKey)));
    expect(makeKeyPair().publicKeyB64).not.toBe(a.publicKeyB64);
  });
});

describe('buildZip', () => {
  it('is deterministic (same bytes twice)', () => {
    const files = { 'manifest.json': '{}', 'index.js': 'x'.repeat(500) };
    expect(Array.from(buildZip(files))).toEqual(Array.from(buildZip({ 'index.js': files['index.js'], 'manifest.json': '{}' })));
  });

  it('round-trips its files', () => {
    const out = unzipSync(buildZip({ 'a.txt': 'hello', 'b.bin': new Uint8Array([1, 2, 3]) }));
    expect(new TextDecoder().decode(out['a.txt'])).toBe('hello');
    expect(Array.from(out['b.bin'] as Uint8Array)).toEqual([1, 2, 3]);
  });

  it('lieAboutSize writes a smaller declared size than the real one', () => {
    const real = 100_000;
    const honest = declaredSizes(buildZip({ 'index.js': 'a'.repeat(real) }));
    expect(honest.local).toEqual([real]);
    expect(honest.central).toEqual([real]);
    const lying = declaredSizes(buildZip({ 'index.js': 'a'.repeat(real) }, { lieAboutSize: 10 }));
    expect(lying.local).toEqual([10]);
    expect(lying.central).toEqual([10]);
  });
});

describe('buildPackage', () => {
  it('sha256 equals sha256 of the zip bytes', () => {
    const p = buildPackage({ manifest: MANIFEST, code: 'var __ostrel = {};' });
    expect(p.sha256).toBe(bytesToHex(sha256(p.zip)));
    const files = unzipSync(p.zip);
    expect(Object.keys(files).sort()).toEqual(['index.js', 'manifest.json']);
  });

  it('includes icon.png when given', () => {
    const p = buildPackage({ manifest: MANIFEST, code: '', icon: new Uint8Array([137, 80]) });
    expect(Object.keys(unzipSync(p.zip)).sort()).toEqual(['icon.png', 'index.js', 'manifest.json']);
  });
});

describe('signPackage and buildRepo', () => {
  it('signPackage signs the signed message', async () => {
    const keys = makeKeyPair(new Uint8Array(32).fill(1));
    const sig = signPackage(keys.privateKey, 'com.example.one', 2, 'ab'.repeat(32));
    expect(await ed.verifyAsync(base64ToBytes(sig), signedMessage('com.example.one', 2, 'ab'.repeat(32)), keys.publicKey)).toBe(true);
  });

  it('buildRepo output parses with parseRepoIndex and the signatures verify with @noble/ed25519', async () => {
    const keys = makeKeyPair();
    const one = buildPackage({ manifest: MANIFEST, code: 'var __ostrel = {};' });
    const two = buildPackage({ manifest: { ...MANIFEST, id: 'com.example.two', version: 5 }, code: 'var __ostrel = {};' });
    const repo = buildRepo({ name: 'Fixture repo', keys, packages: [one, two], hosts: ['cdn.example.invalid'] });
    const index = parseRepoIndex(repo.index);
    expect(index.signingKey).toBe(keys.signingKey);
    expect(index.hosts).toEqual(['cdn.example.invalid']);
    expect(index.sources.map((s) => s.id)).toEqual(['com.example.one', 'com.example.two']);
    for (const s of index.sources) {
      const msg = signedMessage(s.id, s.version, s.sha256);
      expect(await ed.verifyAsync(base64ToBytes(s.signature), msg, keys.publicKey)).toBe(true);
      expect(Object.keys(repo.files)).toContain(s.package);
    }
    expect(repo.files['catalog.json']).toEqual(repo.index);
  });

  it('gzip repo parses', () => {
    const keys = makeKeyPair();
    const repo = buildRepo({ name: 'Zipped', keys, packages: [buildPackage({ manifest: MANIFEST, code: '' })], gzip: true });
    expect(repo.index[0]).toBe(0x1f);
    expect(Object.keys(repo.files)).toContain('catalog.json.gz');
    expect(parseRepoIndex(repo.index).name).toBe('Zipped');
  });

  it('mutateEntry lets a test corrupt an index entry', () => {
    const keys = makeKeyPair();
    const repo = buildRepo({
      name: 'R',
      keys,
      packages: [buildPackage({ manifest: MANIFEST, code: '' })],
      mutateEntry: (e) => ({ ...e, sha256: '0'.repeat(64) }),
    });
    expect(parseRepoIndex(repo.index).sources[0]?.sha256).toBe('0'.repeat(64));
  });
});

describe('serveRepo', () => {
  it('registers fake routes for the index and the packages under the base url', async () => {
    const keys = makeKeyPair();
    const pkg = buildPackage({ manifest: MANIFEST, code: '' });
    const repo = buildRepo({ name: 'R', keys, packages: [pkg] });
    const http = createFakeHttp();
    serveRepo(http, 'https://fixture.example.invalid/repo/', repo);
    const get = (pathAndQuery: string) =>
      http.request({ url: { scheme: 'https', host: 'fixture.example.invalid', port: 443, pathAndQuery }, method: 'GET', headers: {}, timeoutMs: 1000 });
    const idx = await get('/repo/catalog.json');
    expect(idx.status).toBe(200);
    expect(Array.from(idx.body)).toEqual(Array.from(repo.index));
    const entry = parseRepoIndex(repo.index).sources[0]!;
    expect(Array.from((await get(`/repo/${entry.package}`)).body)).toEqual(Array.from(pkg.zip));
  });
});

describe('bundleSource', () => {
  it('turns a TS source with an export default into an iife that defines __ostrel.default', async () => {
    const entry = fileURLToPath(new URL('./testdata/tiny-source.ts', import.meta.url));
    const code = await bundleSource(entry);
    const ns = new Function(`${code}\nreturn __ostrel;`)() as { default: { hello(): string } };
    expect(ns.default.hello()).toBe('hi');
  });
});

describe('fixture server', () => {
  it('/big returns the requested byte count', async () => {
    const s = await startFixtureServer({});
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/big?bytes=12345`);
      expect((await r.arrayBuffer()).byteLength).toBe(12345);
      expect(s.requests.at(-1)?.path).toBe('/big?bytes=12345');
    } finally {
      await s.close();
    }
  });

  it('/redirect returns 302 with Location', async () => {
    const s = await startFixtureServer({});
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/redirect?to=${encodeURIComponent('https://x.example.invalid/a')}`, { redirect: 'manual' });
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe('https://x.example.invalid/a');
    } finally {
      await s.close();
    }
  });

  it('/echo-body returns the posted bytes and /cookies sets two cookies', async () => {
    const s = await startFixtureServer({});
    try {
      const echoed = await fetch(`http://127.0.0.1:${s.port}/echo-body`, { method: 'POST', body: new Uint8Array([0, 1, 2, 255]) });
      expect(Array.from(new Uint8Array(await echoed.arrayBuffer()))).toEqual([0, 1, 2, 255]);
      const c = await fetch(`http://127.0.0.1:${s.port}/cookies`);
      expect(c.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/x']);
    } finally {
      await s.close();
    }
  });

  it('/echo returns request headers, /status sets the code, /slow waits, custom routes win', async () => {
    const s = await startFixtureServer({ '/custom': () => ({ status: 201, body: 'made' }) });
    try {
      const echo = (await (await fetch(`http://127.0.0.1:${s.port}/echo`, { headers: { 'x-probe': 'yes' } })).json()) as Record<string, string>;
      expect(echo['x-probe']).toBe('yes');
      expect((await fetch(`http://127.0.0.1:${s.port}/status?code=418`)).status).toBe(418);
      const t0 = Date.now();
      await fetch(`http://127.0.0.1:${s.port}/slow?ms=120`);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
      const c = await fetch(`http://127.0.0.1:${s.port}/custom`);
      expect([c.status, await c.text()]).toEqual([201, 'made']);
    } finally {
      await s.close();
    }
  });
});

describe('bundleSource esm', () => {
  it('format esm keeps the default export as an ES module export', async () => {
    const entry = fileURLToPath(new URL('./testdata/tiny-source.ts', import.meta.url));
    const code = await bundleSource(entry, { format: 'esm' });
    expect(code).toMatch(/export\s*\{[^}]*as default/);
    expect(code).not.toContain('__ostrel');
  });
});
