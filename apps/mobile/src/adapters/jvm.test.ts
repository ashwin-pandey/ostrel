import { describe, expect, it, vi } from 'vitest';
import { BlockedAddressError, HttpTimeoutError } from '@ostrel/core';
import { createIosJvm, INSTALL_TIMEOUT_MS, readJvmDiagnosticsLog, readJvmRuntimeInfo, type JvmPluginLike } from './jvm';

const installedFromJar = { pkg: 'com.example.ext', name: 'X', versionName: '1.0', versionCode: 3, libVersion: 16, signerSha256: 'ab'.repeat(32), androidPermissions: ['android.permission.INTERNET'], sources: [{ key: '1', name: 'S', lang: 'en', homeUrl: 'https://s.example.invalid' }] };
const inspectedFromJar = { pkg: 'com.example.ext', versionCode: 3, libVersion: 16, signerSha256: 'ab'.repeat(32), androidPermissions: ['android.permission.INTERNET'], sources: [] };
const listeners = new Map<string, (data: unknown) => void>();
const solvedPayload = { callId: 'c1', sourceKey: 's1', url: 'https://example.invalid/a', cookies: [{ name: 'cf_clearance', value: 'v', domain: '.example.invalid', path: '/', secure: true, httpOnly: true }] };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** What the adapter wrote to the diagnostics file through the plugin, one line each. */
const logged = (calls: { method: string; arg: unknown }[]) => calls.filter((c) => c.method === 'log').map((c) => (c.arg as { text: string }).text).join('\n');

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
    netHandler: rec('netHandler', undefined),
    netReply: rec('netReply', undefined),
    netFail: rec('netFail', undefined),
    takeFile: rec('takeFile', undefined),
    log: rec('log', undefined),
    installApk: rec('installApk', { value: installedFromJar }),
    uninstallApk: rec('uninstallApk', undefined),
    inspectApk: rec('inspectApk', { value: inspectedFromJar }),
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
    if (native === 'needsRelaunch') expect(s.detail).toBe('Close and reopen Ostrel to use Android extensions.');
  });

  it('reads as unavailable when the plugin is missing or throws', async () => {
    const s = await createIosJvm(plugin({ status: async () => { throw new Error('plugin not implemented'); } }).p).status();
    expect(s.state).toBe('unavailable');
    expect(JSON.stringify(s)).not.toMatch(/127\.0\.0\.1|token|port/i);
  });

  it('passes the launch id through, and leaves it out when the host reports none', async () => {
    expect(await createIosJvm(plugin({ status: async () => ({ state: 'running', heapMB: 300, launchId: 'L-1' }) }).p).status()).toEqual({ state: 'running', heapLimitMb: 300, launchId: 'L-1' });
    expect(await createIosJvm(plugin({ status: async () => ({ state: 'stopped', launchId: 'L-1' }) }).p).status()).toEqual({ state: 'stopped' });
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'running' }) }).p).status()).launchId).toBeUndefined();
  });

  it('shows why the last start failed: a stopped runtime with a reason reads as error and carries the reason', async () => {
    const reason = 'The Java VM could not be created: JNI_CreateJavaVM failed (-1)';
    expect(await createIosJvm(plugin({ status: async () => ({ state: 'stopped', detail: reason }) }).p).status()).toEqual({ state: 'error', detail: reason });
    expect(await createIosJvm(plugin({ status: async () => ({ state: 'needsRelaunch', detail: reason }) }).p).status()).toEqual({ state: 'error', detail: reason });
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'needsRelaunch' }) }).p).status()).detail).toMatch(/reopen/i);
  });

  it('a runtime that was stopped or lost says in plain words to close and reopen the app, with its own code', async () => {
    const message = 'Close and reopen Ostrel to use Android extensions.';
    const { p } = plugin({ status: async () => ({ state: 'stopped' }), start: async () => { throw Object.assign(new Error(message), { code: 'RESTART_NEEDED' }); } } as never);
    await expect(createIosJvm(p).inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'RESTART_NEEDED', message });
  });

  it('a failed start keeps the native reason on the error instead of a bare "jvm stopped"', async () => {
    const reason = 'The extension server did not become ready in time.';
    const { p } = plugin({ status: async () => ({ state: 'stopped' }), start: async () => { throw Object.assign(new Error(reason), { code: 'START_FAILED' }); } } as never);
    await expect(createIosJvm(p).inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'START_FAILED', message: reason });
  });

  it('an unknown native state reads as error, never as running', async () => {
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'weird' }) }).p).status()).state).toBe('error');
  });
});

describe('createIosJvm call', () => {
  it('uses core call id as the key, so the network requests of the call can be matched to it', async () => {
    const { p, calls } = plugin();
    await createIosJvm(p).call({ pkg: 'p.one', callId: 'core-call-1', method: 'm', args: [] });
    expect((calls.find((x) => x.method === 'call')!.arg as { key: string }).key).toBe('core-call-1');
  });

  it('refuses a second call that reuses the id of one still running', async () => {
    const { p } = plugin({ call: () => new Promise(() => undefined) as never });
    const jvm = createIosJvm(p);
    void jvm.call({ pkg: 'p', callId: 'dup', method: 'm', args: [] });
    await tick();
    await expect(jvm.call({ pkg: 'p', callId: 'dup', method: 'm', args: [] })).rejects.toMatchObject({ code: 'bad_request' });
  });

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
  it('start and stop call the plugin, and start hands over the heap setting', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    await jvm.start();
    await jvm.start({ heapLimitMb: 256 });
    await jvm.stop();
    expect(calls.map((c) => c.method)).toEqual(['start', 'start', 'stop']);
    expect(calls[0]!.arg).toBeUndefined();
    expect(calls[1]!.arg).toEqual({ heapMB: 256 });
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
    expect(Object.keys(jvm).sort()).toEqual(['call', 'fetchImage', 'inspectApk', 'installApk', 'onLoadProgress', 'onWebViewEvent', 'setNetworkHandler', 'start', 'status', 'stop', 'uninstallApk']);
  });
});

