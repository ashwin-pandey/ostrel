import { describe, expect, it } from 'vitest';
import { JVM_BUDGET } from '../net/limits';
import { createCore } from '../core';
import { classifyError } from '../library/connectivity';
import { createGateway } from '../net/gateway';
import { GatewayError } from '../net/errors';
import { BlockedAddressError } from '../ports';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { SourceError } from './errors';
import { createHostPolicy } from './host-policy';
import { createInvoker } from './invoker';
import { createJvmBridge } from './jvm-bridge';
import { createJvmRunner } from './jvm-runner';

const page = { items: [], hasNext: false };
const sig = () => ({ signal: new AbortController().signal });

/** Core plus a bridge and invoker built by hand, so a test can read the bridge's own records. */
async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports);
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','https://www.site.example.invalid/')");
  const gateway = createGateway(ports);
  const policy = createHostPolicy(ports);
  const bridge = createJvmBridge(ports, { gateway, policy });
  bridge.attach();
  const invoker = createInvoker(ports, { gateway, jvmRunner: createJvmRunner(jvm, { watchdogMs: 300 }), jvmBridge: bridge });
  const net = (callId: string, url: string) => (jvm.networkHandler as NonNullable<typeof jvm.networkHandler>)({ callId, pkg: 'com.example.ext', sourceKey: '42', method: 'GET', url, headers: {} }, sig());
  const drive = async <T>(p: Promise<T>) => {
    let done = false;
    p.then(() => (done = true), () => (done = true));
    while (!done) {
      await ports.clock.advance(1000);
      await new Promise((r) => setTimeout(r, 0));
    }
    return p;
  };
  return { ports, jvm, core, bridge, invoker, net, drive, policy };
}
const errOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as SourceError);

describe('review of the refusal codes: the record of a refusal (ITT-98 L19)', () => {
  it('a refusal followed by a successful request of the same call no longer colours a later failure', async () => {
    const { ports, jvm, invoker, net, drive } = await setup();
    let first = true;
    ports.http.route(() => true, () => {
      if (first) {
        first = false;
        throw new BlockedAddressError();
      }
      return { status: 200, headers: {}, body: new Uint8Array([1]) };
    });
    jvm.onCall = async (c) => {
      await net(c.callId as string, 'https://tracker.example.invalid/x').catch(() => undefined); // refused, swallowed
      await net(c.callId as string, 'https://www.site.example.invalid/x'); // fine
      throw new Error('NullPointerException'); // unrelated
    };
    const e = await drive(errOf(invoker.invoke(1, 'getPopular', [1])));
    expect(e).toBeInstanceOf(SourceError);
    expect(e?.code).toBe('SOURCE_ERROR');
  });

  it('a refusal of one call never shows up on another call that runs at the same time', async () => {
    const { ports, jvm, invoker, net, drive } = await setup();
    ports.http.route((r) => r.url.host === 'private.example.invalid', () => {
      throw new BlockedAddressError();
    });
    ports.http.route(() => true, () => ({ status: 200, headers: {}, body: new Uint8Array() }));
    let n = 0;
    jvm.onCall = async (c) => {
      const mine = ++n;
      if (mine === 1) {
        await net(c.callId as string, 'https://private.example.invalid/x').catch(() => undefined);
        await new Promise((r) => setTimeout(r, 30)); // still running when the other call fails
        throw new Error('first failed');
      }
      await new Promise((r) => setTimeout(r, 5));
      throw new Error('second failed');
    };
    const [a, b] = await drive(Promise.all([errOf(invoker.invoke(1, 'getPopular', [1])), errOf(invoker.invoke(1, 'getPopular', [2]))]));
    expect([a?.code, b?.code].sort()).toEqual(['BLOCKED_PRIVATE', 'SOURCE_ERROR']);
  });

  it('a refusal that arrives after its call ended is not remembered, and a call that succeeds leaves no record', async () => {
    const { ports, jvm, bridge, invoker, net, drive } = await setup();
    let release: (() => void) | undefined;
    ports.http.route((r) => r.url.pathAndQuery === '/slow', async () => {
      await new Promise<void>((resolve) => (release = resolve));
      throw new BlockedAddressError();
    });
    let late: Promise<unknown> | undefined;
    let id = '';
    jvm.onCall = async (c) => {
      id = c.callId as string;
      late = net(id, 'https://a.example.invalid/slow').catch(() => undefined); // still in flight when the call returns
      await new Promise((r) => setTimeout(r, 5));
      return page;
    };
    await drive(invoker.invoke(1, 'getPopular', [1]));
    release?.();
    await late;
    expect(bridge.takeRefusal(id)).toBeUndefined();
  });

  it('a call that ends by timeout drops its record too', async () => {
    const { ports, jvm, bridge, invoker, net } = await setup();
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    let id = '';
    jvm.onCall = async (c) => {
      id = c.callId as string;
      await net(id, 'https://a.example.invalid/x').catch(() => undefined);
      return new Promise(() => undefined); // hangs: the runner's watchdog ends the call
    };
    await errOf(invoker.invoke(1, 'getPopular', [1]));
    expect(bridge.takeRefusal(id)).toBeUndefined();
  });
});

