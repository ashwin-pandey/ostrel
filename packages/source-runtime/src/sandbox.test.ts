import { describe, expect, it } from 'vitest';
import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import { createSandbox } from './sandbox';
import { createFakeHost } from './testing/fake-host';

const MB = 1024 * 1024;
const src = (body: string) => `export default { ${body} };`;
const limits = (over: Partial<{ memoryBytes: number; cpuMs: number; stackBytes: number }> = {}) => ({
  memoryBytes: 64 * MB,
  cpuMs: 1000,
  stackBytes: 256 * 1024,
  ...over,
});

describe('createSandbox', () => {
  it('calls a source method and returns JSON data', async () => {
    const sb = createSandbox({ code: src('async getPopular(p) { return { items: [], hasNext: p < 2 }; }'), host: createFakeHost().host });
    expect(await sb.call('getPopular', [1])).toEqual({ items: [], hasNext: true });
    expect(await sb.call('getPopular', [2])).toEqual({ items: [], hasNext: false });
    sb.dispose();
  });

  it('bridges async host calls with JSON arguments and results', async () => {
    const { host, calls } = createFakeHost();
    const sb = createSandbox({
      code: src('async search(p, q) { const r = await http.request({ url: "https://example.invalid/" + q }); return { r, e: await json.echo([1, { a: 2 }]) }; }'),
      host,
    });
    expect(await sb.call('search', [1, 'x'])).toEqual({ r: { status: 200, body: 'ok' }, e: [1, { a: 2 }] });
    expect(calls[0]).toEqual({ ns: 'http', fn: 'request', args: [{ url: 'https://example.invalid/x' }] });
    sb.dispose();
  });

  it('a host error becomes a rejection the source can catch, or a SandboxError', async () => {
    const { host } = createFakeHost();
    const sb = createSandbox({ code: src('async getPopular() { await http.fail(); return 1; }, async getLatest() { try { await http.fail(); } catch (e) { return String(e.message); } }'), host });
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    expect(await sb.call('getLatest', [1])).toBe('host says no');
    sb.dispose();
  });

  it('a source exception is a SandboxError carrying the message', async () => {
    const sb = createSandbox({ code: src('async getPopular() { throw new Error("boom"); }'), host: {} });
    await expect(sb.call('getPopular', [1])).rejects.toThrow(/boom/);
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    sb.dispose();
  });

  it('rejects a method that is not a Source method, and a missing method', async () => {
    const sb = createSandbox({ code: src('async getPopular() { return 1; }'), host: {} });
    await expect(sb.call('constructor', [])).rejects.toBeInstanceOf(SandboxError);
    await expect(sb.call('getChapters', [{}])).rejects.toBeInstanceOf(SandboxError);
    sb.dispose();
  });

  it('infinite loop throws SandboxTimeout within cpuMs + 500 ms', async () => {
    const sb = createSandbox({ code: src('async getPopular() { while (true) {} }'), host: {}, limits: limits({ cpuMs: 300 }) });
    const t0 = Date.now();
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxTimeout);
    expect(Date.now() - t0).toBeLessThan(300 + 500);
    sb.dispose();
  });

  it('the sandbox is usable after a timeout', async () => {
    const sb = createSandbox({ code: src('async getPopular(p) { if (p === 0) while (true) {} return "fine"; }'), host: {}, limits: limits({ cpuMs: 200 }) });
    await expect(sb.call('getPopular', [0])).rejects.toBeInstanceOf(SandboxTimeout);
    expect(await sb.call('getPopular', [1])).toBe('fine');
    sb.dispose();
  });

  it('a fast memory bomb (doubling string, huge array) throws SandboxMemory', async () => {
    for (const body of ['async getPopular() { let s = "x"; for (;;) s = s + s; }', 'async getPopular() { return new Array(50000000).fill(1); }']) {
      const sb = createSandbox({ code: src(body), host: {}, limits: limits({ memoryBytes: 16 * MB, cpuMs: 5000 }) });
      await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxMemory);
      sb.dispose();
    }
  });

  it('allocating past the memory limit throws SandboxMemory', async () => {
    const sb = createSandbox({
      code: src('async getPopular() { const a = []; while (true) a.push(new Array(10000).fill("x".repeat(100))); }'),
      host: {},
      limits: limits({ memoryBytes: 16 * MB, cpuMs: 2000 }),
    });
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxMemory);
    sb.dispose();
  }, 15_000);

  it('deep recursion throws SandboxError and the next call still works', async () => {
    const sb = createSandbox({
      code: src('async getPopular(p) { if (p === 0) { const f = (n) => 1 + f(n + 1); return f(0); } return "ok"; }'),
      host: {},
      limits: limits(),
    });
    const err = await sb.call('getPopular', [0]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(err).not.toBeInstanceOf(SandboxTimeout);
    expect(err).not.toBeInstanceOf(SandboxMemory);
    expect(await sb.call('getPopular', [1])).toBe('ok');
    sb.dispose();
  });

  it('process, require, fetch, XMLHttpRequest, WebAssembly and importScripts are undefined', async () => {
    const names = ['process', 'require', 'fetch', 'XMLHttpRequest', 'WebAssembly', 'importScripts', 'module', 'Buffer', 'setTimeout'];
    const sb = createSandbox({ code: src(`async getPopular() { return [${names.map((n) => `typeof ${n}`).join(',')}]; }`), host: {} });
    expect(await sb.call('getPopular', [1])).toEqual(names.map(() => 'undefined'));
    sb.dispose();
  });

  it('only the host namespaces that were provided exist', async () => {
    const sb = createSandbox({ code: src('async getPopular() { return [typeof http, typeof json, typeof storage]; }'), host: createFakeHost().host });
    expect(await sb.call('getPopular', [1])).toEqual(['object', 'object', 'undefined']);
    sb.dispose();
  });

  it('rejects a returned value over 10 MB', async () => {
    const sb = createSandbox({ code: src('async getPopular() { return "x".repeat(11 * 1024 * 1024); }'), host: {} });
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    await expect(sb.call('getPopular', [1])).rejects.toThrow(/too large/i);
    sb.dispose();
  });

  it('accepts a returned value just under the limit', async () => {
    const sb = createSandbox({ code: src('async getPopular() { return "x".repeat(2 * 1024 * 1024); }'), host: {} });
    expect(String(await sb.call('getPopular', [1])).length).toBe(2 * MB);
    sb.dispose();
  });

  it('two sandboxes do not share globals', async () => {
    const code = src('async getPopular() { globalThis.counter = (globalThis.counter ?? 0) + 1; return globalThis.counter; }, async getLatest() { return typeof globalThis.counter; }');
    const a = createSandbox({ code, host: {} });
    const b = createSandbox({ code, host: {} });
    expect(await a.call('getPopular', [1])).toBe(1);
    expect(await b.call('getLatest', [1])).toBe('undefined');
    a.dispose();
    b.dispose();
  });

  it('globals do not leak between calls of one sandbox either (one context per call)', async () => {
    const sb = createSandbox({ code: src('async getPopular() { globalThis.n = (globalThis.n ?? 0) + 1; return globalThis.n; }'), host: {} });
    expect(await sb.call('getPopular', [1])).toBe(1);
    expect(await sb.call('getPopular', [1])).toBe(1);
    sb.dispose();
  });

  it('a host RangeError is fatal: the call fails and the sandbox is discarded', async () => {
    const { host } = createFakeHost();
    const sb = createSandbox({ code: src('async getPopular() { return http.crash(); }, async getLatest() { return 1; }'), host });
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    expect(sb.broken).toBe(true);
    await expect(sb.call('getLatest', [1])).rejects.toThrow(/discarded|fatal/i);
  });

  it('syntax errors in the package are a SandboxError', async () => {
    const sb = createSandbox({ code: 'export default {', host: {} });
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    sb.dispose();
  });

  it('refuses a call after dispose and refuses overlapping calls', async () => {
    const sb = createSandbox({ code: src('async getPopular() { await http.slow(50); return 1; }'), host: createFakeHost().host });
    const first = sb.call('getPopular', [1]);
    await expect(sb.call('getPopular', [1])).rejects.toThrow(/busy/i);
    expect(await first).toBe(1);
    sb.dispose();
    await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
  });

  it('CPU budget counts guest execution only, not time spent awaiting the host', async () => {
    const sb = createSandbox({ code: src('async getPopular() { await http.slow(400); return "done"; }'), host: createFakeHost().host, limits: limits({ cpuMs: 150 }) });
    expect(await sb.call('getPopular', [1])).toBe('done');
    sb.dispose();
  });
});