describe('web solved relay (J7.1)', () => {
  /** A call in flight, so the adapter knows which package and source the jar's challenge belongs to. */
  async function withCall(jvm: ReturnType<typeof createIosJvm>) {
    void jvm.call({ pkg: 'p.one', sourceKey: 's1', callId: 'core-1', method: 'm', args: [] }).catch(() => {});
    await tick();
  }
  const payload = { ...solvedPayload, callId: 'c7', key: 'core-1', cookies: [{ name: 'cf_clearance', value: 'v', domain: '.example.invalid', path: '/', secure: true, httpOnly: true, expires: 1_900_000_000 }] };
  const pendingCall = () => plugin({ call: (() => new Promise(() => undefined)) as never });

  it('tells core which package and source the solve is for, with the cookies in core own shape (expiry in milliseconds)', async () => {
    const { p } = pendingCall();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onWebViewEvent((e) => void seen.push(e));
    await withCall(jvm);
    listeners.get('webSolved')!(payload);
    await tick();
    expect(seen).toEqual([
      { kind: 'solved', pkg: 'p.one', sourceKey: 's1', url: 'https://example.invalid/a', cookies: [{ name: 'cf_clearance', value: 'v', domain: '.example.invalid', path: '/', secure: true, httpOnly: true, expires: 1_900_000_000_000 }] },
    ]);
  });

  it('a session cookie (no expiry) stays a session cookie', async () => {
    const { p } = pendingCall();
    const jvm = createIosJvm(p);
    const seen: { cookies: { expires: number | null }[] }[] = [];
    jvm.onWebViewEvent(((e: never) => void seen.push(e)) as never);
    await withCall(jvm);
    listeners.get('webSolved')!({ ...payload, cookies: [{ ...payload.cookies[0], expires: null }, { ...payload.cookies[0], name: 'b', expires: undefined }] });
    await tick();
    expect(seen[0]!.cookies.map((c) => c.expires)).toEqual([null, null]);
  });

  it('hands the solve to every listener and acks only after all of them resolved', async () => {
    const { p, calls } = pendingCall();
    const jvm = createIosJvm(p);
    let release!: () => void;
    const seen: unknown[] = [];
    jvm.onWebViewEvent(((e: unknown) => { seen.push(e); return new Promise<void>((r) => (release = r)); }) as never);
    jvm.onWebViewEvent(() => {});
    await withCall(jvm);
    listeners.get('webSolved')!(payload);
    await tick();
    expect(seen).toHaveLength(1);
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);
    release();
    await tick();
    expect(calls.filter((c) => c.method === 'webSolvedAck').map((c) => c.arg)).toEqual([{ callId: 'c7' }]);
  });

  it('does not ack when a listener fails or when nobody listens', async () => {
    const { p, calls } = pendingCall();
    const jvm = createIosJvm(p);
    jvm.onWebViewEvent((() => Promise.reject(new Error('store failed'))) as never);
    await withCall(jvm);
    listeners.get('webSolved')!(payload);
    await tick();
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);

    const none = plugin();
    createIosJvm(none.p);
    await tick();
    expect(listeners.has('webSolved')).toBe(false);
  });

  it('a solve for a call that is not running is dropped without an ack, and says so in the log', async () => {
    const { p, calls } = pendingCall();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onWebViewEvent((e) => void seen.push(e));
    await tick();
    listeners.get('webSolved')!({ ...payload, key: 'gone' });
    await tick();
    expect(seen).toEqual([]);
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);
    expect(logged(calls)).toContain('web.solved dropped reason=unknown-call');
  });

  it('without a key the one running call of that source is used; two candidates are not guessed between', async () => {
    const { p } = pendingCall();
    const jvm = createIosJvm(p);
    const seen: { pkg: string }[] = [];
    jvm.onWebViewEvent(((e: never) => void seen.push(e)) as never);
    await withCall(jvm);
    const noKey: Record<string, unknown> = { ...payload };
    delete noKey.key;
    listeners.get('webSolved')!(noKey);
    await tick();
    expect(seen.map((e) => e.pkg)).toEqual(['p.one']);
    void jvm.call({ pkg: 'p.two', sourceKey: 's1', callId: 'core-2', method: 'm', args: [] }).catch(() => {});
    await tick();
    listeners.get('webSolved')!(noKey);
    await tick();
    expect(seen).toHaveLength(1);
  });

  it('cookies that are not complete are dropped, and a solve with none left is not relayed', async () => {
    const { p } = pendingCall();
    const jvm = createIosJvm(p);
    const seen: { cookies: unknown[] }[] = [];
    jvm.onWebViewEvent(((e: never) => void seen.push(e)) as never);
    await withCall(jvm);
    listeners.get('webSolved')!({ ...payload, cookies: [{ name: 5 }, payload.cookies[0]] });
    listeners.get('webSolved')!({ ...payload, cookies: [{ name: 5 }, 'x'] });
    await tick();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.cookies).toHaveLength(1);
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

  it('logs the relay and the ack without any address, cookie name or value', async () => {
    const { p, calls } = pendingCall();
    const jvm = createIosJvm(p);
    jvm.onWebViewEvent(() => {});
    await withCall(jvm);
    listeners.get('webSolved')!(payload);
    await tick();
    const text = logged(calls);
    expect(text).toMatch(/web\.solved relay cookies=1 listeners=1/);
    expect(text).toMatch(/web\.solved acked ms=\d+/);
    expect(text).not.toMatch(/example\.invalid|cf_clearance|https?:/);
  });
});

