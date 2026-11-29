import { describe, expect, it, vi } from 'vitest';
import { createIosJvm, readJvmRuntimeInfo, type JvmPluginLike } from './jvm';

const listeners = new Map<string, (data: unknown) => void>();
const solvedPayload = { callId: 'c1', sourceKey: 's1', url: 'https://example.invalid/a', cookies: [{ name: 'cf_clearance', value: 'v', domain: '.example.invalid', path: '/', secure: true, httpOnly: true }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

function plugin(over: Partial<JvmPluginLike> = {}) {
  listeners.clear();
  const calls: { method: string; arg: unknown }[] = [];
  const rec =
    <T>(method: string, result: T) =>
    async (arg?: unknown) => {
      calls.push({ method, arg });
      return result;
    };
  const p: JvmPluginLike = {
    status: rec('status', { state: 'stopped', heapMB: 512 }),
    start: rec('start', { state: 'running', heapMB: 256 }),
    stop: rec('stop', { state: 'needsRelaunch', heapMB: 512 }),
    call: rec('call', { value: { ok: 1 } }),
    cancel: rec('cancel', undefined),
    webSolvedAck: rec('webSolvedAck', undefined),
    addListener: async (name: string, fn: (data: unknown) => void) => {
      listeners.set(name, fn);
      return { remove: async () => void listeners.delete(name) };
    },
    ...over,
  } as JvmPluginLike;
  return { p, calls };
}

describe('createIosJvm status', () => {
  it.each([
    ['stopped', 'stopped'],
    ['starting', 'starting'],
    ['running', 'running'],
    ['stopping', 'stopped'],
    ['needsRelaunch', 'error'],
  ])('maps the native state %s to %s', async (native, expected) => {
    const { p } = plugin({ status: async () => ({ state: native, heapMB: 300 }) });
    const s = await createIosJvm(p).status();
    expect(s.state).toBe(expected);
    if (native === 'running') expect(s.heapLimitMb).toBe(300);
    if (native === 'needsRelaunch') expect(s.detail).toMatch(/restart/i);
  });

  it('reads as unavailable when the plugin is missing or throws', async () => {
    const s = await createIosJvm(plugin({ status: async () => { throw new Error('plugin not implemented'); } }).p).status();
    expect(s.state).toBe('unavailable');
    expect(JSON.stringify(s)).not.toMatch(/127\.0\.0\.1|token|port/i);
  });

  it('an unknown native state reads as error, never as running', async () => {
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'weird' }) }).p).status()).state).toBe('error');
  });
});

