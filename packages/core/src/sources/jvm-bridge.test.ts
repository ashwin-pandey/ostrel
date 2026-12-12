import { describe, expect, it } from 'vitest';
import { JVM_BUDGET } from '../net/limits';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import type { HttpRequest, HttpResponse } from '../ports';
import { GatewayError } from '../net/errors';

const ok = (body = 'ok', headers: Record<string, string[]> = {}): HttpResponse => ({ status: 200, headers, body: new TextEncoder().encode(body) });
const page = { items: [{ key: 'a', title: 'A' }], hasNext: false };

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
  const seen: HttpRequest[] = [];
  ports.http.route(() => true, (r) => (seen.push(r), ok('body', { 'set-cookie': ['a=1; Path=/'] })));
  /** Runs an invoke while a scripted JVM makes `requests` through the network handler. */
  const invokeWith = (script: (callId: string, net: NonNullable<typeof jvm.networkHandler>) => Promise<unknown>) => {
    jvm.onCall = async (c) => {
      expect(c.callId).toBeTruthy();
      return script(c.callId as string, jvm.networkHandler as NonNullable<typeof jvm.networkHandler>);
    };
    const run = core.sources.invoke(1, 'getPopular', [1]);
    return (async () => {
      let done = false;
      const settled = run.finally(() => (done = true));
      settled.catch(() => undefined);
      while (!done) {
        await ports.clock.advance(1000);
        await new Promise((r) => setTimeout(r, 0));
      }
      return settled;
    })();
  };
  return { ports, jvm, core, seen, invokeWith };
}
const req = (callId: string, url: string, over: object = {}) => ({ callId, pkg: 'com.example.ext', sourceKey: '42', method: 'GET', url, headers: {}, ...over });

describe('the JVM network bridge (ITT-98 J6.1, J2.3 core side)', () => {
  it('core installs the handler when the device has a JVM, and answers through the gateway under the public policy', async () => {
    const { jvm, invokeWith, seen, ports } = await setup();
    expect(jvm.networkHandler).not.toBeNull();
    const out = await invokeWith(async (id, net) => {
      const res = await net(req(id, 'http://site.example.invalid/list?p=1', { headers: { accept: 'text/html' } }), { signal: new AbortController().signal });
      expect(res.status).toBe(200);
      expect(new TextDecoder().decode(res.body)).toBe('body');
      return page;
    });
    expect(out).toEqual(page);
    expect(seen[0]?.url).toEqual({ scheme: 'http', host: 'site.example.invalid', port: 80, pathAndQuery: '/list?p=1' });
    expect(await ports.db.query('SELECT domain, count FROM source_contacted_domain')).toEqual([{ domain: 'site.example.invalid', count: 1 }]);
  });

  it('counts each contacted host, and a second request to the same host adds to its count', async () => {
    const { invokeWith, ports } = await setup();
    await invokeWith(async (id, net) => {
      const s = { signal: new AbortController().signal };
      await net(req(id, 'https://a.example.invalid/x'), s);
      await net(req(id, 'https://a.example.invalid/y'), s);
      await net(req(id, 'https://cdn.example.invalid/z'), s);
      return page;
    });
    expect(await ports.db.query('SELECT domain, count FROM source_contacted_domain ORDER BY domain')).toEqual([{ domain: 'a.example.invalid', count: 2 }, { domain: 'cdn.example.invalid', count: 1 }]);
  });

  it('a request for a call that is not running is refused', async () => {
    const { jvm, invokeWith } = await setup();
    await invokeWith(async () => page);
    await expect((jvm.networkHandler as NonNullable<typeof jvm.networkHandler>)(req('gone', 'https://a.example.invalid/'), { signal: new AbortController().signal })).rejects.toThrow(/not running/);
  });

  it('only GET, POST and HEAD; other methods are refused', async () => {
    const { invokeWith } = await setup();
    await invokeWith(async (id, net) => {
      await expect(net(req(id, 'https://a.example.invalid/', { method: 'PUT' }), { signal: new AbortController().signal })).rejects.toThrow(/GET, POST or HEAD/);
      return page;
    });
  });

  it('the per-call request budget counts JVM requests, and going over is counted against the package', async () => {
    const { invokeWith, core } = await setup();
    await expect(
      invokeWith(async (id, net) => {
        for (let i = 0; i < JVM_BUDGET.requests + 5; i++) await net(req(id, `https://a.example.invalid/${i}`), { signal: new AbortController().signal });
        return page;
      }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^BUDGET_/) });
    expect((await core.sources.health())[0]?.errors24h).toBe(1);
  });

  it('the private-address block still reaches the JVM as an error', async () => {
    const { ports, invokeWith } = await setup();
    ports.http.route(() => true, () => {
      throw new GatewayError('BAD_URL', 'x');
    });
    expect(ports).toBeDefined();
    await invokeWith(async (id, net) => {
      await expect(net(req(id, 'ftp://a.example.invalid/'), { signal: new AbortController().signal })).rejects.toBeInstanceOf(GatewayError);
      return page;
    });
  });

  it('a solved challenge stores its cookies in that source\'s jar before the listener resolves, and the next request sends them', async () => {
    const { jvm, invokeWith, seen } = await setup();
    await invokeWith(async (id, net) => {
      await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.example.ext', sourceKey: '42', url: 'https://www.example.invalid/', cookies: [{ name: 'cf_clearance', value: 'tok', domain: '.example.invalid', path: '/', secure: true, expires: null }] }));
      await net(req(id, 'https://api.example.invalid/x'), { signal: new AbortController().signal });
      return page;
    });
    expect(seen.at(-1)?.headers['cookie']).toBe('cf_clearance=tok');
  });

  it('a solved event for an unknown or untrusted package, a bad address, or a foreign domain stores nothing', async () => {
    const { jvm, ports, invokeWith, seen } = await setup();
    const cookie = (domain: string) => [{ name: 'c', value: 'v', domain, path: '/', secure: false, expires: null }];
    await ports.db.exec('UPDATE source_pkg SET trusted_at = NULL');
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.example.ext', sourceKey: '42', url: 'https://www.example.invalid/', cookies: cookie('example.invalid') }));
    await ports.db.exec('UPDATE source_pkg SET trusted_at = 5');
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.other', sourceKey: '42', url: 'https://www.example.invalid/', cookies: cookie('example.invalid') }));
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.example.ext', sourceKey: '42', url: 'file:///x', cookies: cookie('example.invalid') }));
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.example.ext', sourceKey: '42', url: 'https://www.example.invalid/', cookies: cookie('evil.invalid') }));
    await invokeWith(async (id, net) => {
      await net(req(id, 'https://www.example.invalid/x'), { signal: new AbortController().signal });
      return page;
    });
    expect(seen.at(-1)?.headers['cookie']).toBeUndefined();
  });
});