describe('diagnostics lines from the JS side (J7 diagnostics)', () => {
  const frame = (over: Record<string, unknown> = {}) => ({ id: 'n1', key: 'core-1', method: 'GET', url: 'https://example.invalid/a', headers: [['Accept', 'x']], timeoutMs: 1000, ...over });
  async function setupNet(handler: Parameters<ReturnType<typeof createIosJvm>['setNetworkHandler']>[0]) {
    const { p, calls } = plugin({ call: (() => new Promise(() => undefined)) as never });
    const jvm = createIosJvm(p);
    jvm.setNetworkHandler(handler);
    void jvm.call({ pkg: 'p.one', sourceKey: 's1', callId: 'core-1', method: 'm', args: [] }).catch(() => {});
    await tick();
    return { jvm, calls };
  }

  it('counts the requests of a call and says whether each carried a Cookie header, never the value', async () => {
    const { calls } = await setupNet(async () => ({ status: 200, headers: { 'Set-Cookie': ['a=1', 'b=2'] } }));
    listeners.get('netRequest')!(frame());
    await tick();
    listeners.get('netRequest')!(frame({ id: 'n2', headers: [['Cookie', 'secret=value']] }));
    await tick();
    const text = logged(calls);
    expect(text).toContain('net call=core-1 n=1 method=GET cookie=no');
    expect(text).toContain('net call=core-1 n=2 method=GET cookie=yes');
    expect(text).not.toContain('secret');
    expect(text).toContain('net answered call=core-1 n=2 status=200 setCookie=2');
  });

  it('a rejected request (HTTP 400 and up) logs its shape, kinds and sizes only, never an address, a name or a value', async () => {
    const body = Buffer.from('s=Secret Name&page=1').toString('base64');
    const { calls } = await setupNet(async () => ({ status: 400, headers: { 'Content-Type': ['application/json; charset=utf-8'] }, body: new TextEncoder().encode('{"error":"Bad Request for https://example.invalid/secret"}') }));
    listeners.get('netRequest')!(frame({ method: 'POST', url: 'https://example.invalid/api?q=Secret+Name&page=2', headers: [['Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8'], ['X-Requested-With', 'XMLHttpRequest']], bodyB64: body }));
    await tick();
    const text = logged(calls);
    expect(text).toMatch(/net rejected call=core-1 n=1 status=400 method=POST req=form reqBytes=20 query=2 headers=2 resp=json respBytes=\d+/);
    expect(text).not.toMatch(/Secret|example\.invalid|https?:|XMLHttpRequest|api/);
  });

  it('a successful request logs no extra line', async () => {
    const { calls } = await setupNet(async () => ({ status: 200, headers: {} }));
    listeners.get('netRequest')!(frame());
    await tick();
    expect(logged(calls)).not.toContain('net rejected');
  });

  it('logs a refused or failed request with its protocol code only', async () => {
    const { calls } = await setupNet(async () => { throw Object.assign(new Error('boom https://example.invalid'), { code: 'blocked' }); });
    listeners.get('netRequest')!(frame());
    await tick();
    const text = logged(calls);
    expect(text).toMatch(/net failed call=core-1 n=1 code=blocked/);
    expect(text).not.toMatch(/example\.invalid|boom/);
  });

  it('a plugin without the log method works as before', async () => {
    const { p } = plugin({ call: (() => new Promise(() => undefined)) as never });
    delete (p as { log?: unknown }).log;
    const jvm = createIosJvm(p);
    jvm.setNetworkHandler(async () => ({ status: 200, headers: {} }));
    void jvm.call({ pkg: 'p.one', callId: 'core-1', method: 'm', args: [] }).catch(() => {});
    await tick();
    listeners.get('netRequest')!(frame());
    await tick();
    expect(true).toBe(true);
  });
});

describe('the diagnostics log for a bug report', () => {
  it('reads the newest lines from the plugin, scrubbed again', async () => {
    const { p, calls } = plugin({ readLog: async (a: unknown) => { calls.push({ method: 'readLog', arg: a }); return { text: 'a line\nopen https://leak.example.invalid/x at /private/var/mobile/y\nok' }; } } as never);
    const text = await readJvmDiagnosticsLog(p);
    expect(calls.find((c) => c.method === 'readLog')!.arg).toEqual({ lines: 200 });
    expect(text).not.toMatch(/leak\.example|\/private|https?:/);
    expect(text).toContain('a line');
  });

  it('is null when the plugin cannot say', async () => {
    const { p } = plugin({ readLog: async () => { throw new Error('plugin not implemented'); } } as never);
    expect(await readJvmDiagnosticsLog(p)).toBeNull();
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
    expect(await readJvmRuntimeInfo(p)).toEqual({ runtimeEmbedded: true, heapSettingMb: 512, footprintMb: 73, availableMb: 1800, restartNeeded: false, state: 'running' });
  });

  it('missing readings stay absent, and a missing plugin reads as no runtime', async () => {
    const some = await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'stopped', runtimeEmbedded: true, heapMB: 256 }) }).p);
    expect(some).toEqual({ runtimeEmbedded: true, heapSettingMb: 256, restartNeeded: false, state: 'stopped' });
    const none = await readJvmRuntimeInfo(plugin({ status: async () => { throw new Error('plugin not implemented'); } }).p);
    expect(none).toEqual({ runtimeEmbedded: false, restartNeeded: false });
  });

  it('carries the jar version when it is a plain version string, and drops anything else', async () => {
    expect((await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, serverVersion: '1.2.3-abc' }) }).p)).serverVersion).toBe('1.2.3-abc');
    expect((await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, serverVersion: 'x /private/y https://h' }) }).p)).serverVersion).toBeUndefined();
  });

  it('carries no path, address, port or token', async () => {
    const info = await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, heapMB: 512, footprintMB: 1, availableMB: 2 }) }).p);
    expect(Object.keys(info).join(',')).not.toMatch(/path|url|port|token|host|address/i);
  });
});