describe('createIosJvm call', () => {
  it('sends pkg, method, args, a key and a timeout, and returns the value', async () => {
    const { p, calls } = plugin();
    const out = await createIosJvm(p).call({ pkg: 'p.one', sourceKey: 's1', method: 'getPopular', args: [1], budgetMs: 5000 });
    expect(out).toEqual({ ok: 1 });
    const c = calls.find((x) => x.method === 'call')!.arg as Record<string, unknown>;
    expect(c).toMatchObject({ pkg: 'p.one', sourceKey: 's1', method: 'getPopular', args: [1], timeoutMs: 5000 });
    expect(typeof c.key).toBe('string');
  });

  it('defaults and caps the timeout at 120 s', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    await jvm.call({ pkg: 'p', method: 'm', args: [] });
    await jvm.call({ pkg: 'p', method: 'm', args: [], budgetMs: 999_999 });
    const t = calls.filter((x) => x.method === 'call').map((x) => (x.arg as { timeoutMs: number }).timeoutMs);
    expect(t).toEqual([120_000, 120_000]);
  });

  it('abort cancels the native call by key and rejects with AbortError', async () => {
    let resolveCall!: (v: unknown) => void;
    const { p, calls } = plugin({ call: () => new Promise((r) => (resolveCall = r)) as never });
    const ac = new AbortController();
    const pending = createIosJvm(p).call({ pkg: 'p', method: 'm', args: [] }, { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.some((x) => x.method === 'cancel' && typeof (x.arg as { key: string }).key === 'string')).toBe(true);
    resolveCall({ value: 1 });
  });

  it('an already aborted signal never reaches the plugin', async () => {
    const { p, calls } = plugin();
    const ac = new AbortController();
    ac.abort();
    await expect(createIosJvm(p).call({ pkg: 'p', method: 'm', args: [] }, { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(0);
  });

  it('plugin rejections keep their protocol code on the error', async () => {
    const { p } = plugin({ call: async () => { throw Object.assign(new Error('too many abandoned threads'), { code: 'overloaded' }); } });
    await expect(createIosJvm(p).call({ pkg: 'p', method: 'm', args: [] })).rejects.toMatchObject({ code: 'overloaded' });
  });
});

describe('createIosJvm lifecycle and not-yet-wired parts', () => {
  it('start and stop pass nothing but the plugin call', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    await jvm.start();
    await jvm.stop();
    expect(calls.map((c) => c.method)).toEqual(['start', 'stop']);
  });

  it('install and uninstall fail loudly until the native side supports them', async () => {
    const jvm = createIosJvm(plugin().p);
    await expect(jvm.installApk({ path: 'a.apk', sha256: 'x' })).rejects.toThrow(/not supported/i);
    await expect(jvm.uninstallApk('p')).rejects.toThrow(/not supported/i);
  });

  it('keeps the network handler and web view listeners, and unsubscribes', () => {
    const jvm = createIosJvm(plugin().p);
    const h = vi.fn();
    jvm.setNetworkHandler(h);
    jvm.setNetworkHandler(null);
    const off = jvm.onWebViewEvent(() => {});
    expect(typeof off).toBe('function');
    off();
  });
});

describe('contract: nothing for this channel takes a url, port or token', () => {
  it('no value crossing the plugin boundary names an address, port or token', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    await jvm.status();
    await jvm.start();
    await jvm.call({ pkg: 'p', method: 'm', args: ['https://example.invalid/x'], budgetMs: 1 });
    await jvm.stop();
    for (const c of calls) {
      const keys = Object.keys((c.arg ?? {}) as object).join(',');
      expect(keys, c.method).not.toMatch(/url|port|token|host|origin|address/i);
    }
  });

  it('the JvmPort surface has no method that accepts a connection target', () => {
    const jvm = createIosJvm(plugin().p);
    expect(Object.keys(jvm).sort()).toEqual(['call', 'inspectApk', 'installApk', 'onWebViewEvent', 'setNetworkHandler', 'start', 'status', 'stop', 'uninstallApk']);
  });
});

describe('web solved relay (J7.1)', () => {
  it('hands the solve to every listener and acks only after all of them resolved', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    let release!: () => void;
    const seen: unknown[] = [];
    jvm.onWebViewEvent(((e: unknown) => { seen.push(e); return new Promise<void>((r) => (release = r)); }) as never);
    jvm.onWebViewEvent(() => {});
    await tick();
    listeners.get('webSolved')!(solvedPayload);
    await tick();
    expect(seen).toEqual([{ kind: 'solved', data: solvedPayload }]);
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);
    release();
    await tick();
    expect(calls.filter((c) => c.method === 'webSolvedAck').map((c) => c.arg)).toEqual([{ callId: 'c1' }]);
  });

  it('does not ack when a listener fails or when nobody listens', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    jvm.onWebViewEvent((() => Promise.reject(new Error('store failed'))) as never);
    await tick();
    listeners.get('webSolved')!(solvedPayload);
    await tick();
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);

    const none = plugin();
    createIosJvm(none.p);
    await tick();
    expect(listeners.has('webSolved')).toBe(false);
  });

  it('ignores malformed payloads and stops relaying after the last unsubscribe', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    const off = jvm.onWebViewEvent((e) => void seen.push(e));
    await tick();
    listeners.get('webSolved')!({ nope: 1 });
    listeners.get('webSolved')!({ ...solvedPayload, callId: 5 });
    await tick();
    expect(seen).toEqual([]);
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);
    off();
    await tick();
    expect(listeners.has('webSolved')).toBe(false);
  });
});

describe('runtime availability and memory info (J8.4 data)', () => {
  it('a build without the runtime reads as unavailable with a plain reason', async () => {
    const s = await createIosJvm(plugin({ status: async () => ({ state: 'stopped', runtimeEmbedded: false }) }).p).status();
    expect(s.state).toBe('unavailable');
    expect(s.detail).toMatch(/no extension runtime/i);
  });

  it('readJvmRuntimeInfo returns embedded flag, heap setting and memory readings', async () => {
    const p = plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, heapMB: 512, footprintMB: 73, availableMB: 1800, restartNeeded: false }) }).p;
    expect(await readJvmRuntimeInfo(p)).toEqual({ runtimeEmbedded: true, heapSettingMb: 512, footprintMb: 73, availableMb: 1800, restartNeeded: false });
  });

  it('missing readings stay absent, and a missing plugin reads as no runtime', async () => {
    const some = await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'stopped', runtimeEmbedded: true, heapMB: 256 }) }).p);
    expect(some).toEqual({ runtimeEmbedded: true, heapSettingMb: 256, restartNeeded: false });
    const none = await readJvmRuntimeInfo(plugin({ status: async () => { throw new Error('plugin not implemented'); } }).p);
    expect(none).toEqual({ runtimeEmbedded: false, restartNeeded: false });
  });

  it('carries no path, address, port or token', async () => {
    const info = await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, heapMB: 512, footprintMB: 1, availableMB: 2 }) }).p);
    expect(Object.keys(info).join(',')).not.toMatch(/path|url|port|token|host|address/i);
  });
});
