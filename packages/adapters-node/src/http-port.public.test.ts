import { describe, expect, it } from 'vitest';
import { BlockedAddressError, type HttpRequest } from '@ostrel/core';
import { startFixtureServer } from '@ostrel/core/testing/fixture-server';
import { createNodeHttp } from './http-port';

const server = await startFixtureServer({});
const plain = (host: string): HttpRequest => ({ url: { scheme: 'http', host, port: 80, pathAndQuery: '/ping' }, method: 'GET', headers: {}, timeoutMs: 5000 });

describe('createNodeHttp: plain http on port 80 (ITT-98 J6.1)', () => {
  it('connects over http on port 80 to a public address', async () => {
    const http = createNodeHttp({ fixtureOverride: { hostname: 'plain.example.invalid', ip: '127.0.0.1', port: server.port } });
    const res = await http.request(plain('plain.example.invalid'));
    expect(res.status).toBeGreaterThanOrEqual(200);
  });
  it('still blocks private addresses on http', async () => {
    const http = createNodeHttp({ resolve: async () => ['127.0.0.1'] });
    await expect(http.request(plain('private.example.invalid'))).rejects.toBeInstanceOf(BlockedAddressError);
  });
  it('refuses other ports and mixed scheme and port', async () => {
    const http = createNodeHttp({ resolve: async () => ['93.184.216.34'] });
    await expect(http.request({ ...plain('x.example.invalid'), url: { scheme: 'http', host: 'x.example.invalid', port: 8080, pathAndQuery: '/' } })).rejects.toThrow();
    await expect(http.request({ ...plain('x.example.invalid'), url: { scheme: 'https', host: 'x.example.invalid', port: 80, pathAndQuery: '/' } })).rejects.toThrow();
  });
});
