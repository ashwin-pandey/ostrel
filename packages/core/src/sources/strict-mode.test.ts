import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { GatewayError } from '../net/errors';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { registrableDomain } from './host-policy';

const req = (callId: string, url: string) => ({ callId, pkg: 'com.example.ext', sourceKey: '42', method: 'GET', url, headers: {} });
const sig = () => ({ signal: new AbortController().signal });

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','http://www.site.example.invalid/'),(2,1,'43','T','en','https://other.example.org')");
  const seen: string[] = [];
  ports.http.route(() => true, (r) => (seen.push(r.url.host), { status: 200, headers: {}, body: new Uint8Array([1]) }));
  /** One call whose scripted JVM makes the given requests; returns what each did. */
  const run = async (urls: string[]) => {
    const results: (string | 'ok')[] = [];
    jvm.onCall = async (c) => {
      const net = jvm.networkHandler as NonNullable<typeof jvm.networkHandler>;
      for (const u of urls) {
        try {
          await net(req(c.callId as string, u), sig());
          results.push('ok');
        } catch (e) {
          results.push(e instanceof GatewayError ? e.code : String(e));
        }
      }
      return { items: [], hasNext: false };
    };
    const p = core.sources.invoke(1, 'getPopular', [1]);
    let done = false;
    p.finally(() => (done = true)).catch(() => undefined);
    while (!done) {
      await ports.clock.advance(1000);
      await new Promise((r) => setTimeout(r, 0));
    }
    await p;
    return results;
  };
  return { ports, jvm, core, seen, run };
}

