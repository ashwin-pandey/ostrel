import { describe, expect, it } from 'vitest';
import type { Permission } from '@ostrel/shared';
import { createCore } from '../core';
import { BlockedAddressError, type HttpPort, type HttpRequest, type HttpResponse, type Ports } from '../ports';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { createCallBudget, type CallBudget } from './budget';
import { GatewayError } from './errors';
import { createGateway, type Gateway } from './gateway';

const ok = (body = 'ok', headers: Record<string, string[]> = {}): HttpResponse => ({ status: 200, headers, body: new TextEncoder().encode(body) });
const redirect = (to: string, status = 302, extra: Record<string, string[]> = {}): HttpResponse => ({ status, headers: { location: [to], ...extra }, body: new Uint8Array() });
const hostOf = (r: HttpRequest) => r.url.host;

type Ctx = { domains: string[]; permissions: Permission[]; budget: CallBudget; signal?: AbortSignal };

async function setup(domains = ['*.example.invalid', 'other.invalid'], permissions: Permission[] = ['net']) {
  const ports = createFakePorts();
  await createCore(ports);
  await ports.db.exec(
    "INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'com.example.a',1,1,?,'safe','[]','[]',?)",
    ['c'.repeat(64), 'a'.repeat(64)],
  );
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'a','A','en'),(2,1,'b','B','en')");
  const gateway = createGateway(ports);
  const ctx = (over: Partial<Ctx> = {}): Ctx => ({ domains, permissions, budget: createCallBudget(), ...over });
  return { ports, gateway, ctx };
}
const call = (gateway: Gateway, ctx: Ctx, url: string, init: Parameters<Gateway['request']>[1] extends infer T ? Partial<T> : never = {}, id = 1) =>
  gateway.request(id, { url, ...init } as Parameters<Gateway['request']>[1], ctx);
/** Runs a call that may wait for the per-source rate limit: moves the fake clock on until it settles. */
async function drive<T>(ports: FakePorts, p: Promise<T>): Promise<T> {
  let done = false;
  const settled = p.finally(() => {
    done = true;
  });
  settled.catch(() => undefined);
  while (!done) {
    await ports.clock.advance(1000);
    await new Promise((r) => setTimeout(r, 0));
  }
  return settled;
}
const codeOf = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as GatewayError).code;

describe('gateway: permission, domains and urls', () => {
  it('a plain request goes through and returns the final url', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok('hello', { 'x-a': ['1'] }));
    const res = await call(gateway, ctx(), 'https://a.example.invalid/p?q=1');
    expect(new TextDecoder().decode(res.body)).toBe('hello');
    expect(res.headers['x-a']).toEqual(['1']);
    expect(res.finalUrl).toEqual({ scheme: 'https', host: 'a.example.invalid', port: 443, pathAndQuery: '/p?q=1' });
    expect(ports.http.calls[0]).toMatchObject({ method: 'GET', url: { host: 'a.example.invalid', pathAndQuery: '/p?q=1' } });
  });

  it('host not in domains is rejected before the port is called', async () => {
    const { ports, gateway, ctx } = await setup();
    expect(await codeOf(call(gateway, ctx(), 'https://evil.invalid/'))).toBe('DOMAIN');
    expect(ports.http.calls).toEqual([]);
  });

  it('*.x matches subdomains only when listed', async () => {
    const wild = await setup(['*.example.invalid']);
    wild.ports.http.route(() => true, () => ok());
    await call(wild.gateway, wild.ctx(), 'https://a.b.example.invalid/');
    expect(await codeOf(call(wild.gateway, wild.ctx(), 'https://example.invalid/'))).toBe('DOMAIN');
    const exact = await setup(['example.invalid']);
    expect(await codeOf(call(exact.gateway, exact.ctx(), 'https://a.example.invalid/'))).toBe('DOMAIN');
  });

  it('a source without net is rejected with PERMISSION', async () => {
    const { ports, gateway, ctx } = await setup(['a.example.invalid'], ['storage']);
    expect(await codeOf(call(gateway, ctx(), 'https://a.example.invalid/'))).toBe('PERMISSION');
    expect(ports.http.calls).toEqual([]);
  });

  it('userinfo, backslash, IP-literal and port 8443 urls are rejected as BAD_URL', async () => {
    const { ports, gateway, ctx } = await setup(['a.example.invalid', '*.example.invalid']);
    for (const url of ['https://user@a.example.invalid/', 'https://a.example.invalid\\@b.example.invalid/', 'https://127.0.0.1/', 'https://[::1]/', 'https://a.example.invalid:8443/', 'http://a.example.invalid/', 'not a url']) {
      expect(await codeOf(call(gateway, ctx(), url)), url).toBe('BAD_URL');
    }
    expect(ports.http.calls).toEqual([]);
  });
});

