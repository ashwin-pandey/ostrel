import { runHttpPortContract } from '@ostrel/core/testing/contracts';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError, PathEscapeError, StorageFullError, type HttpRequest } from '@ostrel/core';
import { startFixtureServer } from '@ostrel/core/testing/fixture-server';
import { bytesToBase64 } from '@ostrel/shared';
import { describe, expect, it, vi } from 'vitest';
import { createIosHttp, parseFixtureArgument, type NetPlugin, type NetRequestOptions, type NetResponseResult } from './http';

const request = (over: Partial<HttpRequest> = {}): HttpRequest => ({
  url: { scheme: 'https', host: 'repo.example.invalid', port: 443, pathAndQuery: '/a?b=1' },
  method: 'GET',
  headers: { accept: 'x' },
  timeoutMs: 5000,
  ...over,
});

const reply = (over: Partial<NetResponseResult> = {}): NetResponseResult => ({ status: 200, headers: {}, bodyBase64: '', ...over });

function fakeNet(handler: (o: NetRequestOptions) => Promise<NetResponseResult>) {
  const requests: NetRequestOptions[] = [];
  const cancelled: string[] = [];
  const net: NetPlugin = {
    request: (o) => {
      requests.push(o);
      return handler(o);
    },
    cancel: async ({ id }) => {
      cancelled.push(id);
    },
  };
  return { net, requests, cancelled };
}

const rejectWith = (code: string, message = 'boom') => Promise.reject(Object.assign(new Error(message), { code }));