describe('network frames to the TS handler (J2.3)', () => {
  const frame = (over: Record<string, unknown> = {}) => ({ id: 'n1', key: 'K', method: 'GET', url: 'https://example.invalid/a', headers: [['Accept', 'x'], ['Accept', 'y']], timeoutMs: 1000, ...over });
  /** Starts a call so the adapter knows which package and source key a network request belongs to. */
  async function withCall(jvm: ReturnType<typeof createIosJvm>, calls: { method: string; arg: unknown }[], hang = true) {
    void hang;
    const pending = jvm.call({ pkg: 'p.one', sourceKey: 's1', method: 'm', args: [] });
    await tick();
    const key = (calls.find((c) => c.method === 'call')!.arg as { key: string }).key;
    return { pending, key };
  }
  const fire = (name: string, data: unknown) => listeners.get(name)!(data);
  const replies = (calls: { method: string; arg: unknown }[]) => calls.filter((c) => c.method === 'netReply').map((c) => c.arg as Record<string, unknown>);
  const fails = (calls: { method: string; arg: unknown }[]) => calls.filter((c) => c.method === 'netFail').map((c) => c.arg as Record<string, unknown>);

  function setup(handler: Parameters<ReturnType<typeof createIosJvm>['setNetworkHandler']>[0]) {
    let resolveCall!: (v: { value: unknown }) => void;
    const { p, calls } = plugin({ call: ((a: unknown) => { calls.push({ method: 'call', arg: a }); return new Promise((r) => (resolveCall = r)); }) as never });
    const jvm = createIosJvm(p);
    jvm.setNetworkHandler(handler);
    return { jvm, calls, finish: () => resolveCall({ value: 1 }) };
  }

  it('enables the native handler only while a handler is set, and listens only then', async () => {
    const { p, calls } = plugin();
    const jvm = createIosJvm(p);
    expect(listeners.has('netRequest')).toBe(false);
    jvm.setNetworkHandler(async () => ({ status: 200, headers: {} }));
    await tick();
    expect(calls.filter((c) => c.method === 'netHandler').map((c) => c.arg)).toEqual([{ enabled: true }]);
    expect(listeners.has('netRequest')).toBe(true);
    jvm.setNetworkHandler(null);
    await tick();
    expect(calls.filter((c) => c.method === 'netHandler').map((c) => c.arg)).toEqual([{ enabled: true }, { enabled: false }]);
    expect(listeners.has('netRequest')).toBe(false);
  });

  it('answers a request through the handler with pkg, sourceKey, callId, joined headers and a body', async () => {
    const seen: unknown[] = [];
    const { jvm, calls, finish } = setup(async (req) => { seen.push(req); return { status: 201, headers: { 'Set-Cookie': ['a=1', 'b=2'], 'X': ['y'] }, body: new Uint8Array([104, 105]) }; });
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key, method: 'POST', bodyB64: 'aGk=' }));
    await tick();
    const req = seen[0] as { pkg: string; sourceKey: string; callId: string; method: string; url: string; headers: Record<string, string>; body: Uint8Array };
    expect(req).toMatchObject({ pkg: 'p.one', sourceKey: 's1', callId: key, method: 'POST', url: 'https://example.invalid/a', headers: { Accept: 'x, y' } });
    expect([...req.body]).toEqual([104, 105]);
    expect(replies(calls)).toEqual([{ id: 'n1', status: 201, headers: [['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2'], ['X', 'y']], finalUrl: 'https://example.invalid/a', bodyB64: 'aGk=' }]);
    finish();
  });

  it('refuses methods other than GET, POST and HEAD, bad shapes, unknown calls and oversized bodies without calling the handler', async () => {
    const handler = vi.fn(async () => ({ status: 200, headers: {} }));
    const { jvm, calls, finish } = setup(handler);
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key, method: 'PUT' }));
    fire('netRequest', frame({ id: 'n2', key, method: 5 }));
    fire('netRequest', frame({ id: 'n3', key: 'nope' }));
    fire('netRequest', frame({ id: 'n4', key, bodyB64: 'A'.repeat(3_000_000) }));
    fire('netRequest', frame({ id: 'n5', key, headers: 'x' }));
    await tick();
    expect(handler).not.toHaveBeenCalled();
    expect(fails(calls).map((f) => [f.id, f.code])).toEqual([['n1', 'unsupported_method'], ['n3', 'blocked'], ['n4', 'too_large']]);
    finish();
  });

  it('maps handler errors onto protocol codes', async () => {
    const errors = [new BlockedAddressError('private'), new HttpTimeoutError('slow'), Object.assign(new Error('x'), { name: 'AbortError' }), new Error('boom')];
    let i = 0;
    const { jvm, calls, finish } = setup(async () => { throw errors[i++]; });
    const { key } = await withCall(jvm, calls);
    await tick();
    for (let n = 0; n < 4; n++) fire('netRequest', frame({ id: `e${n}`, key }));
    await tick();
    expect(fails(calls).map((f) => f.code)).toEqual(['blocked', 'timeout', 'aborted', 'network']);
    finish();
  });

  it('a response that points at a body file is handed to the host by its app-relative path, with no inline body', async () => {
    const { jvm, calls, finish } = setup(async () => ({ status: 200, headers: { 'Content-Type': ['image/png'] }, body: new Uint8Array(), bodyPath: 'jvm-net/abc' }));
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key }));
    await tick();
    expect(replies(calls)).toEqual([{ id: 'n1', status: 200, headers: [['Content-Type', 'image/png']], finalUrl: 'https://example.invalid/a', bodyPath: 'jvm-net/abc' }]);
    expect(fails(calls)).toEqual([]);
    finish();
  });

  it('a body path outside jvm-net is refused, not forwarded', async () => {
    const { jvm, calls, finish } = setup(async () => ({ status: 200, headers: {}, bodyPath: '../db/ostrel.sqlite' }));
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key }));
    await tick();
    expect(replies(calls)).toEqual([]);
    expect(fails(calls)).toEqual([{ id: 'n1', code: 'internal', message: expect.stringMatching(/body path/i) }]);
    finish();
  });

  it('netAbort aborts the handler signal, and nothing is sent back for it', async () => {
    let signal!: AbortSignal;
    let release!: () => void;
    const { jvm, calls, finish } = setup((_req, o) => { signal = o.signal; return new Promise((r) => (release = () => r({ status: 200, headers: {} }))); });
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key }));
    await tick();
    fire('netAbort', { id: 'n1' });
    expect(signal.aborted).toBe(true);
    release();
    await tick();
    expect(replies(calls)).toEqual([]);
    expect(fails(calls)).toEqual([]);
    finish();
  });

  it('removing the handler aborts requests in flight', async () => {
    let signal!: AbortSignal;
    const { jvm, calls, finish } = setup((_req, o) => { signal = o.signal; return new Promise(() => {}); });
    const { key } = await withCall(jvm, calls);
    await tick();
    fire('netRequest', frame({ key }));
    await tick();
    jvm.setNetworkHandler(null);
    expect(signal.aborted).toBe(true);
    finish();
  });
});