describe('gateway: redirects', () => {
  it('follows redirects inside the allowed domains and reports the last url', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route((r) => r.url.pathAndQuery === '/a', () => redirect('https://b.example.invalid/b'));
    ports.http.route((r) => r.url.pathAndQuery === '/b', () => redirect('/c'));
    ports.http.route((r) => r.url.pathAndQuery === '/c', () => ok('end'));
    const res = await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/a'));
    expect(res.finalUrl.host).toBe('b.example.invalid');
    expect(res.finalUrl.pathAndQuery).toBe('/c');
  });

  it('a redirect to a non-allowed host is rejected at that hop and never requested', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => redirect('https://evil.invalid/x'));
    expect(await codeOf(call(gateway, ctx(), 'https://a.example.invalid/'))).toBe('DOMAIN');
    expect(ports.http.calls.map(hostOf)).toEqual(['a.example.invalid']);
  });

  it('a redirect to http is rejected as DOWNGRADE', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => redirect('http://a.example.invalid/x'));
    expect(await codeOf(call(gateway, ctx(), 'https://a.example.invalid/'))).toBe('DOWNGRADE');
  });

  it('a redirect to an unparseable target is BAD_URL, a redirect without Location is returned as is', async () => {
    const a = await setup();
    a.ports.http.route(() => true, () => redirect('https://user@a.example.invalid/'));
    expect(await codeOf(call(a.gateway, a.ctx(), 'https://a.example.invalid/'))).toBe('BAD_URL');
    const b = await setup();
    b.ports.http.route(() => true, () => ({ status: 302, headers: {}, body: new Uint8Array() }));
    expect((await call(b.gateway, b.ctx(), 'https://a.example.invalid/')).status).toBe(302);
  });

  it('more than 5 redirects throws REDIRECTS after 6 requests', async () => {
    const { ports, gateway, ctx } = await setup();
    let n = 0;
    ports.http.route(() => true, () => redirect(`/hop${++n}`));
    await ports.clock.advance(0);
    const pending = codeOf(call(gateway, ctx(), 'https://a.example.invalid/'));
    for (let i = 0; i < 10; i++) await ports.clock.advance(1000);
    expect(await pending).toBe('REDIRECTS');
    expect(ports.http.calls.length).toBe(6);
  });

  it('301 and 302 on POST become GET without the body, 303 becomes GET, 307 and 308 keep method and body', async () => {
    const results: Record<number, { method: string; body: number }> = {};
    for (const status of [301, 302, 303, 307, 308]) {
      const { ports, gateway, ctx } = await setup();
      ports.http.route((r) => r.url.pathAndQuery === '/start', () => redirect('/next', status));
      ports.http.route((r) => r.url.pathAndQuery === '/next', () => ok());
      await call(gateway, ctx(), 'https://a.example.invalid/start', { method: 'POST', body: new Uint8Array([1, 2, 3]), headers: { 'content-type': 'text/plain' } });
      const last = ports.http.calls.at(-1) as HttpRequest;
      results[status] = { method: last.method, body: last.body?.length ?? 0 };
    }
    expect(results).toEqual({ 301: { method: 'GET', body: 0 }, 302: { method: 'GET', body: 0 }, 303: { method: 'GET', body: 0 }, 307: { method: 'POST', body: 3 }, 308: { method: 'POST', body: 3 } });
  });

  it('a body is only sent with POST', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/', { method: 'GET', body: new Uint8Array([1]) });
    expect(ports.http.calls[0]?.body).toBeUndefined();
  });

  // S1-13 (security review, Phase 1): only Authorization used to be dropped on a cross-host hop; other source-supplied
  // headers (x-api-key, referer, custom tokens) followed the redirect.
  it('a same-host redirect keeps every header', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route((r) => r.url.pathAndQuery === '/same', () => redirect('/same2'));
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/same', { headers: { Authorization: 'Bearer secret', 'X-Api-Key': 'k', 'X-Keep': '1', Referer: 'https://a.example.invalid/p' } });
    expect(ports.http.calls.map((c) => [c.headers['authorization'], c.headers['x-api-key'], c.headers['x-keep'], c.headers['referer']])).toEqual([
      ['Bearer secret', 'k', '1', 'https://a.example.invalid/p'],
      ['Bearer secret', 'k', '1', 'https://a.example.invalid/p'],
    ]);
  });

  it('a cross-host redirect keeps only accept, accept-language, content-type and user-agent', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route((r) => r.url.pathAndQuery === '/start', () => redirect('https://b.example.invalid/cross'));
    ports.http.route(() => true, () => ok());
    await drive(
      ports,
      call(gateway, ctx(), 'https://a.example.invalid/start', {
        headers: { Authorization: 'Bearer secret', 'X-Api-Key': 'k', 'X-Keep': '1', Referer: 'https://a.example.invalid/p', Accept: 'image/*', 'Accept-Language': 'en', 'Content-Type': 'text/plain', 'User-Agent': 'ua' },
      }),
    );
    expect(Object.keys((ports.http.calls[0] as HttpRequest).headers).sort()).toEqual(['accept', 'accept-language', 'authorization', 'content-type', 'referer', 'user-agent', 'x-api-key', 'x-keep']);
    expect(hostOf(ports.http.calls[1] as HttpRequest)).toBe('b.example.invalid');
    expect(Object.keys((ports.http.calls[1] as HttpRequest).headers).sort()).toEqual(['accept', 'accept-language', 'content-type', 'user-agent']);
  });

  it('headers dropped on a cross-host hop stay dropped, also when the chain returns to the first host', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route((r) => r.url.pathAndQuery === '/one', () => redirect('https://b.example.invalid/two'));
    ports.http.route((r) => r.url.pathAndQuery === '/two', () => redirect('https://a.example.invalid/three'));
    ports.http.route(() => true, () => ok());
    await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/one', { headers: { 'X-Api-Key': 'k', Accept: 'text/html' } }));
    expect(ports.http.calls.map((c) => [hostOf(c), c.headers['x-api-key'], c.headers['accept']])).toEqual([
      ['a.example.invalid', 'k', 'text/html'],
      ['b.example.invalid', undefined, 'text/html'],
      ['a.example.invalid', undefined, 'text/html'],
    ]);
  });

  it('a cross-host 307 keeps the method, the body and content-type but no other source header', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route((r) => r.url.pathAndQuery === '/post', () => redirect('https://b.example.invalid/dest', 307));
    ports.http.route(() => true, () => ok());
    await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/post', { method: 'POST', body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'text/plain', 'X-Api-Key': 'k' } }));
    const last = ports.http.calls.at(-1) as HttpRequest;
    expect([last.method, last.body?.length, last.headers['content-type'], last.headers['x-api-key']]).toEqual(['POST', 2, 'text/plain', undefined]);
  });
});

