import { describe, expect, it } from 'vitest';
import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import { createRunner } from './runner';
import { createFakeHost } from './testing/fake-host';
import { spawnNodeWorker } from './testing/node-worker';

const MB = 1024 * 1024;
const src = (body: string) => `export default { ${body} };`;

function makeRunner(opts: { watchdogMs?: number; maxWorkers?: number; modes?: Array<'normal' | 'hang' | 'crash'> } = {}) {
  let spawned = 0;
  const modes = [...(opts.modes ?? [])];
  const runner = createRunner(
    () => {
      spawned++;
      return spawnNodeWorker(modes.shift() ?? 'normal');
    },
    { watchdogMs: opts.watchdogMs ?? 5000, ...(opts.maxWorkers ? { maxWorkers: opts.maxWorkers } : {}) },
  );
  return { runner, spawned: () => spawned };
}

describe('createRunner', () => {
  it('runs a call in a worker and proxies host calls to the main thread', async () => {
    const { host, calls } = createFakeHost();
    const { runner } = makeRunner();
    const out = await runner.call({
      code: src('async search(p, q) { return { r: await http.request({ q }), e: await json.echo({ p }) }; }'),
      method: 'search',
      args: [3, 'abc'],
      host,
    });
    expect(out).toEqual({ r: { status: 200, body: 'ok' }, e: { p: 3 } });
    expect(calls.map((c) => c.fn)).toEqual(['request', 'echo']);
    runner.dispose();
  });

  it('infinite loop throws SandboxTimeout within cpuMs + 500 ms (warm worker)', async () => {
    const { host } = createFakeHost();
    const { runner } = makeRunner();
    const ok = src('async getPopular(p) { if (p === 0) while (true) {} return "ok"; }');
    expect(await runner.call({ code: ok, method: 'getPopular', args: [1], host })).toBe('ok');
    const t0 = Date.now();
    await expect(runner.call({ code: ok, method: 'getPopular', args: [0], host, limits: { cpuMs: 300 } })).rejects.toBeInstanceOf(SandboxTimeout);
    expect(Date.now() - t0).toBeLessThan(300 + 500);
    runner.dispose();
  });

  it('memory bomb throws SandboxMemory', async () => {
    const { runner } = makeRunner();
    await expect(
      runner.call({
        code: src('async getPopular() { const a = []; while (true) a.push(new Array(10000).fill("x".repeat(100))); }'),
        method: 'getPopular',
        args: [1],
        host: {},
        limits: { memoryBytes: 16 * MB, cpuMs: 2000 },
      }),
    ).rejects.toBeInstanceOf(SandboxMemory);
    runner.dispose();
  }, 15_000);

  it('deep recursion throws SandboxError and the next call still works', async () => {
    const { runner } = makeRunner();
    const code = src('async getPopular(p) { if (p === 0) { const f = (n) => 1 + f(n + 1); return f(0); } return "ok"; }');
    const err = await runner.call({ code, method: 'getPopular', args: [0], host: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(await runner.call({ code, method: 'getPopular', args: [1], host: {} })).toBe('ok');
    runner.dispose();
  });

  it('rejects a return value over 10 MB', async () => {
    const { runner } = makeRunner();
    await expect(
      runner.call({ code: src('async getPopular() { return "x".repeat(11 * 1024 * 1024); }'), method: 'getPopular', args: [1], host: {} }),
    ).rejects.toThrow(/too large/i);
    runner.dispose();
  });

  it('a worker stuck past watchdogMs is terminated and the next call succeeds', async () => {
    const { runner, spawned } = makeRunner({ watchdogMs: 400, modes: ['hang'] });
    const code = src('async getPopular() { return "ok"; }');
    const t0 = Date.now();
    await expect(runner.call({ code, method: 'getPopular', args: [1], host: {} })).rejects.toBeInstanceOf(SandboxTimeout);
    expect(Date.now() - t0).toBeLessThan(400 + 1000);
    // A fresh worker has to start QuickJS (WASM) again; give that call its own budget so a loaded machine cannot trip the 400 ms watchdog.
    expect(await runner.call({ code, method: 'getPopular', args: [1], host: {}, budgetMs: 15_000 })).toBe('ok');
    expect(spawned()).toBe(2);
    runner.dispose();
  });

  // S1-09 (security review, Phase 1): an external signal must be able to cancel a call, running or queued.
  describe('CallRequest.signal', () => {
    const code = src('async getPopular() { return "ok"; }');

    it('aborting a running call terminates its worker and rejects it promptly; the next call succeeds', async () => {
      const { runner, spawned } = makeRunner({ watchdogMs: 20_000, modes: ['hang'] });
      const ac = new AbortController();
      const running = runner.call({ code, method: 'getPopular', args: [1], host: {}, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 50));
      const t0 = Date.now();
      ac.abort();
      const err = await running.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SandboxError);
      expect((err as Error).message).toMatch(/abort/i);
      expect(Date.now() - t0).toBeLessThan(500);
      expect(await runner.call({ code, method: 'getPopular', args: [1], host: {}, budgetMs: 15_000 })).toBe('ok');
      expect(spawned()).toBe(2);
      runner.dispose();
    });

    it('aborting a running call aborts the host request it was waiting on', async () => {
      const { host, calls } = createFakeHost();
      const { runner } = makeRunner({ watchdogMs: 20_000 });
      const ac = new AbortController();
      const running = runner.call({ code: src('async getPopular() { await http.slow(5000); return "late"; }'), method: 'getPopular', args: [1], host, signal: ac.signal, budgetMs: 15_000 });
      // wait until the call has really reached http.slow (worker start time varies a lot under load), then abort
      for (let i = 0; i < 200 && !calls.some((c) => c.fn === 'slow'); i++) await new Promise((r) => setTimeout(r, 50));
      expect(calls.some((c) => c.fn === 'slow')).toBe(true);
      ac.abort();
      await expect(running).rejects.toBeInstanceOf(SandboxError);
      expect(calls.some((c) => c.fn === 'slow-aborted')).toBe(true);
      runner.dispose();
    });

    it('aborting a queued call rejects it at once and it never starts', async () => {
      const { runner, spawned } = makeRunner({ watchdogMs: 20_000, maxWorkers: 1, modes: ['hang'] });
      const first = runner.call({ code, method: 'getPopular', args: [1], host: {} });
      first.catch(() => undefined);
      const ac = new AbortController();
      const queued = runner.call({ code, method: 'getPopular', args: [1], host: {}, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 30));
      ac.abort();
      await expect(queued).rejects.toBeInstanceOf(SandboxError);
      expect(spawned()).toBe(1); // only the hanging first call ever got a worker
      runner.dispose();
    });

    it('a signal that is already aborted rejects without starting a worker', async () => {
      const { runner, spawned } = makeRunner();
      const ac = new AbortController();
      ac.abort();
      await expect(runner.call({ code, method: 'getPopular', args: [1], host: {}, signal: ac.signal })).rejects.toBeInstanceOf(SandboxError);
      expect(spawned()).toBe(0);
      runner.dispose();
    });

    it('a signal that never fires changes nothing', async () => {
      const { runner } = makeRunner();
      expect(await runner.call({ code, method: 'getPopular', args: [1], host: {}, signal: new AbortController().signal, budgetMs: 15_000 })).toBe('ok');
      runner.dispose();
    });
  });

  it('a worker that exits mid-call is a SandboxError and the next call succeeds', async () => {
    const { runner } = makeRunner({ modes: ['crash'] });
    const code = src('async getPopular() { return "ok"; }');
    await expect(runner.call({ code, method: 'getPopular', args: [1], host: {} })).rejects.toBeInstanceOf(SandboxError);
    expect(await runner.call({ code, method: 'getPopular', args: [1], host: {} })).toBe('ok');
    runner.dispose();
  });

  it('one stuck call does not kill a concurrent call, and its host request is aborted', async () => {
    const { host, calls } = createFakeHost();
    const { runner } = makeRunner({ watchdogMs: 5000 });
    const code = src('async getPopular() { await http.hang(); }, async getLatest() { await http.slow(100); return "other"; }');
    const stuck = runner.call({ code, method: 'getPopular', args: [1], host, budgetMs: 2500 });
    const stuckResult = stuck.catch((e: unknown) => e);
    await expect(runner.call({ code, method: 'getLatest', args: [1], host })).resolves.toBe('other');
    expect(await stuckResult).toBeInstanceOf(SandboxTimeout);
    expect(calls.some((c) => c.fn === 'hang-aborted')).toBe(true);
    runner.dispose();
  });

  it('wall-clock budget aborts an await-loop source that burns no CPU', async () => {
    const { host } = createFakeHost();
    const { runner } = makeRunner();
    const t0 = Date.now();
    await expect(
      runner.call({ code: src('async getPopular() { while (true) await http.slow(20); }'), method: 'getPopular', args: [1], host, budgetMs: 600 }),
    ).rejects.toBeInstanceOf(SandboxTimeout);
    expect(Date.now() - t0).toBeLessThan(600 + 1000);
    runner.dispose();
  });

  it('a fatal host RangeError discards the worker; the next call gets a fresh one', async () => {
    const { host } = createFakeHost();
    const { runner, spawned } = makeRunner();
    const code = src('async getPopular() { return http.crash(); }, async getLatest() { return "ok"; }');
    await expect(runner.call({ code, method: 'getPopular', args: [1], host })).rejects.toBeInstanceOf(SandboxError);
    const after = spawned();
    expect(await runner.call({ code, method: 'getLatest', args: [1], host })).toBe('ok');
    expect(spawned()).toBe(after + 1);
    runner.dispose();
  });

  it('runs at most 4 calls at once and queues the rest', async () => {
    const { host } = createFakeHost();
    let inflight = 0;
    let max = 0;
    const counted = {
      ...host,
      gate: {
        enter: async () => {
          max = Math.max(max, ++inflight);
          await new Promise((r) => setTimeout(r, 150));
          inflight--;
          return 1;
        },
      },
    };
    const { runner, spawned } = makeRunner();
    const code = src('async getPopular() { return gate.enter(); }');
    const all = await Promise.all(Array.from({ length: 7 }, () => runner.call({ code, method: 'getPopular', args: [1], host: counted })));
    expect(all).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(max).toBeLessThanOrEqual(4);
    expect(max).toBeGreaterThanOrEqual(2);
    expect(spawned()).toBeLessThanOrEqual(7);
    runner.dispose();
  });

  it('rejects calls after dispose', async () => {
    const { runner } = makeRunner();
    runner.dispose();
    await expect(runner.call({ code: src('async getPopular() { return 1; }'), method: 'getPopular', args: [1], host: {} })).rejects.toBeInstanceOf(SandboxError);
  });
});

describe('createRunner and the jvm call kind (ITT-98 J1.2)', () => {
  it('rejects a jvm call with a SandboxError and starts no worker: this runner only runs JavaScript', async () => {
    const { runner, spawned } = makeRunner();
    await expect(runner.call({ kind: 'jvm', pkg: 'com.example.ext', method: 'getPopular', args: [1] })).rejects.toThrow(SandboxError);
    expect(spawned()).toBe(0);
    runner.dispose();
  });

  it('a call without a kind is still a JavaScript call', async () => {
    const { host } = createFakeHost();
    const { runner } = makeRunner();
    await expect(runner.call({ code: src('async getPopular() { return 1; }'), method: 'getPopular', args: [], host })).resolves.toBe(1);
    await expect(runner.call({ kind: 'js', code: src('async getPopular() { return 2; }'), method: 'getPopular', args: [], host })).resolves.toBe(2);
    runner.dispose();
  });
});
