// Proof that a memory bomb cannot exceed a stated cap.
//
// STATED CAP: the WASM linear memory of a sandbox never exceeds `wasmMemoryCapBytes(memoryBytes)`, which is the
// QuickJS heap limit plus 32 MB for the runtime itself. The cap is enforced by the engine's allocator (a
// WebAssembly.Memory with a `maximum`), not by polling, so no allocation pattern can step over it between checks.
//
// Two layers:
//  1. Deterministic: after each bomb the sandbox reports its linear memory size. WASM memory only grows, so the
//     final size IS the peak. Asserted for every bomb shape at two limits.
//  2. End to end: through the real runner and a real worker thread, the process RSS is sampled every 2 ms while
//     each bomb runs; its peak growth must stay within the cap plus a fixed allowance for the JS side (GC noise).
//     This is what would catch a bomb that bypasses the sandbox's own accounting.
import { describe, expect, it } from 'vitest';
import { SandboxMemory } from './errors';
import { createRunner } from './runner';
import { createSandbox, wasmMemoryCapBytes } from './sandbox';
import { spawnNodeWorker } from './testing/node-worker';

const MB = 1024 * 1024;
const src = (body: string) => `export default { async getPopular() { ${body} } };`;

// Every shape that has been observed to get past, or to be slow to hit, the QuickJS heap limit, plus the obvious ones.
const BOMBS: Record<string, string> = {
  'arrays filled natively': 'const a = []; for (;;) a.push(new Array(10000).fill("x".repeat(100)));',
  'small objects': 'const a = []; for (;;) a.push({ a: 1, b: "x" });',
  'doubling string': 'let s = "x"; for (;;) s = s + s;',
  'one huge array': 'return new Array(50000000).fill(1);',
  'array buffers': 'const a = []; for (;;) a.push(new ArrayBuffer(8 * 1048576));',
  'one huge typed array': 'return new Uint8Array(1 << 30).length;',
  'growing map': 'const m = new Map(); for (let i = 0; ; i++) m.set(i, "v" + i);',
  'huge repeat': 'return "x".repeat(2 ** 29).length;',
  'nested concat': 'let a = []; for (;;) a = [a, a.concat(new Array(1000).fill(0))];',
  'growing set of strings': 'const s = new Set(); for (let i = 0; ; i++) s.add("k".repeat(1000) + i);',
};

describe('memory cap: the sandbox', () => {
  it('wasmMemoryCapBytes is the heap limit plus 32 MB, page aligned', () => {
    expect(wasmMemoryCapBytes(64 * MB)).toBe(96 * MB);
    expect(wasmMemoryCapBytes(16 * MB)).toBe(48 * MB);
    expect(wasmMemoryCapBytes(1) % 65536).toBe(0);
  });

  for (const memoryBytes of [16 * MB, 64 * MB]) {
    for (const [name, body] of Object.entries(BOMBS)) {
      it(`${name}: SandboxMemory and linear memory stays within the cap (limit ${memoryBytes / MB} MB)`, async () => {
        const sb = createSandbox({ code: src(body), host: {}, limits: { memoryBytes, cpuMs: 8000 } });
        await expect(sb.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxMemory);
        expect(sb.wasmBytes).toBeGreaterThan(0);
        expect(sb.wasmBytes).toBeLessThanOrEqual(wasmMemoryCapBytes(memoryBytes));
        sb.dispose();
      }, 30_000);
    }
  }

  it('a sandbox that hit the cap is usable again and a normal call under the limit still works', async () => {
    const sb = createSandbox({
      code: `export default { async getPopular(p) { if (p === 0) { const a = []; for (;;) a.push(new ArrayBuffer(8 * 1048576)); } return new Array(100000).fill("ok").length; } };`,
      host: {},
      limits: { memoryBytes: 64 * MB, cpuMs: 8000 },
    });
    await expect(sb.call('getPopular', [0])).rejects.toBeInstanceOf(SandboxMemory);
    expect(await sb.call('getPopular', [1])).toBe(100000);
    expect(sb.wasmBytes).toBeLessThanOrEqual(wasmMemoryCapBytes(64 * MB));
    sb.dispose();
  }, 30_000);
});

describe('memory cap: through the runner and a real worker', () => {
  it('process memory growth during every bomb stays within the cap plus a fixed allowance', async () => {
    const memoryBytes = 16 * MB;
    const allowance = 64 * MB; // JS heap of the worker, GC timing, thread stacks
    const runner = createRunner(() => spawnNodeWorker('normal'), { watchdogMs: 30_000 });
    await runner.call({ code: src('return 1;'), method: 'getPopular', args: [1], host: {} }); // warm the worker (compiles WASM once)

    const peaks: Record<string, number> = {};
    for (const [name, body] of Object.entries(BOMBS)) {
      const before = process.memoryUsage().rss;
      let peak = 0;
      const timer = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss - before);
      }, 2);
      try {
        await expect(runner.call({ code: src(body), method: 'getPopular', args: [1], host: {}, limits: { memoryBytes, cpuMs: 8000 } })).rejects.toBeInstanceOf(SandboxMemory);
      } finally {
        clearInterval(timer);
      }
      peaks[name] = peak;
    }
    runner.dispose();
    const worst = Math.max(...Object.values(peaks));
    expect(worst, JSON.stringify(Object.fromEntries(Object.entries(peaks).map(([k, v]) => [k, Math.round(v / MB)])))).toBeLessThanOrEqual(wasmMemoryCapBytes(memoryBytes) + allowance);
  }, 120_000);
});