describe('gateway: headers and cookies', () => {
  it('a source cannot set Host, Cookie, Content-Length, Connection, Transfer-Encoding, Proxy-* or Upgrade', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/', {
      headers: { Host: 'evil', COOKIE: 'a=b', 'Content-Length': '5', Connection: 'keep-alive', 'Transfer-Encoding': 'chunked', 'Proxy-Authorization': 'x', 'proxy-foo': 'y', Upgrade: 'websocket', 'X-Ok': 'yes', Referer: 'https://a.example.invalid/' },
    });
    expect(Object.keys((ports.http.calls[0] as HttpRequest).headers).sort()).toEqual(['referer', 'x-ok']);
  });

  it('Set-Cookie from a redirect hop is sent on the next hop and later requests', async () => {
    const { ports, gateway, ctx } = await setup(['*.example.invalid'], ['net', 'cookies']);
    ports.http.route((r) => r.url.pathAndQuery === '/login', () => redirect('/home', 302, { 'set-cookie': ['sid=abc; Path=/'] }));
    ports.http.route(() => true, () => ok());
    await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/login'));
    expect(ports.http.calls.map((c) => c.headers['cookie'])).toEqual([undefined, 'sid=abc']);
    await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/later'));
    expect(ports.http.calls.at(-1)?.headers['cookie']).toBe('sid=abc');
  });

  it('cookies stay with the host they were set for, and are per source', async () => {
    const { ports, gateway, ctx } = await setup(['*.example.invalid'], ['net', 'cookies']);
    ports.http.route((r) => r.url.pathAndQuery === '/set', () => ok('x', { 'Set-Cookie': ['sid=abc'] }));
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/set');
    await call(gateway, ctx(), 'https://b.example.invalid/x');
    await call(gateway, ctx(), 'https://a.example.invalid/x', {}, 2);
    expect(ports.http.calls.map((c) => c.headers['cookie'])).toEqual([undefined, undefined, undefined]);
  });

  it('the Cookie header is dropped on a cross-host redirect (the target host gets only its own cookies)', async () => {
    const { ports, gateway, ctx } = await setup(['*.example.invalid'], ['net', 'cookies']);
    ports.http.route((r) => r.url.pathAndQuery === '/set', () => ok('x', { 'set-cookie': ['sid=abc'] }));
    ports.http.route((r) => r.url.pathAndQuery === '/go', () => redirect('https://b.example.invalid/dest'));
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/set');
    await drive(ports, call(gateway, ctx(), 'https://a.example.invalid/go'));
    expect(ports.http.calls.map((c) => [hostOf(c), c.headers['cookie']])).toEqual([['a.example.invalid', undefined], ['a.example.invalid', 'sid=abc'], ['b.example.invalid', undefined]]);
  });

  it('a source without cookies never reads or sends the jar', async () => {
    const { ports, gateway, ctx } = await setup(['*.example.invalid'], ['net']);
    const withCookies = await setup(['*.example.invalid'], ['net', 'cookies']);
    ports.http.route(() => true, () => ok('x', { 'set-cookie': ['sid=abc'] }));
    await call(gateway, ctx(), 'https://a.example.invalid/');
    await call(gateway, ctx(), 'https://a.example.invalid/');
    expect(ports.http.calls.map((c) => c.headers['cookie'])).toEqual([undefined, undefined]);
    expect(await ports.db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
    expect(await ports.secrets.get('cookie-jar-key')).toBeNull();
    void withCookies;
  });

  it("a Domain cookie outside the source's domains is not stored through the gateway", async () => {
    const { ports, gateway, ctx } = await setup(['a.example.invalid'], ['net', 'cookies']);
    ports.http.route(() => true, () => ok('x', { 'set-cookie': ['sid=abc; Domain=example.invalid'] }));
    await call(gateway, ctx(), 'https://a.example.invalid/');
    await call(gateway, ctx(), 'https://a.example.invalid/');
    expect(ports.http.calls.at(-1)?.headers['cookie']).toBeUndefined();
  });
});

