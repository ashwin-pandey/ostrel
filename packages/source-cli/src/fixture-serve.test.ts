import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRepoIndex } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { fixtureServe } from './fixture-serve';
import { buildIndex } from './index-build';
import { keygen } from './keygen';
import { newSource } from './new';
import { tmp } from './testhelp';

async function served() {
  const base = tmp();
  newSource(join(base, 'packages', 'one'), 'com.example.one');
  keygen(join(base, 'k'));
  await buildIndex({ packagesDir: join(base, 'packages'), keyFile: join(base, 'k'), outDir: join(base, 'repo'), name: 'S' });
  const server = await fixtureServe({ repoDir: join(base, 'repo'), port: 0 });
  return { base, server, url: `http://127.0.0.1:${server.port}` };
}

describe('fixtureServe', () => {
  it('serves the catalog and the packages byte for byte', async () => {
    const { base, server, url } = await served();
    try {
      const res = await fetch(`${url}/catalog.json`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/json');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(bytes).equals(readFileSync(join(base, 'repo', 'catalog.json')))).toBe(true);
      const index = parseRepoIndex(bytes);
      const zip = await fetch(`${url}/${index.sources[0]?.package}`);
      expect(zip.status).toBe(200);
      expect(zip.headers.get('content-type')).toBe('application/zip');
    } finally {
      await server.close();
    }
  }, 30_000);

  it('serves a png for anything under /site/ and 404s the rest', async () => {
    const { server, url } = await served();
    try {
      const img = await fetch(`${url}/site/covers/one.jpg`);
      expect(img.headers.get('content-type')).toBe('image/png');
      expect((await img.arrayBuffer()).byteLength).toBeGreaterThan(20);
      expect((await fetch(`${url}/nope.json`)).status).toBe(404);
    } finally {
      await server.close();
    }
  }, 30_000);

  it('never serves a file outside the repository directory', async () => {
    const { server, url, base } = await served();
    try {
      const raw = await new Promise<string>((resolve, reject) => {
        import('node:net').then(({ connect }) => {
          const s = connect(server.port, '127.0.0.1', () => s.write(`GET /..%2Fk HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
          let data = '';
          s.on('data', (c) => (data += c));
          s.on('end', () => resolve(data));
          s.on('error', reject);
        }, reject);
      });
      expect(raw.startsWith('HTTP/1.1 404')).toBe(true);
      expect(readFileSync(join(base, 'k')).length).toBe(32); // the key exists next to the repo, and was not served
      expect((await fetch(`${url}/catalog.json`, { method: 'POST' })).status).toBe(405);
    } finally {
      await server.close();
    }
  }, 30_000);
});
