import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError, type HttpRequest } from '@ostrel/core';
import { runHttpPortContract, type TestApi } from '@ostrel/core/testing/contracts';
import { startFixtureServer } from '@ostrel/core/testing/fixture-server';
import { createNodeHttp } from './http-port';

const server = await startFixtureServer({});
const saveRoot = await mkdtemp(join(tmpdir(), 'ostrel-http-'));
afterAll(async () => {
  await server.close();
  await rm(saveRoot, { recursive: true, force: true });
});

const env = { fixtureHostname: 'fixture.example.invalid', fixtureIp: '127.0.0.1', fixturePort: server.port };
const t = { describe, it, expect } as unknown as TestApi;

// The shared contract, against the Node adapter with the fixture override.
runHttpPortContract(async ({ fixture }) => createNodeHttp({ fixtureOverride: fixture, saveRoot }), t, env);

const req = (pathAndQuery: string, over: Partial<HttpRequest> = {}): HttpRequest => ({
  url: { scheme: 'https', host: env.fixtureHostname, port: 443, pathAndQuery },
  method: 'GET',
  headers: {},
  timeoutMs: 5000,
  ...over,
});
const fixtureHttp = (o: Parameters<typeof createNodeHttp>[0] = {}) => createNodeHttp({ fixtureOverride: { hostname: env.fixtureHostname, ip: env.fixtureIp, port: env.fixturePort }, saveRoot, ...o });

describe('createNodeHttp (Node specifics)', () => {
  it('saveTo writes the file under saveRoot and returns an empty body', async () => {
    const res = await fixtureHttp().request(req('/big?bytes=2048', { saveTo: 'images/one.bin' }));
    expect(res.body.length).toBe(0);
    const saved = await readFile(join(saveRoot, 'images/one.bin'));
    expect(saved.length).toBe(2048);
    expect((await readdir(join(saveRoot, 'images'))).filter((n) => n.endsWith('.part'))).toEqual([]);
  });

  it('saveTo outside saveRoot is rejected and nothing is written', async () => {
    for (const bad of ['../escape.bin', '/etc/escape.bin', 'a/../../escape.bin']) {
      await expect(fixtureHttp().request(req('/big?bytes=10', { saveTo: bad })), bad).rejects.toThrow();
    }
    expect(await readdir(tmpdir()).then((n) => n.includes('escape.bin'))).toBe(false);
  });

  it('saveTo without a saveRoot is refused', async () => {
    await expect(createNodeHttp({ fixtureOverride: { hostname: env.fixtureHostname, ip: env.fixtureIp, port: env.fixturePort } }).request(req('/big?bytes=10', { saveTo: 'x.bin' }))).rejects.toThrow();
  });

  it('a saved file larger than the cap is deleted and rejected', async () => {
    await expect(fixtureHttp({ maxSaveBytes: 100 }).request(req('/big?bytes=5000', { saveTo: 'capped.bin', timeoutMs: 5000 }))).rejects.toBeInstanceOf(BodyTooLargeError);
    await expect(readFile(join(saveRoot, 'capped.bin'))).rejects.toThrow();
    expect((await readdir(saveRoot)).filter((n) => n.includes('capped'))).toEqual([]);
  });

  it('maxBodyBytes is configurable', async () => {
    await expect(fixtureHttp({ maxBodyBytes: 100 }).request(req('/big?bytes=101'))).rejects.toBeInstanceOf(BodyTooLargeError);
    expect((await fixtureHttp({ maxBodyBytes: 100 }).request(req('/big?bytes=100'))).body.length).toBe(100);
  });

  it('decodes gzip, and a compression bomb is cut at the body cap', async () => {
    const gz = await startFixtureServer({
      '/gz': () => ({ headers: { 'content-encoding': 'gzip' }, body: gzipSync(Buffer.from('hello gzip')) }),
      '/bomb': () => ({ headers: { 'content-encoding': 'gzip' }, body: gzipSync(Buffer.alloc(5 * 1024 * 1024)) }),
    });
    try {
      const http = createNodeHttp({ fixtureOverride: { hostname: env.fixtureHostname, ip: env.fixtureIp, port: gz.port }, maxBodyBytes: 1024 * 1024 });
      const res = await http.request(req('/gz'));
      expect(new TextDecoder().decode(res.body)).toBe('hello gzip');
      expect(Object.keys(res.headers).includes('content-encoding')).toBe(false);
      await expect(http.request(req('/bomb'))).rejects.toBeInstanceOf(BodyTooLargeError);
    } finally {
      await gz.close();
    }
  });

  it('a server that stalls without sending a response is a timeout, not a hang', async () => {
    const hang = createServer(() => undefined);
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const port = (hang.address() as { port: number }).port;
    try {
      const http = createNodeHttp({ fixtureOverride: { hostname: env.fixtureHostname, ip: '127.0.0.1', port } });
      await expect(http.request(req('/', { timeoutMs: 150 }))).rejects.toBeInstanceOf(HttpTimeoutError);
    } finally {
      hang.closeAllConnections();
      hang.close();
    }
  });

  it('a stub resolver is used for hosts that are not the fixture, and nothing is sent to a blocked address', async () => {
    let resolved = 0;
    const http = createNodeHttp({
      resolve: async () => {
        resolved++;
        return ['10.1.2.3'];
      },
    });
    await expect(http.request(req('/echo', { url: { scheme: 'https', host: 'public.example.invalid', port: 443, pathAndQuery: '/echo' } }))).rejects.toBeInstanceOf(BlockedAddressError);
    expect(resolved).toBe(1);
  });

  it('the override matches the exact hostname only', async () => {
    const http = fixtureHttp({ resolve: async () => ['127.0.0.1'] });
    await expect(http.request(req('/echo', { url: { scheme: 'https', host: 'other.example.invalid', port: 443, pathAndQuery: '/echo' } }))).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(http.request(req('/echo', { url: { scheme: 'https', host: 'xfixture.example.invalid', port: 443, pathAndQuery: '/echo' } }))).rejects.toBeInstanceOf(BlockedAddressError);
  });
});