describe('gateway: header hygiene', () => {
  it('headers with line breaks, NUL or an invalid name are dropped', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/', { headers: { 'X-A': 'one\r\nX-Injected: 1', 'X-B': 'a\0b', 'bad name': 'x', 'X-Fine': 'yes' } });
    expect((ports.http.calls[0] as HttpRequest).headers).toEqual({ 'x-fine': 'yes' });
  });
});

describe('gateway: limits, rate and abort', () => {
  it('the per-source rate limit delays the third request in a period, other sources are not affected', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const c = ctx();
    const a = [1, 2, 3].map((i) => call(gateway, c, `https://a.example.invalid/${i}`));
    const other = call(gateway, ctx(), 'https://a.example.invalid/other', {}, 2);
    await Promise.all([a[0], a[1], other]);
    expect(ports.http.calls.length).toBe(3);
    await Promise.resolve();
    expect(ports.http.calls.map((r) => r.url.pathAndQuery)).not.toContain('/3');
    await ports.clock.advance(1000);
    await a[2];
    expect(ports.http.calls.map((r) => r.url.pathAndQuery)).toContain('/3');
  });

  it('the request cap aborts the call', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const c = ctx({ budget: createCallBudget({ requests: 2, bytes: 1000 }) });
    await call(gateway, c, 'https://a.example.invalid/1');
    await call(gateway, c, 'https://a.example.invalid/2');
    expect(await codeOf(call(gateway, c, 'https://a.example.invalid/3'))).toBe('BUDGET_REQUESTS');
    expect(ports.http.calls.length).toBe(2);
  });

  it('every redirect hop is charged to the request budget', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => redirect('/again'));
    const c = ctx({ budget: createCallBudget({ requests: 3, bytes: 1000 }) });
    const pending = codeOf(call(gateway, c, 'https://a.example.invalid/'));
    for (let i = 0; i < 5; i++) await ports.clock.advance(1000);
    expect(await pending).toBe('BUDGET_REQUESTS');
  });

  it('the byte cap aborts the call', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok('x'.repeat(11)));
    const c = ctx({ budget: createCallBudget({ requests: 10, bytes: 10 }) });
    expect(await codeOf(call(gateway, c, 'https://a.example.invalid/'))).toBe('BUDGET_BYTES');
  });

  it('an aborted signal rejects with ABORTED, before the port when already aborted', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const ac = new AbortController();
    ac.abort();
    expect(await codeOf(call(gateway, ctx({ signal: ac.signal }), 'https://a.example.invalid/'))).toBe('ABORTED');
    expect(ports.http.calls).toEqual([]);
  });

  it('the signal reaches the port and an abort in flight rejects with ABORTED', async () => {
    const base = createFakePorts();
    await createCore(base);
    const seen: (AbortSignal | undefined)[] = [];
    const http: HttpPort = {
      request: (_req, opts) =>
        new Promise((_resolve, reject) => {
          seen.push(opts?.signal);
          opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }),
    };
    const ports: Ports = { ...base, http };
    const gateway = createGateway(ports);
    const ac = new AbortController();
    const pending = codeOf(gateway.request(1, { url: 'https://a.example.invalid/' }, { domains: ['a.example.invalid'], permissions: ['net'], budget: createCallBudget(), signal: ac.signal }));
    await new Promise((r) => setTimeout(r, 5));
    expect(seen[0]).toBe(ac.signal);
    ac.abort();
    expect(await pending).toBe('ABORTED');
  });

  it('an abort while waiting for the rate limit rejects with ABORTED', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const ac = new AbortController();
    const c = ctx({ signal: ac.signal });
    await call(gateway, c, 'https://a.example.invalid/1');
    await call(gateway, c, 'https://a.example.invalid/2');
    const third = codeOf(call(gateway, c, 'https://a.example.invalid/3'));
    await Promise.resolve();
    ac.abort();
    expect(await third).toBe('ABORTED');
  });

  it('a port BlockedAddressError propagates unchanged', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    await expect(call(gateway, ctx(), 'https://a.example.invalid/')).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('saveTo is passed to the port and the empty body is returned', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok(''));
    await call(gateway, ctx(), 'https://a.example.invalid/img', { saveTo: 'cache/images/1.bin' });
    expect(ports.http.calls[0]?.saveTo).toBe('cache/images/1.bin');
  });

  it('the timeout defaults to 30 s and is capped at 45 s', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    await call(gateway, ctx(), 'https://a.example.invalid/1');
    await call(gateway, ctx(), 'https://a.example.invalid/2', { timeoutMs: 10_000 });
    await ports.clock.advance(1000);
    await call(gateway, ctx(), 'https://a.example.invalid/3', { timeoutMs: 999_999 });
    expect(ports.http.calls.map((c) => c.timeoutMs)).toEqual([30_000, 10_000, 45_000]);
  });
});

describe('gateway rate option', () => {
  it('a trusted caller can raise the per-source rate; the default stays 2 per second', async () => {
    const { ports, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const fast = createGateway(ports, { rate: { requests: 5, perMs: 1000 } });
    for (let i = 0; i < 5; i++) await call(fast, ctx(), `https://a.example.invalid/${i}`);
    expect(ports.http.calls).toHaveLength(5); // none of them waited for the fake clock
    const normal = createGateway(ports);
    await call(normal, ctx(), 'https://a.example.invalid/x', {}, 2);
    await call(normal, ctx(), 'https://a.example.invalid/y', {}, 2);
    let third = false;
    void call(normal, ctx(), 'https://a.example.invalid/z', {}, 2).then(() => (third = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(third).toBe(false);
  });
});

export type { FakePorts };