describe('install and uninstall through the jar (J5 side)', () => {
  const req = { path: 'tmp/a.apk', sha256: 'cd'.repeat(32), pkg: 'com.example.ext' };

  it('sends path, sha256 and pkg and maps the jar answer to JvmInstalled', async () => {
    const { p, calls } = plugin();
    const out = await createIosJvm(p).installApk(req);
    expect(calls.find((c) => c.method === 'installApk')!.arg).toEqual({ ...req, timeoutMs: INSTALL_TIMEOUT_MS });
    expect(out).toEqual({ pkg: 'com.example.ext', versionCode: 3, libVersion: 16, signerSha256: 'ab'.repeat(32), androidPermissions: ['android.permission.INTERNET'], sources: [{ key: '1', name: 'S', lang: 'en', homeUrl: 'https://s.example.invalid' }] });
  });

  it('refuses a request without a pkg before anything is sent', async () => {
    const { p, calls } = plugin();
    await expect(createIosJvm(p).installApk({ path: 'a.apk', sha256: 'cd'.repeat(32) } as never)).rejects.toThrow(/pkg/i);
    expect(calls).toHaveLength(0);
  });

  it('fails closed when the runtime does not report the signer, lib version or sources', async () => {
    for (const bad of [
      { ...installedFromJar, signerSha256: undefined },
      { ...installedFromJar, signerSha256: 'short' },
      { ...installedFromJar, libVersion: undefined },
      { ...installedFromJar, versionCode: 'x' },
      { ...installedFromJar, sources: 'nope' },
      { ...installedFromJar, sources: [{ key: 1 }] },
      null,
    ]) {
      const { p } = plugin({ installApk: async () => ({ value: bad }) });
      await expect(createIosJvm(p).installApk(req)).rejects.toMatchObject({ code: 'internal' });
    }
  });

  it('keeps the plugin error code (bad_request for a wrong hash, for example)', async () => {
    const { p } = plugin({ installApk: async () => { throw Object.assign(new Error('sha256 does not match the file'), { code: 'bad_request' }); } });
    await expect(createIosJvm(p).installApk(req)).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('uninstall sends the pkg and refuses an empty one', async () => {
    const { p, calls } = plugin();
    await createIosJvm(p).uninstallApk('com.example.ext');
    expect(calls.find((c) => c.method === 'uninstallApk')!.arg).toEqual({ pkg: 'com.example.ext' });
    await expect(createIosJvm(p).uninstallApk('')).rejects.toThrow(/pkg/i);
  });

  it('inspect sends only the path and maps the verified facts, with no sources', async () => {
    const { p, calls } = plugin();
    const out = await createIosJvm(p).inspectApk({ path: 'tmp/a.apk' });
    expect(calls.find((c) => c.method === 'inspectApk')!.arg).toEqual({ path: 'tmp/a.apk' });
    expect(out).toEqual({ pkg: 'com.example.ext', versionCode: 3, libVersion: 16, signerSha256: 'ab'.repeat(32), androidPermissions: ['android.permission.INTERNET'], sources: [] });
  });

  it('inspect fails closed without a verified signer or a package id', async () => {
    for (const bad of [{ ...inspectedFromJar, signerSha256: undefined }, { ...inspectedFromJar, pkg: undefined }, { ...inspectedFromJar, pkg: 'bad pkg' }, { ...inspectedFromJar, libVersion: undefined }]) {
      const { p } = plugin({ inspectApk: async () => ({ value: bad }) });
      await expect(createIosJvm(p).inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'internal' });
    }
  });

  it('inspect keeps the plugin error code (a failed signature, for example)', async () => {
    const { p } = plugin({ inspectApk: async () => { throw Object.assign(new Error('signature did not verify'), { code: 'bad_request' }); } });
    await expect(createIosJvm(p).inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('install refuses an answer for a different package than the one asked for, and accepts one without a pkg field', async () => {
    const { p } = plugin({ installApk: async () => ({ value: { ...installedFromJar, pkg: 'other.pkg' } }) });
    await expect(createIosJvm(p).installApk(req)).rejects.toMatchObject({ code: 'internal' });
    const { pkg: _omit, ...withoutPkg } = installedFromJar;
    void _omit;
    const q = plugin({ installApk: async () => ({ value: withoutPkg }) });
    expect((await createIosJvm(q.p).installApk(req)).pkg).toBe('com.example.ext');
  });
});

describe('fetchImage through the jar (J6.2)', () => {
  const req = { pkg: 'p.one', sourceKey: 's1', callId: 'img-1', url: 'https://img.example.invalid/1.png', headers: { referer: 'https://example.invalid/' } };

  it('calls the jar method fetchImage under core call id, moves the jar file into app storage and returns its path and mime', async () => {
    const { p, calls } = plugin({ call: async (a: unknown) => { calls.push({ method: 'call', arg: a }); return { value: { file: 'img123.bin', mime: 'image/png' } }; } } as never);
    const out = await createIosJvm(p).fetchImage(req);
    const c = calls.find((x) => x.method === 'call')!.arg as Record<string, unknown>;
    expect(c).toMatchObject({ key: 'img-1', pkg: 'p.one', sourceKey: 's1', method: 'fetchImage', args: [{ url: req.url, headers: req.headers }] });
    const take = calls.find((x) => x.method === 'takeFile')!.arg as { file: string; to: string };
    expect(take.file).toBe('img123.bin');
    expect(take.to).toMatch(/^jvm-img\/[A-Za-z0-9-]+$/);
    expect(out).toEqual({ path: take.to, mime: 'image/png' });
  });

  it('refuses a file name that is not plain and a missing mime, and takes no file for them', async () => {
    for (const value of [{ file: '../x', mime: 'image/png' }, { file: 'a/b', mime: 'image/png' }, { file: '..', mime: 'image/png' }, { file: 'ok.bin' }, null, 'x']) {
      const { p, calls } = plugin({ call: async () => ({ value }) } as never);
      await expect(createIosJvm(p).fetchImage(req)).rejects.toMatchObject({ code: 'internal' });
      expect(calls.some((x) => x.method === 'takeFile')).toBe(false);
    }
  });

  it('a jar without fetchImage (code unsupported) rejects with unsupported so core falls back to the gateway', async () => {
    const { p } = plugin({ call: async () => { throw Object.assign(new Error('method fetchImage is not supported'), { code: 'unsupported' }); } } as never);
    await expect(createIosJvm(p).fetchImage(req)).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('keeps the protocol code of other failures (a blocked host stays net_error, a timeout stays timeout)', async () => {
    for (const code of ['net_error', 'timeout', 'source_error']) {
      const { p } = plugin({ call: async () => { throw Object.assign(new Error('x'), { code }); } } as never);
      await expect(createIosJvm(p).fetchImage(req)).rejects.toMatchObject({ code });
    }
  });

  it('the requests the jar makes for the image reach the handler under the same call id', async () => {
    let resolveCall!: (v: unknown) => void;
    const { p, calls } = plugin({ call: ((a: unknown) => { calls.push({ method: 'call', arg: a }); return new Promise((r) => (resolveCall = r)); }) as never });
    const jvm = createIosJvm(p);
    const seen: { callId?: string; pkg: string; sourceKey?: string }[] = [];
    jvm.setNetworkHandler(async (r) => { seen.push(r); return { status: 200, headers: {} }; });
    const pending = jvm.fetchImage(req);
    await tick();
    listeners.get('netRequest')!({ id: 'n9', key: 'img-1', method: 'GET', url: req.url, headers: [] });
    await tick();
    expect(seen).toEqual([expect.objectContaining({ callId: 'img-1', pkg: 'p.one', sourceKey: 's1' })]);
    resolveCall({ value: { file: 'i.bin', mime: 'image/png' } });
    await expect(pending).resolves.toMatchObject({ mime: 'image/png' });
  });

  it('abort cancels the native call and rejects with AbortError; no file is taken', async () => {
    const { p, calls } = plugin({ call: (() => new Promise(() => undefined)) as never });
    const ac = new AbortController();
    const pending = createIosJvm(p).fetchImage(req, { signal: ac.signal });
    await tick();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.some((x) => x.method === 'cancel' && (x.arg as { key: string }).key === 'img-1')).toBe(true);
    expect(calls.some((x) => x.method === 'takeFile')).toBe(false);
  });

  it('a budget longer than the cap is capped at 120 s', async () => {
    const { p, calls } = plugin({ call: async (a: unknown) => { calls.push({ method: 'call', arg: a }); return { value: { file: 'i.bin', mime: 'image/png' } }; } } as never);
    await createIosJvm(p).fetchImage({ ...req, budgetMs: 999_999 });
    expect((calls.find((x) => x.method === 'call')!.arg as { timeoutMs: number }).timeoutMs).toBe(120_000);
  });
});

describe('the runtime starts on demand for work that does not come through core runner', () => {
  const stopped = { status: async () => ({ state: 'stopped', heapMB: 512 }) };
  it('inspectApk, installApk and fetchImage start a stopped runtime first, exactly once for concurrent work', async () => {
    const { p, calls } = plugin({ ...stopped, call: async (a: unknown) => { calls.push({ method: 'call', arg: a }); return { value: { file: 'i.bin', mime: 'image/png' } }; } } as never);
    const jvm = createIosJvm(p);
    await Promise.all([jvm.inspectApk({ path: 'a.apk' }), jvm.installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' }), jvm.fetchImage({ pkg: 'p', url: 'https://i.example.invalid/1', headers: {}, callId: 'c' })]);
    const order = calls.map((c) => c.method);
    expect(order.filter((m) => m === 'start')).toHaveLength(1);
    expect(order.indexOf('start')).toBeLessThan(order.indexOf('inspectApk'));
    expect(order.indexOf('start')).toBeLessThan(order.indexOf('installApk'));
    expect(order.indexOf('start')).toBeLessThan(order.indexOf('call'));
  });

  it('a running runtime is not started again', async () => {
    const { p, calls } = plugin({ status: async () => ({ state: 'running' }) });
    await createIosJvm(p).inspectApk({ path: 'a.apk' });
    expect(calls.some((c) => c.method === 'start')).toBe(false);
  });

  it('a build without the runtime says so with the unavailable code and sends nothing else', async () => {
    const { p, calls } = plugin({ status: async () => ({ state: 'stopped', runtimeEmbedded: false }) });
    await expect(createIosJvm(p).inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'unavailable' });
    expect(calls.map((c) => c.method)).toEqual([]);
  });

  it('a failed start is not remembered: the next piece of work tries again', async () => {
    let n = 0;
    const { p, calls } = plugin({ ...stopped, start: async () => { n++; if (n === 1) throw Object.assign(new Error('restart limit'), { code: 'START_FAILED' }); return { state: 'running' }; } } as never);
    const jvm = createIosJvm(p);
    await expect(jvm.inspectApk({ path: 'a.apk' })).rejects.toMatchObject({ code: 'START_FAILED' });
    await jvm.inspectApk({ path: 'a.apk' });
    expect(calls.filter((c) => c.method === 'inspectApk')).toHaveLength(1);
  });
});

describe('the long first load of an extension', () => {
  it('asks the host for the five minute load budget', async () => {
    expect(INSTALL_TIMEOUT_MS).toBe(300_000);
    const { p, calls } = plugin({ status: async () => ({ state: 'running' }) });
    await createIosJvm(p).installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' });
    expect(calls.find((c) => c.method === 'installApk')!.arg).toMatchObject({ pkg: 'com.example.ext', timeoutMs: 300_000 });
  });

  it('keeps the screen awake while the package is prepared, and lets go afterwards, also when it fails', async () => {
    const events: string[] = [];
    const keepAwake = async (on: boolean) => void events.push(`awake ${on}`);
    const { p } = plugin({ status: async () => ({ state: 'running' }) });
    await createIosJvm(p, { keepAwake }).installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' });
    expect(events).toEqual(['awake true', 'awake false']);
    events.length = 0;
    const failing = plugin({ status: async () => ({ state: 'running' }), installApk: async () => { throw Object.assign(new Error('x'), { code: 'timeout' }); } } as never);
    await expect(createIosJvm(failing.p, { keepAwake }).installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' })).rejects.toMatchObject({ code: 'timeout' });
    expect(events).toEqual(['awake true', 'awake false']);
  });

  it('two installs at once keep the screen awake until the last one ends', async () => {
    const events: string[] = [];
    const releases: (() => void)[] = [];
    const { p } = plugin({ status: async () => ({ state: 'running' }), installApk: () => new Promise((r) => releases.push(() => r({ value: installedFromJar }))) } as never);
    const jvm = createIosJvm(p, { keepAwake: async (on: boolean) => void events.push(`awake ${on}`) });
    const a = jvm.installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' });
    const b = jvm.installApk({ path: 'b.apk', sha256: 'x', pkg: 'com.example.ext' });
    await tick();
    releases[0]!();
    await a;
    expect(events).toEqual(['awake true']);
    releases[1]!();
    await b;
    expect(events).toEqual(['awake true', 'awake false']);
  });

  it('a keep-awake that fails never fails the install', async () => {
    const { p } = plugin({ status: async () => ({ state: 'running' }) });
    await expect(createIosJvm(p, { keepAwake: async () => { throw new Error('no'); } }).installApk({ path: 'a.apk', sha256: 'x', pkg: 'com.example.ext' })).resolves.toBeDefined();
  });

  it('passes the host progress reports to listeners, and listens to the plugin only while someone does', async () => {
    const { p } = plugin();
    const jvm = createIosJvm(p);
    expect(listeners.has('loadProgress')).toBe(false);
    const seen: unknown[] = [];
    const off = jvm.onLoadProgress((e) => seen.push(e));
    await tick();
    listeners.get('loadProgress')!({ pkg: 'com.example.ext', step: 'converting', elapsedMs: 45_000 });
    expect(seen).toEqual([{ pkg: 'com.example.ext', step: 'converting', elapsedMs: 45_000 }]);
    off();
    await tick();
    expect(listeners.has('loadProgress')).toBe(false);
  });

  it('ignores a report that is not a package, a known step and a whole non-negative time', async () => {
    const { p } = plugin();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onLoadProgress((e) => seen.push(e));
    await tick();
    const fire = listeners.get('loadProgress')!;
    for (const bad of [null, 'x', { pkg: 'com.example.ext', step: 'other', elapsedMs: 1 }, { pkg: '../x', step: 'starting', elapsedMs: 1 }, { pkg: 'a.b', step: 'starting', elapsedMs: -1 }, { pkg: 'a.b', step: 'starting', elapsedMs: 1.5 }, { pkg: 'a.b', step: 'starting' }]) fire(bad);
    expect(seen).toEqual([]);
  });

  it('a listener that throws does not stop the others', async () => {
    const { p } = plugin();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onLoadProgress(() => { throw new Error('bad listener'); });
    jvm.onLoadProgress((e) => seen.push(e));
    await tick();
    listeners.get('loadProgress')!({ pkg: 'a.b', step: 'starting', elapsedMs: 5000 });
    expect(seen).toHaveLength(1);
  });
});

describe('status: how many calls the jar runs at once', () => {
  const running = (extra: Record<string, unknown>) => createIosJvm(plugin({ status: async () => ({ state: 'running', heapMB: 512, ...extra }) }).p).status();
  it('is passed on while running, so core sizes its gate to it', async () => {
    expect((await running({ maxCalls: 6 })).maxCalls).toBe(6);
  });
  it('is clamped to 1 through 8, and ignored when it is not a whole number', async () => {
    expect((await running({ maxCalls: 500 })).maxCalls).toBe(8);
    expect((await running({ maxCalls: 0 })).maxCalls).toBe(1);
    expect((await running({ maxCalls: 2.5 })).maxCalls).toBeUndefined();
    expect((await running({ maxCalls: 'many' })).maxCalls).toBeUndefined();
    expect((await running({})).maxCalls).toBeUndefined();
  });
  it('is not reported while the runtime is not running', async () => {
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'stopped', maxCalls: 4 }) }).p).status()).maxCalls).toBeUndefined();
  });
});

