import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ed from '@noble/ed25519';
import { createCore } from '@ostrel/core';
import { createFakePorts } from '@ostrel/core/testing';
import { base64ToBytes, parseRepoIndex, signedMessage } from '@ostrel/shared';
import { createRunner } from '@ostrel/source-runtime';
import { spawnNodeWorker } from '@ostrel/source-runtime/src/testing/node-worker';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildIndex } from './index-build';
import { keygen } from './keygen';
import { newSource } from './new';
import { tmp } from './testhelp';

const exampleDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../source-sdk/examples/example-source');

/** packagesDir holding the SDK example and a scaffolded source, plus a key file and an output directory. */
function workspace() {
  const base = tmp();
  const packagesDir = join(base, 'packages');
  mkdirSync(packagesDir);
  cpSync(exampleDir, join(packagesDir, 'example-source'), { recursive: true });
  newSource(join(packagesDir, 'scaffold'), 'com.example.scaffold');
  const keyFile = join(base, 'repo.key');
  const key = keygen(keyFile);
  return { packagesDir, keyFile, key, outDir: join(base, 'out') };
}

describe('buildIndex', () => {
  it('builds a catalog that parseRepoIndex accepts and whose signatures verify', async () => {
    const w = workspace();
    const res = await buildIndex({ packagesDir: w.packagesDir, keyFile: w.keyFile, outDir: w.outDir, name: 'Test Repo' });
    expect(res.catalog).toBe('catalog.json');
    const index = parseRepoIndex(new Uint8Array(readFileSync(join(w.outDir, 'catalog.json'))));
    expect(index.name).toBe('Test Repo');
    expect(index.signingKey).toBe(w.key.signingKey);
    expect(index.sources.map((s) => s.id).sort()).toEqual(['com.example.mysource', 'com.example.scaffold']);
    for (const entry of index.sources) {
      const zip = new Uint8Array(readFileSync(join(w.outDir, entry.package)));
      expect(createHash('sha256').update(zip).digest('hex')).toBe(entry.sha256);
      expect(ed.verify(base64ToBytes(entry.signature), signedMessage(entry.id, entry.version, entry.sha256), base64ToBytes(index.publicKey))).toBe(true);
    }
  }, 30_000);

  it('writes catalog.json.gz when gzip is set, and it still parses', async () => {
    const w = workspace();
    const res = await buildIndex({ packagesDir: w.packagesDir, keyFile: w.keyFile, outDir: w.outDir, name: 'Gz', gzip: true });
    expect(res.catalog).toBe('catalog.json.gz');
    expect(existsSync(join(w.outDir, 'catalog.json'))).toBe(false);
    const bytes = new Uint8Array(readFileSync(join(w.outDir, 'catalog.json.gz')));
    expect(parseRepoIndex(bytes).sources).toHaveLength(2);
    expect(JSON.parse(new TextDecoder().decode(gunzipSync(bytes))).name).toBe('Gz');
  }, 30_000);

  it('is reproducible: the same sources and key give the same packages', async () => {
    const w = workspace();
    await buildIndex({ packagesDir: w.packagesDir, keyFile: w.keyFile, outDir: join(w.outDir, 'a'), name: 'R' });
    await buildIndex({ packagesDir: w.packagesDir, keyFile: w.keyFile, outDir: join(w.outDir, 'b'), name: 'R' });
    for (const f of ['catalog.json', 'pkg/com.example.mysource-1.zip']) {
      expect(readFileSync(join(w.outDir, 'a', f)).equals(readFileSync(join(w.outDir, 'b', f)))).toBe(true);
    }
  }, 30_000);

  it('rejects an empty packages directory and a bad key file', async () => {
    const w = workspace();
    const empty = join(dirname(w.outDir), 'empty');
    mkdirSync(empty);
    await expect(buildIndex({ packagesDir: empty, keyFile: w.keyFile, outDir: w.outDir, name: 'R' })).rejects.toThrow(/no source directories/);
    await expect(buildIndex({ packagesDir: w.packagesDir, keyFile: join(dirname(w.outDir), 'nope'), outDir: w.outDir, name: 'R' })).rejects.toThrow(/cannot read the key file/);
  });
});

describe('a catalog built by the CLI, end to end on fake ports', () => {
  it('is added through preview and add, installs, and the installed source runs in the sandbox', async () => {
    const w = workspace();
    await buildIndex({ packagesDir: w.packagesDir, keyFile: w.keyFile, outDir: w.outDir, name: 'CLI Repo' });

    const ports = createFakePorts();
    const core = await createCore(ports);
    ports.http.route(
      (r) => r.url.host === 'repo.example.invalid',
      (r) => {
        const rel = r.url.pathAndQuery.replace(/^\/cli\//, '');
        const file = join(w.outDir, rel);
        return existsSync(file) && r.url.pathAndQuery.startsWith('/cli/') ? { status: 200, headers: {}, body: new Uint8Array(readFileSync(file)) } : { status: 404, headers: {}, body: new Uint8Array() };
      },
    );

    const url = 'https://repo.example.invalid/cli/catalog.json';
    const preview = await core.repos.preview(url);
    expect(preview).toMatchObject({ name: 'CLI Repo', sourceCount: 2, signingKey: w.key.signingKey });
    const repo = await core.repos.add(url, { understood: true });

    const pkg = await core.sources.install(await core.sources.planInstall(repo.id, 'com.example.mysource'), true);
    expect(pkg).toMatchObject({ pkgId: 'com.example.mysource', version: 1 });

    const code = new TextDecoder().decode(await ports.files.read(`sources/${w.key.signingKey}/com.example.mysource/1/index.js`));
    const runner = createRunner(() => spawnNodeWorker(), { watchdogMs: 15_000 });
    try {
      const page = (await runner.call({ code, method: 'getPopular', args: [1], host: {} })) as { items: { title: string }[] };
      expect(page.items.map((i) => i.title)).toEqual(['Series One', 'Series Two']);
    } finally {
      runner.dispose();
    }
  }, 60_000);
});