describe('createIosHttp', () => {
  it('the bridge receives url components, never a url string', async () => {
    const f = fakeNet(async () => reply());
    await createIosHttp({ net: f.net, newId: () => 'id1' }).request(request());
    expect(f.requests[0]).toEqual({ id: 'id1', scheme: 'https', host: 'repo.example.invalid', port: 443, pathAndQuery: '/a?b=1', method: 'GET', headers: { accept: 'x' }, timeoutMs: 5000 });
    expect(JSON.stringify(f.requests[0])).not.toContain('https://');
    expect(f.requests[0]).not.toHaveProperty('proxy');
    expect(f.requests[0]).not.toHaveProperty('url');
  });

  it('maps BLOCKED_ADDRESS to BlockedAddressError', async () => {
    const http = createIosHttp({ net: fakeNet(() => rejectWith('BLOCKED_ADDRESS')).net });
    await expect(http.request(request())).rejects.toThrow(BlockedAddressError);
  });

  it('maps TIMEOUT to HttpTimeoutError', async () => {
    const http = createIosHttp({ net: fakeNet(() => rejectWith('TIMEOUT')).net });
    await expect(http.request(request())).rejects.toThrow(HttpTimeoutError);
  });

  it('maps BODY_TOO_LARGE to BodyTooLargeError', async () => {
    const http = createIosHttp({ net: fakeNet(() => rejectWith('BODY_TOO_LARGE')).net });
    await expect(http.request(request())).rejects.toThrow(BodyTooLargeError);
  });

  it('maps STORAGE_FULL (a saveTo write that ran out of space) to StorageFullError', async () => {
    const http = createIosHttp({ net: fakeNet(() => rejectWith('STORAGE_FULL', 'no space left on device')).net });
    await expect(http.request(request({ saveTo: 'downloads/1/2/0001.tmp' } as never))).rejects.toThrow(StorageFullError);
  });

  it('maps PATH_ESCAPE, ABORTED, BAD_URL and NETWORK', async () => {
    await expect(createIosHttp({ net: fakeNet(() => rejectWith('PATH_ESCAPE')).net }).request(request())).rejects.toThrow(PathEscapeError);
    await expect(createIosHttp({ net: fakeNet(() => rejectWith('ABORTED')).net }).request(request())).rejects.toMatchObject({ name: 'AbortError' });
    await expect(createIosHttp({ net: fakeNet(() => rejectWith('BAD_URL', 'bad address')).net }).request(request())).rejects.toThrow('bad address');
    await expect(createIosHttp({ net: fakeNet(() => rejectWith('NETWORK', 'offline')).net }).request(request())).rejects.toThrow('offline');
  });

  it('binary body roundtrips through base64 unchanged, both ways', async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const f = fakeNet(async (o) => reply({ bodyBase64: o.bodyBase64 ?? '' }));
    const res = await createIosHttp({ net: f.net }).request(request({ method: 'POST', body: all }));
    expect(f.requests[0]?.bodyBase64).toBe(bytesToBase64(all));
    expect(res.body).toEqual(all);
  });

  it('a request without a body sends no bodyBase64 and an empty response body is an empty array', async () => {
    const f = fakeNet(async () => reply());
    const res = await createIosHttp({ net: f.net }).request(request());
    expect(f.requests[0]).not.toHaveProperty('bodyBase64');
    expect(res.body).toEqual(new Uint8Array());
  });

  it('keeps several Set-Cookie values and the remote address', async () => {
    const f = fakeNet(async () => reply({ headers: { 'set-cookie': ['a=1', 'b=2'] }, remoteAddress: '93.184.216.34' }));
    const res = await createIosHttp({ net: f.net }).request(request());
    expect(res.headers['set-cookie']).toEqual(['a=1', 'b=2']);
    expect(res.remoteAddress).toBe('93.184.216.34');
  });

  it('passes saveTo through and returns the empty body the plugin sends', async () => {
    const f = fakeNet(async () => reply({ bodyBase64: '' }));
    const res = await createIosHttp({ net: f.net }).request(request({ saveTo: 'cache/images/ab' }));
    expect(f.requests[0]?.saveTo).toBe('cache/images/ab');
    expect(res.body.length).toBe(0);
  });

  it('aborting the signal calls Net.cancel and rejects', async () => {
    const f = fakeNet(() => new Promise(() => undefined));
    const http = createIosHttp({ net: f.net, newId: () => 'slow-1' });
    const ac = new AbortController();
    const pending = http.request(request(), { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.cancelled).toEqual(['slow-1']);
  });

  it('a signal that is already aborted rejects without calling the plugin', async () => {
    const f = fakeNet(async () => reply());
    const ac = new AbortController();
    ac.abort();
    await expect(createIosHttp({ net: f.net }).request(request(), { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.requests).toEqual([]);
  });

  it('after a normal answer the abort listener is gone: a late abort cancels nothing', async () => {
    const f = fakeNet(async () => reply());
    const ac = new AbortController();
    await createIosHttp({ net: f.net }).request(request(), { signal: ac.signal });
    ac.abort();
    expect(f.cancelled).toEqual([]);
  });

  it('a rejection that loses the race to an abort is not an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let fail: (e: unknown) => void = () => undefined;
    const f = fakeNet(() => new Promise((_, reject) => (fail = reject)));
    const ac = new AbortController();
    const pending = createIosHttp({ net: f.net }).request(request(), { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    fail(Object.assign(new Error('late'), { code: 'ABORTED' }));
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('forwards the cookie header set by core to the bridge untouched (security review S1-02)', async () => {
    const f = fakeNet(async () => reply());
    await createIosHttp({ net: f.net }).request(request({ headers: { cookie: 'sid=abc; theme=dark', 'x-test': 'yes' } }));
    expect(f.requests[0]?.headers).toEqual({ cookie: 'sid=abc; theme=dark', 'x-test': 'yes' });
  });

  it('unique ids by default', async () => {
    const f = fakeNet(async () => reply());
    const http = createIosHttp({ net: f.net });
    await http.request(request());
    await http.request(request());
    expect(new Set(f.requests.map((r) => r.id)).size).toBe(2);
  });
});

/** What the native RequestPolicy does to a request's headers: the ones the adapter owns are dropped, `cookie` is kept. */
function nativeHeaders(h: Record<string, string>): Record<string, string> {
  const owned = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade']);
  return Object.fromEntries(Object.entries(h).filter(([k]) => !owned.has(k.toLowerCase()) && !k.toLowerCase().startsWith('proxy-')));
}

describe('HttpPort contract on the iOS adapter (against a fake Net that speaks to the fixture server)', () => {
  // The fake plugin plays the native side: it forwards to the fixture server over real HTTP, like the device does
  // with the fixture override, so the TS adapter's mapping and base64 handling run under the shared suite.
  it('runs the shared contract', async () => {
    const server = await startFixtureServer({});
    const net: NetPlugin = {
      request: async (o) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${o.pathAndQuery}`, {
          method: o.method,
          headers: nativeHeaders(o.headers),
          body: o.bodyBase64 === undefined ? undefined : Buffer.from(o.bodyBase64, 'base64'),
          redirect: 'manual',
        });
        const headers: Record<string, string[]> = {};
        res.headers.forEach((v, k) => (headers[k] = k === 'set-cookie' ? res.headers.getSetCookie() : [v]));
        return { status: res.status, headers, bodyBase64: Buffer.from(await res.arrayBuffer()).toString('base64') };
      },
      cancel: async () => undefined,
    };
    const results: { name: string; error?: unknown }[] = [];
    const t = {
      describe: (_: string, fn: () => void) => fn(),
      it: (name: string, fn: () => Promise<void>) => {
        results.push({ name, error: fn });
      },
      expect,
    };
    // Collect the contract's tests, then run the ones a fake of this kind can honour (those that need real DNS or
    // address blocking are covered by the Swift tests and the on-device self-test).
    runHttpPortContract(async () => createIosHttp({ net }), t as never, { fixtureHostname: 'fixture.example.invalid', fixtureIp: '127.0.0.1', fixturePort: server.port });
    const honoured = ['GET returns status, headers and body', 'status codes are returned, not thrown', 'redirects are not followed by the port', 'a POST body arrives intact, binary included', 'several Set-Cookie headers stay separate values', 'the cookie header set by core is sent, while headers the adapter owns are not (security review S1-02)'];
    for (const r of results.filter((x) => honoured.includes(x.name))) await (r.error as () => Promise<void>)();
    await server.close();
    expect(results.filter((x) => honoured.includes(x.name))).toHaveLength(honoured.length);
  });
});

describe('parseFixtureArgument', () => {
  it('reads -ostrel-fixture host=ip:port', () => {
    expect(parseFixtureArgument(['app', '-ostrel-fixture', 'Fixture.Example.Invalid=192.168.1.5:8080'])).toEqual({ hostname: 'fixture.example.invalid', ip: '192.168.1.5', port: 8080 });
  });

  it('returns null when it is missing or malformed', () => {
    expect(parseFixtureArgument([])).toBeNull();
    expect(parseFixtureArgument(['-ostrel-fixture'])).toBeNull();
    for (const bad of ['x', 'h=1.2.3.4', 'h=1.2.3.4:0', 'h=1.2.3.4:70000', 'h=::1:80']) expect(parseFixtureArgument(['-ostrel-fixture', bad])).toBeNull();
  });
});

describe('createIosHttp and plain http (ITT-98 J6.1)', () => {
  it('refuses http until the native plugin supports it, and never calls the plugin', async () => {
    const f = fakeNet(() => rejectWith('TIMEOUT'));
    const http = createIosHttp({ net: f.net });
    await expect(http.request({ ...request(), url: { scheme: 'http', host: 'site.example.invalid', port: 80, pathAndQuery: '/' } })).rejects.toThrow(/plain http/);
  });
});