describe('what the runtime says about an APK is bounded (S-06)', () => {
  const answer = (over: Record<string, unknown>) => ({ ...installedFromJar, ...over });
  const inspect = (over: Record<string, unknown>) => createIosJvm(plugin({ inspectApk: async () => ({ value: answer(over) }) } as never).p).inspectApk({ path: 'a.apk' });
  const refused = (over: Record<string, unknown>) => expect(inspect(over)).rejects.toMatchObject({ code: 'internal' });

  it.each([[Number.NaN], [Number.POSITIVE_INFINITY], [-1], [1.5], [2 ** 31], [Number.MAX_SAFE_INTEGER + 2]])('versionCode %s is refused', async (n) => {
    await refused({ versionCode: n });
  });
  it.each([[Number.NaN], [-4], [3.5], [100_000]])('libVersion %s is refused', async (n) => {
    await refused({ libVersion: n });
  });
  it('the largest Android version code and zero are fine', async () => {
    expect((await inspect({ versionCode: 2_147_483_647 })).versionCode).toBe(2_147_483_647);
    expect((await inspect({ versionCode: 0 })).versionCode).toBe(0);
  });
  it('a source key that is empty or too long is refused (a cut key would name another source), a long name is cut', async () => {
    await refused({ sources: [{ key: '', name: 'S', lang: 'en' }] });
    await refused({ sources: [{ key: 'k'.repeat(129), name: 'S', lang: 'en' }] });
    const out = await inspect({ sources: [{ key: 'k', name: 'N'.repeat(500), lang: 'en' }] });
    expect(out.sources[0]!.name).toHaveLength(200);
  });
  it('a language that is not a plain code is refused', async () => {
    await refused({ sources: [{ key: 'k', name: 'S', lang: 'en US/../x' }] });
    await refused({ sources: [{ key: 'k', name: 'S', lang: 'l'.repeat(17) }] });
  });
  it('at most 500 sources are taken', async () => {
    const many = Array.from({ length: 800 }, (_, i) => ({ key: `k${i}`, name: 'S', lang: 'en' }));
    expect((await inspect({ sources: many })).sources).toHaveLength(500);
  });
  it('a home address is kept only when it is a plain http or https address of reasonable length', async () => {
    const homes = ['https://ok.example.invalid/', 'http://ok.example.invalid/', 'javascript:alert(1)', 'ftp://x.example.invalid/', 'file:///etc/passwd', 'data:text/html,x', `https://x.example.invalid/${'a'.repeat(3000)}`, 'not a url'];
    const out = await inspect({ sources: homes.map((homeUrl, i) => ({ key: `k${i}`, name: 'S', lang: 'en', homeUrl })) });
    expect(out.sources.map((s) => s.homeUrl)).toEqual(['https://ok.example.invalid/', 'http://ok.example.invalid/', undefined, undefined, undefined, undefined, undefined, undefined]);
  });
  it('permissions are bounded in number and length, and anything but text is dropped', async () => {
    const perms = [...Array.from({ length: 300 }, (_, i) => `android.permission.P${i}`), 'x'.repeat(500)];
    const out = await inspect({ androidPermissions: perms });
    expect(out.androidPermissions).toHaveLength(200);
    expect(out.androidPermissions!.every((p) => p.length <= 200)).toBe(true);
    expect((await inspect({ androidPermissions: ['android.permission.INTERNET', 5, 'x'.repeat(500)] })).androidPermissions).toEqual(['android.permission.INTERNET']);
  });
  it('the memory readings of the runtime are finite and not negative', async () => {
    const info = await readJvmRuntimeInfo(plugin({ status: async () => ({ state: 'running', runtimeEmbedded: true, heapMB: Number.NaN, footprintMB: -5, availableMB: Number.POSITIVE_INFINITY }) }).p);
    expect(info.heapSettingMb).toBeUndefined();
    expect(info.footprintMb).toBeUndefined();
    expect(info.availableMb).toBeUndefined();
  });
  it('the status heap setting must be a sensible number, and the launch id a short plain string', async () => {
    expect((await createIosJvm(plugin({ status: async () => ({ state: 'running', heapMB: -3, launchId: 'x'.repeat(200) }) }).p).status())).toEqual({ state: 'running' });
  });
});

