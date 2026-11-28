import { describe, expect, it } from 'vitest';
import type { HostApi } from '@ostrel/source-runtime';
import { createCore } from '../core';
import type { SourceInfo } from '../core-api';
import { createCallBudget } from '../net/budget';
import { createGateway } from '../net/gateway';
import type { SourcePkg } from '../model';
import { createFakePorts } from '../testing/fakes';
import { createHostApi, MAX_LOG_BYTES, MAX_STORAGE_BYTES, type LogLine } from './host-api';

const ok = (body: string | Uint8Array = 'ok', headers: Record<string, string[]> = {}) => ({ status: 200, headers, body: typeof body === 'string' ? new TextEncoder().encode(body) : body });
type Fn = (ctx: { signal: AbortSignal }, ...args: unknown[]) => unknown;
const ctx = () => ({ signal: new AbortController().signal });

async function setup(permissions: SourcePkg['permissions'] = ['net', 'storage']) {
  const ports = createFakePorts();
  await createCore(ports);
  await ports.db.exec(
    "INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (1,'com.example.a',1,1,?,'safe','[]','[]',?,1)",
    ['c'.repeat(64), 'a'.repeat(64)],
  );
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'a','A','en'),(2,1,'b','B','en')");
  const lines: LogLine[] = [];
  const pkg = { id: 1, domains: ['fixture.example.invalid'], permissions } as SourcePkg;
  const make = (sourceId = 1, over: { budget?: ReturnType<typeof createCallBudget> } = {}): HostApi =>
    createHostApi({ gateway: createGateway(ports), db: ports.db, source: { id: sourceId } as SourceInfo, pkg, budget: over.budget ?? createCallBudget(), log: (l) => lines.push(l) });
  const fn = (api: HostApi, ns: string, name: string) => (api[ns]?.[name] ?? (() => { throw new Error(`no ${ns}.${name}`); })) as Fn;
  return { ports, make, lines, fn };
}

describe('host api: which namespaces exist', () => {
  it('only the ones the declared permissions allow', async () => {
    const both = await setup(['net', 'storage']);
    expect(Object.keys(both.make()).sort()).toEqual(['crypto', 'http', 'log', 'storage']);
    const net = await setup(['net']);
    expect(Object.keys(net.make()).sort()).toEqual(['crypto', 'http', 'log']);
    const none = await setup([]);
    expect(Object.keys(none.make()).sort()).toEqual(['crypto', 'log']);
    const cookiesOnly = await setup(['cookies']);
    expect(Object.keys(cookiesOnly.make()).sort()).toEqual(['crypto', 'log']);
  });

  it('exposes exactly the documented functions and nothing else', async () => {
    const { make } = await setup();
    const shape = Object.fromEntries(Object.entries(make()).map(([ns, fns]) => [ns, Object.keys(fns).sort()]));
    expect(shape).toEqual({
      http: ['request'],
      storage: ['get', 'remove', 'set'],
      crypto: ['base64Decode', 'base64Encode', 'md5Hex', 'sha256Hex'],
      log: ['write'],
    });
  });
});

