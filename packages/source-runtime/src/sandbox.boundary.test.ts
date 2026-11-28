import { describe, expect, it } from 'vitest';
import { createSandbox } from './sandbox';
import type { HostApi } from './types';

const MB = 1024 * 1024;
const src = (body: string) => `export default { ${body} };`;

// S1-04 (security review, Phase 1): ASCII strings of about 4 MiB or more crossing the boundary aborted the WASM module,
// far below the documented 10 MB body / 10 Mi result limits.
describe('values near the documented limits cross the sandbox boundary', () => {
  it.each([3, 4, 6, 8, 10])('a %i MiB host response body reaches the source and a small result comes back', async (mib) => {
    const host: HostApi = { http: { request: async () => ({ status: 200, body: 'a'.repeat(mib * MB) }) } };
    const sb = createSandbox({ code: src('async getPopular() { const r = await http.request({ url: "https://example.invalid/" }); return r.body.length; }'), host });
    expect(await sb.call('getPopular', [1])).toBe(mib * MB);
    sb.dispose();
  }, 30_000);

  it.each([3, 4, 6, 8, 9])('a source can return a %i MiB string', async (mib) => {
    const sb = createSandbox({ code: src(`async getPopular() { return "b".repeat(${mib} * 1024 * 1024); }`), host: {} });
    expect(((await sb.call('getPopular', [1])) as string).length).toBe(mib * MB);
    sb.dispose();
  }, 30_000);

  it('the same sandbox serves the next call after a large value (the engine is replaced, not left broken)', async () => {
    const sb = createSandbox({ code: src('async getPopular(n) { return n === 1 ? "c".repeat(6 * 1024 * 1024) : { ok: n }; }'), host: {} });
    expect(((await sb.call('getPopular', [1])) as string).length).toBe(6 * MB);
    expect(await sb.call('getPopular', [2])).toEqual({ ok: 2 });
    expect(await sb.call('getPopular', [3])).toEqual({ ok: 3 });
    expect(sb.broken).toBe(false);
    sb.dispose();
  }, 30_000);
});