describe('challenge solve events for core (the call clock)', () => {
  const pending = () => plugin({ call: (() => new Promise(() => undefined)) as never });
  async function withCall(jvm: ReturnType<typeof createIosJvm>, key = 'core-1') {
    void jvm.call({ pkg: 'p.one', sourceKey: 's1', callId: key, method: 'm', args: [] }).catch(() => {});
    await tick();
  }

  it('relays the host solve edges as solve events under core own call id', async () => {
    const { p } = pending();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onWebViewEvent((e) => void seen.push(e));
    await withCall(jvm);
    expect(listeners.has('solveState')).toBe(true);
    listeners.get('solveState')!({ key: 'core-1', state: 'started' });
    listeners.get('solveState')!({ key: 'core-1', state: 'ended' });
    expect(seen).toEqual([
      { kind: 'solve', callId: 'core-1', state: 'started' },
      { kind: 'solve', callId: 'core-1', state: 'ended' },
    ]);
  });

  it('an end for a call that already finished is still relayed (core tolerates it), a start for an unknown call is not', async () => {
    const { p } = pending();
    const jvm = createIosJvm(p);
    const seen: { state: string }[] = [];
    jvm.onWebViewEvent(((e: never) => void seen.push(e)) as never);
    await tick();
    listeners.get('solveState')!({ key: 'gone', state: 'started' });
    expect(seen).toEqual([]);
    listeners.get('solveState')!({ key: 'gone', state: 'ended' });
    expect(seen.map((e) => e.state)).toEqual(['ended']);
  });

  it('ignores a payload that is not a key and a known state', async () => {
    const { p } = pending();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onWebViewEvent((e) => void seen.push(e));
    await withCall(jvm);
    const fire = listeners.get('solveState')!;
    for (const bad of [null, 'x', { key: 5, state: 'started' }, { key: 'core-1', state: 'paused' }, { state: 'started' }, { key: '', state: 'started' }]) fire(bad);
    expect(seen).toEqual([]);
  });

  it('needs no ack and does not touch the solved relay', async () => {
    const { p, calls } = pending();
    const jvm = createIosJvm(p);
    jvm.onWebViewEvent(() => {});
    await withCall(jvm);
    listeners.get('solveState')!({ key: 'core-1', state: 'started' });
    await tick();
    expect(calls.some((c) => c.method === 'webSolvedAck')).toBe(false);
  });

  it('listens to the plugin only while someone listens', async () => {
    const { p } = pending();
    const jvm = createIosJvm(p);
    expect(listeners.has('solveState')).toBe(false);
    const off = jvm.onWebViewEvent(() => {});
    await tick();
    expect(listeners.has('solveState')).toBe(true);
    off();
    await tick();
    expect(listeners.has('solveState')).toBe(false);
  });

  it('a listener that throws does not stop the others', async () => {
    const { p } = pending();
    const jvm = createIosJvm(p);
    const seen: unknown[] = [];
    jvm.onWebViewEvent(() => { throw new Error('bad listener'); });
    jvm.onWebViewEvent((e) => void seen.push(e));
    await withCall(jvm);
    listeners.get('solveState')!({ key: 'core-1', state: 'started' });
    expect(seen).toHaveLength(1);
  });

  it('logs the edges without any address', async () => {
    const { p, calls } = pending();
    const jvm = createIosJvm(p);
    jvm.onWebViewEvent(() => {});
    await withCall(jvm);
    listeners.get('solveState')!({ key: 'core-1', state: 'started' });
    expect(logged(calls)).toMatch(/solve started call=core-1/);
  });
});