describe('host api: http.request', () => {
  it('goes through the gateway and returns status, headers, text body and final url', async () => {
    const { ports, make, fn } = await setup();
    ports.http.route(() => true, () => ok('héllo', { 'Content-Type': ['text/html'], 'Set-Cookie': ['a=1', 'b=2'] }));
    const res = (await fn(make(), 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/p?q=1' })) as { status: number; headers: Record<string, string[]>; body: string; url: string };
    expect(res).toMatchObject({ status: 200, body: 'héllo', url: 'https://fixture.example.invalid/p?q=1' });
    expect(res.headers['Content-Type']).toEqual(['text/html']);
    expect(res.headers['Set-Cookie']).toEqual(['a=1', 'b=2']);
  });

  it('invalid UTF-8 is replaced, not thrown', async () => {
    const { ports, make, fn } = await setup();
    ports.http.route(() => true, () => ok(new Uint8Array([0x61, 0xff, 0x62])));
    const res = (await fn(make(), 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/' })) as { body: string };
    expect(res.body).toBe('a�b');
  });

  it('POST bodies are sent as UTF-8 bytes; method and headers pass through the gateway rules', async () => {
    const { ports, make, fn } = await setup();
    ports.http.route(() => true, () => ok());
    await fn(make(), 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/', method: 'POST', body: 'é=1', headers: { 'X-A': '1', Cookie: 'no' } });
    const sent = ports.http.calls[0];
    expect(sent?.method).toBe('POST');
    expect(Array.from(sent?.body ?? [])).toEqual(Array.from(new TextEncoder().encode('é=1')));
    expect(sent?.headers).toEqual({ 'x-a': '1' });
  });

  it('saveTo is never forwarded from the host api', async () => {
    const { ports, make, fn } = await setup();
    ports.http.route(() => true, () => ok());
    await fn(make(), 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/', saveTo: 'cache/evil.bin' });
    expect(ports.http.calls[0]?.saveTo).toBeUndefined();
  });

  it('malformed requests are rejected before anything is sent', async () => {
    const { ports, make, fn } = await setup();
    const request = fn(make(), 'http', 'request');
    for (const bad of [undefined, null, 'https://x', 42, {}, { url: 5 }, { url: 'https://fixture.example.invalid/', method: 'DELETE' }, { url: 'https://fixture.example.invalid/', headers: { a: 1 } }, { url: 'https://fixture.example.invalid/', body: 5 }, { url: 'https://fixture.example.invalid/', headers: 'x' }]) {
      await expect(Promise.resolve().then(() => request(ctx(), bad)), JSON.stringify(bad)).rejects.toThrow();
    }
    expect(ports.http.calls).toEqual([]);
  });

  it('a request body above 2 MB is rejected', async () => {
    const { ports, make, fn } = await setup();
    await expect(Promise.resolve().then(() => fn(make(), 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/', method: 'POST', body: 'x'.repeat(2 * 1024 * 1024 + 1) }))).rejects.toThrow(/too large/i);
    expect(ports.http.calls).toEqual([]);
  });

  it('gateway refusals reach the source as readable errors (domain, budget)', async () => {
    const { ports, make, fn } = await setup();
    ports.http.route(() => true, () => ok());
    await expect(Promise.resolve().then(() => fn(make(), 'http', 'request')(ctx(), { url: 'https://other.example.invalid/' }))).rejects.toThrow(/domain/i);
    const tight = make(1, { budget: createCallBudget({ requests: 1, bytes: 1000 }) });
    await fn(tight, 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/' });
    await expect(Promise.resolve().then(() => fn(tight, 'http', 'request')(ctx(), { url: 'https://fixture.example.invalid/' }))).rejects.toThrow(/requests/i);
  });

  it('the call signal reaches the port (so ending the call cancels the request)', async () => {
    const { ports, make, fn } = await setup();
    let seen: AbortSignal | undefined;
    const real = ports.http.request.bind(ports.http);
    ports.http.request = (req, opts) => {
      seen = opts?.signal;
      return real(req, opts);
    };
    ports.http.route(() => true, () => ok());
    const c = ctx();
    await fn(make(), 'http', 'request')(c, { url: 'https://fixture.example.invalid/' });
    expect(seen).toBe(c.signal);
  });
});

describe('host api: crypto', () => {
  it('sha256Hex, md5Hex and base64 roundtrip (UTF-8 text in, text out)', async () => {
    const { make, fn } = await setup([]);
    const api = make();
    expect(await fn(api, 'crypto', 'sha256Hex')(ctx(), 'abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await fn(api, 'crypto', 'md5Hex')(ctx(), 'abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(await fn(api, 'crypto', 'base64Encode')(ctx(), 'abc')).toBe('YWJj');
    const text = 'naïve 漫画 🙂';
    const encoded = (await fn(api, 'crypto', 'base64Encode')(ctx(), text)) as string;
    expect(await fn(api, 'crypto', 'base64Decode')(ctx(), encoded)).toBe(text);
  });

  it('wrong argument types and invalid base64 throw', async () => {
    const { make, fn } = await setup([]);
    const api = make();
    for (const name of ['sha256Hex', 'md5Hex', 'base64Encode', 'base64Decode']) await expect(Promise.resolve().then(() => fn(api, 'crypto', name)(ctx(), 5))).rejects.toThrow();
    await expect(Promise.resolve().then(() => fn(api, 'crypto', 'base64Decode')(ctx(), '!!not base64!!'))).rejects.toThrow();
  });
});

describe('host api: storage', () => {
  it('set, get and remove roundtrip, a missing key is null', async () => {
    const { make, fn } = await setup();
    const api = make();
    expect(await fn(api, 'storage', 'get')(ctx(), 'k')).toBeNull();
    await fn(api, 'storage', 'set')(ctx(), 'k', 'v1');
    await fn(api, 'storage', 'set')(ctx(), 'k', 'v2');
    expect(await fn(api, 'storage', 'get')(ctx(), 'k')).toBe('v2');
    await fn(api, 'storage', 'remove')(ctx(), 'k');
    expect(await fn(api, 'storage', 'get')(ctx(), 'k')).toBeNull();
    await fn(api, 'storage', 'remove')(ctx(), 'k'); // removing a missing key is fine
  });

  it("source A cannot read source B's storage", async () => {
    const { make, fn } = await setup();
    await fn(make(1), 'storage', 'set')(ctx(), 'token', 'secret-a');
    expect(await fn(make(2), 'storage', 'get')(ctx(), 'token')).toBeNull();
    await fn(make(2), 'storage', 'set')(ctx(), 'token', 'secret-b');
    expect(await fn(make(1), 'storage', 'get')(ctx(), 'token')).toBe('secret-a');
  });

  it('a write that would take the source above 1 MB is refused and changes nothing', async () => {
    const { make, fn } = await setup();
    const api = make();
    expect(MAX_STORAGE_BYTES).toBe(1024 * 1024);
    await fn(api, 'storage', 'set')(ctx(), 'a', 'x'.repeat(600 * 1024));
    await expect(Promise.resolve().then(() => fn(api, 'storage', 'set')(ctx(), 'b', 'x'.repeat(600 * 1024)))).rejects.toThrow(/quota|1 MB/i);
    expect(await fn(api, 'storage', 'get')(ctx(), 'b')).toBeNull();
    expect(await fn(api, 'storage', 'get')(ctx(), 'a')).toBe('x'.repeat(600 * 1024));
    // replacing a value counts the new size, not old plus new
    await fn(api, 'storage', 'set')(ctx(), 'a', 'y'.repeat(1000 * 1024));
  });

  it('the quota counts UTF-8 bytes of keys and values, not characters', async () => {
    const { make, fn } = await setup();
    await expect(Promise.resolve().then(() => fn(make(), 'storage', 'set')(ctx(), 'k', '漫'.repeat(400_000)))).rejects.toThrow(/quota|1 MB/i);
    await expect(Promise.resolve().then(() => fn(make(), 'storage', 'set')(ctx(), 'k'.repeat(300), 'x'.repeat(MAX_STORAGE_BYTES - 299)))).rejects.toThrow();
    await fn(make(), 'storage', 'set')(ctx(), 'k', 'x'.repeat(MAX_STORAGE_BYTES - 1));
  });

  it('keys and values must be strings and keys are bounded', async () => {
    const { make, fn } = await setup();
    const api = make();
    for (const [k, v] of [['', 'v'], [5, 'v'], ['k', 5], ['k'.repeat(257), 'v'], ['k', null]] as [unknown, unknown][]) {
      await expect(Promise.resolve().then(() => fn(api, 'storage', 'set')(ctx(), k, v)), JSON.stringify([k, v])).rejects.toThrow();
    }
  });

  it('two concurrent writes cannot both squeeze past the quota', async () => {
    const { make, fn } = await setup();
    const api = make();
    const big = 'x'.repeat(700 * 1024);
    const results = await Promise.allSettled([fn(api, 'storage', 'set')(ctx(), 'a', big), fn(api, 'storage', 'set')(ctx(), 'b', big)] as Promise<unknown>[]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
  });
});

describe('host api: log', () => {
  it('collects lines with their level', async () => {
    const { make, fn, lines } = await setup([]);
    await fn(make(), 'log', 'write')(ctx(), 'warn', 'careful');
    await fn(make(), 'log', 'write')(ctx(), 'debug', 'detail');
    expect(lines).toEqual([{ level: 'warn', message: 'careful' }, { level: 'debug', message: 'detail' }]);
  });

  it('output beyond 100 KB per call is dropped', async () => {
    const { make, fn, lines } = await setup([]);
    const api = make();
    expect(MAX_LOG_BYTES).toBe(100 * 1024);
    for (let i = 0; i < 5; i++) await fn(api, 'log', 'write')(ctx(), 'info', 'x'.repeat(40 * 1024));
    expect(lines.length).toBe(2);
    await fn(api, 'log', 'write')(ctx(), 'info', 'tiny');
    expect(lines.length).toBe(3); // a small line still fits in what is left; only what would exceed the cap is dropped
    expect(lines.reduce((n, l) => n + new TextEncoder().encode(l.message).length, 0)).toBeLessThanOrEqual(MAX_LOG_BYTES);
  });

  it('each call has its own budget', async () => {
    const { make, fn, lines } = await setup([]);
    await fn(make(), 'log', 'write')(ctx(), 'info', 'x'.repeat(90 * 1024));
    await fn(make(), 'log', 'write')(ctx(), 'info', 'x'.repeat(90 * 1024));
    expect(lines.length).toBe(2);
  });

  it('an unknown level or a non-string message throws', async () => {
    const { make, fn } = await setup([]);
    await expect(Promise.resolve().then(() => fn(make(), 'log', 'write')(ctx(), 'shout', 'x'))).rejects.toThrow();
    await expect(Promise.resolve().then(() => fn(make(), 'log', 'write')(ctx(), 'info', 5))).rejects.toThrow();
  });
});