describe('review: health and the swallowed failure (ITT-98 L19)', () => {
  it('strict mode and a device limit are not the extension\'s fault: they are not counted; a private address is', async () => {
    const { ports, jvm, core, invoker, net, drive } = await setup();
    await core.sources.setJvmStrictMode(true);
    jvm.onCall = async (c) => {
      await net(c.callId as string, 'https://evil.example.net/x').catch(() => undefined);
      throw new Error('vague');
    };
    expect((await drive(errOf(invoker.invoke(1, 'getPopular', [1]))))?.code).toBe('BLOCKED_STRICT');
    expect((await core.sources.health())[0]?.errors24h).toBe(0);
    await core.sources.setJvmStrictMode(false);
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    expect((await drive(errOf(invoker.invoke(1, 'getPopular', [1]))))?.code).toBe('BLOCKED_PRIVATE');
    expect((await core.sources.health())[0]?.errors24h).toBe(1);
  });

  it('an extension that swallows a refusal and returns an empty list leaves a note in its health, not an error', async () => {
    const { jvm, core, invoker, net, drive } = await setup();
    await core.sources.setJvmStrictMode(true);
    jvm.onCall = async (c) => {
      await net(c.callId as string, 'https://evil.example.net/x').catch(() => undefined);
      return page;
    };
    await expect(drive(invoker.invoke(1, 'getPopular', [1]))).resolves.toEqual(page);
    const health = (await core.sources.health())[0];
    expect(health?.errors24h).toBe(0);
    expect(health?.lastError).toMatch(/refused/i);
    expect(health?.lastError).toMatch(/strict/i);
  });

  it('a call without any refusal leaves no such note', async () => {
    const { jvm, core, invoker, drive } = await setup();
    jvm.onCall = () => page;
    await drive(invoker.invoke(1, 'getPopular', [1]));
    expect((await core.sources.health())[0]?.lastError).toBeNull();
  });
});

describe('review: abuse and classification (ITT-98 L19)', () => {
  it('an extension that provokes refusals on purpose runs into the request budget; its host is listed once, and the memory stays bounded', async () => {
    const { jvm, core, invoker, net, drive, bridge } = await setup();
    await core.sources.setJvmStrictMode(true);
    let id = '';
    let lastError: unknown;
    jvm.onCall = async (c) => {
      id = c.callId as string;
      for (let i = 0; i < JVM_BUDGET.requests + 100; i++) {
        try {
          await net(id, 'https://evil.example.net/x');
        } catch (e) {
          lastError = e;
        }
      }
      return page;
    };
    // The chapter list is the long kind of call (120 s of virtual time, not 45), so a slow machine cannot end the call before the budget is spent.
    await drive(errOf(invoker.invoke(1, 'getChapters', [{ key: 'a', title: 'A' }])));
    expect((lastError as GatewayError).code).toBe('BUDGET_REQUESTS'); // refusals cost budget like any request
    const list = await core.sources.contactedDomains(1);
    expect(list.filter((d) => d.host === 'evil.example.net')).toHaveLength(1);
    expect(list[0]?.count).toBeLessThanOrEqual(JVM_BUDGET.requests + 1);
    expect(bridge.takeRefusal(id)).toBeUndefined();
  });

  it('a direct strict-mode refusal of the gateway (image fallback) is classed as blocked', () => {
    expect(classifyError(new GatewayError('BLOCKED_STRICT', 'x'))).toBe('blocked');
  });
});

describe('a solved WebView challenge in the shape the iOS adapter delivers (ITT-98 L19: bug on main)', () => {
  it('stores the cookies for the source of the running call, found by callId', async () => {
    const { ports, jvm, invoker, net, drive } = await setup();
    const seen: (string | undefined)[] = [];
    ports.http.route(() => true, (r) => (seen.push(r.headers['cookie']), { status: 200, headers: {}, body: new Uint8Array() }));
    jvm.onCall = async (c) => {
      const cookies = [{ name: 'cf_clearance', value: 'tok', domain: '.example.invalid', path: '/', secure: true, expires: null }, 'junk', { name: 5 }];
      await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', data: { callId: c.callId, sourceKey: '42', url: 'https://www.example.invalid/', cookies } }));
      await net(c.callId as string, 'https://api.example.invalid/x');
      return page;
    };
    await drive(invoker.invoke(1, 'getPopular', [1]));
    expect(seen.at(-1)).toBe('cf_clearance=tok');
  });

  it('an unknown or finished callId stores nothing', async () => {
    const { jvm, ports } = await setup();
    await Promise.all(jvm.emitWebViewAsync({ kind: 'solved', data: { callId: 'gone', sourceKey: '42', url: 'https://www.example.invalid/', cookies: [{ name: 'c', value: 'v', domain: 'example.invalid', path: '/', secure: false, expires: null }] } }));
    expect(await ports.db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
  });
});