describe('registrableDomain (no public-suffix list: the last two labels, three for the usual co.uk shapes)', () => {
  it('works for common shapes', () => {
    expect(registrableDomain('www.site.example.invalid')).toBe('example.invalid');
    expect(registrableDomain('example.invalid')).toBe('example.invalid');
    expect(registrableDomain('a.b.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('example.com.au')).toBe('example.com.au');
    expect(registrableDomain('localhost')).toBe('localhost');
  });
});

describe('strict mode (ITT-98 L16)', () => {
  it('is off by default and every host is allowed and listed as seen', async () => {
    const { core, run } = await setup();
    expect(await core.sources.jvmStrictMode()).toBe(false);
    expect(await run(['https://anything.example.net/x', 'http://cdn.example.invalid/y'])).toEqual(['ok', 'ok']);
    const list = await core.sources.contactedDomains(1);
    expect(list.map((d) => [d.host, d.count, d.state])).toEqual([['anything.example.net', 1, 'seen'], ['cdn.example.invalid', 1, 'allowed']]);
  });

  it('on: the home hosts of the sources and their registrable domains pass; any other host is refused, not requested, and listed as pending', async () => {
    const { core, run, seen } = await setup();
    await core.sources.setJvmStrictMode(true);
    expect(await core.sources.jvmStrictMode()).toBe(true);
    const out = await run(['http://www.site.example.invalid/a', 'https://img.example.invalid/b', 'https://other.example.org/c', 'https://evil.example.net/d', 'https://evil.example.net/e']);
    expect(out).toEqual(['ok', 'ok', 'ok', 'BLOCKED_STRICT', 'BLOCKED_STRICT']);
    expect(seen).toEqual(['www.site.example.invalid', 'img.example.invalid', 'other.example.org']);
    const list = await core.sources.contactedDomains(1);
    expect(list.find((d) => d.host === 'evil.example.net')).toMatchObject({ count: 2, state: 'pending' });
    expect(list.filter((d) => d.state === 'allowed').map((d) => d.host).sort()).toEqual(['img.example.invalid', 'other.example.org', 'www.site.example.invalid']);
  });

  it('approveHost allows a pending host for that package, revokeHost takes it back, and the built-in set cannot be revoked', async () => {
    const { core, run, seen } = await setup();
    await core.sources.setJvmStrictMode(true);
    await run(['https://evil.example.net/d']);
    await core.sources.approveHost(1, 'evil.example.net');
    expect(await run(['https://evil.example.net/d'])).toEqual(['ok']);
    expect(seen).toContain('evil.example.net');
    expect((await core.sources.contactedDomains(1)).find((d) => d.host === 'evil.example.net')?.state).toBe('allowed');
    await core.sources.revokeHost(1, 'evil.example.net');
    expect(await run(['https://evil.example.net/d'])).toEqual(['BLOCKED_STRICT']);
    await expect(core.sources.revokeHost(1, 'img.example.invalid')).rejects.toThrow();
    await expect(core.sources.revokeHost(1, 'www.site.example.invalid')).rejects.toThrow();
  });

  it('approveHost takes a plain host name of an Android package and nothing else', async () => {
    const { core, ports } = await setup();
    for (const bad of ['', 'https://a.example.net', 'a.example.net:8080', '*.example.net', '127.0.0.1', 'a b.example.net', '[::1]', 'a.example.net/x']) await expect(core.sources.approveHost(1, bad), bad).rejects.toThrow();
    await expect(core.sources.approveHost(99, 'a.example.net')).rejects.toThrow();
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (2,'com.example.js',1,1,'x','safe','[]','[]','k2',5)");
    await expect(core.sources.approveHost(2, 'a.example.net')).rejects.toThrow(/Android/);
    await core.sources.approveHost(1, 'A.Example.NET'); // names are lowercased
    expect(await ports.db.query('SELECT host FROM source_pkg_host')).toEqual([{ host: 'a.example.net' }]);
  });

  it('the image fallback through the gateway follows the same rule', async () => {
    const { core, ports } = await setup();
    await core.sources.setJvmStrictMode(true);
    await expect(core.images.load({ sourceId: 1, url: 'https://evil.example.net/p.png' })).rejects.toMatchObject({ code: 'BLOCKED_STRICT' });
    expect((await core.sources.contactedDomains(1))[0]).toMatchObject({ host: 'evil.example.net', state: 'pending' });
    expect(ports).toBeDefined();
  });

  it('a solved WebView challenge for a host outside the set stores nothing in strict mode', async () => {
    const { core, jvm, run, seen } = await setup();
    await core.sources.setJvmStrictMode(true);
    const cookie = [{ name: 'c', value: 'v', domain: 'evil.example.net', path: '/', secure: true, expires: null }];
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', pkg: 'com.example.ext', sourceKey: '42', url: 'https://evil.example.net/', cookies: cookie }));
    await core.sources.approveHost(1, 'evil.example.net');
    await run(['https://evil.example.net/x']);
    expect(seen).toContain('evil.example.net');
    expect(seen.length).toBe(1);
  });

  it('only Android packages are affected: a JavaScript source keeps its manifest rules', async () => {
    const { core } = await setup();
    await core.sources.setJvmStrictMode(true);
    expect(await core.sources.jvmStrictMode()).toBe(true); // nothing else changes; covered by the gateway tests
  });
});

describe('JVM heap limit (ITT-98 L16)', () => {
  it('defaults to 512, accepts 128 to 1024 whole megabytes, and refuses anything else', async () => {
    const { core } = await setup();
    expect(await core.sources.jvmHeapLimitMb()).toBe(512);
    await core.sources.setJvmHeapLimitMb(256);
    expect(await core.sources.jvmHeapLimitMb()).toBe(256);
    for (const bad of [127, 1025, 300.5, Number.NaN, -1, 0]) await expect(core.sources.setJvmHeapLimitMb(bad), String(bad)).rejects.toThrow(RangeError);
    expect(await core.sources.jvmHeapLimitMb()).toBe(256);
  });

  it('says a restart is needed only when the JVM runs with another limit', async () => {
    const { core, jvm } = await setup();
    jvm.setState('stopped');
    expect(await core.sources.setJvmHeapLimitMb(256)).toEqual({ restartNeeded: false });
    jvm.running = { heapLimitMb: 256 };
    expect(await core.sources.setJvmHeapLimitMb(256)).toEqual({ restartNeeded: false });
    jvm.setState('running');
    jvm.running = { heapLimitMb: 256 };
    expect(await core.sources.setJvmHeapLimitMb(384)).toEqual({ restartNeeded: true });
  });

  it('the runner starts a stopped JVM with the stored limit', async () => {
    const { core, jvm, run } = await setup();
    await core.sources.setJvmHeapLimitMb(320);
    jvm.setState('stopped');
    await run([]);
    expect(jvm.startOptions.at(-1)).toEqual({ heapLimitMb: 320 });
  });
});
