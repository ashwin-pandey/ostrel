import { describe, expect, it, vi } from 'vitest';
import { createIosJvm, type JvmPluginLike } from './jvm';

function plugin(over: Partial<JvmPluginLike> = {}) {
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
    expect(Object.keys(jvm).sort()).toEqual(['call', 'installApk', 'onWebViewEvent', 'setNetworkHandler', 'start', 'status', 'stop', 'uninstallApk']);
  });
});
