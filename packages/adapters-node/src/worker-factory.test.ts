import { describe, expect, it } from 'vitest';
import { createRunner, SandboxTimeout } from '@ostrel/source-runtime';
import { createNodeWorkerFactory } from './worker-factory';

const src = (body: string) => `export default { ${body} };`;

describe('createNodeWorkerFactory', () => {
  it('a call runs end to end through createNodeWorkerFactory and createRunner', async () => {
    const runner = createRunner(createNodeWorkerFactory(), { watchdogMs: 20_000 });
    const out = await runner.call({
      code: src('async search(p, q) { return { p, q, sum: await calc.add(2, 3) }; }'),
      method: 'search',
      args: [1, 'x'],
      host: { calc: { add: (_ctx, a: number, b: number) => a + b } },
    });
    expect(out).toEqual({ p: 1, q: 'x', sum: 5 });
    runner.dispose();
  });

  it('a hung worker is terminated by the watchdog and the next call succeeds', async () => {
    const runner = createRunner(createNodeWorkerFactory({ modes: ['hang'] }), { watchdogMs: 400 });
    const code = src('async getPopular() { return "ok"; }');
    await expect(runner.call({ code, method: 'getPopular', args: [1], host: {} })).rejects.toBeInstanceOf(SandboxTimeout);
    // a fresh worker has to start the engine again: give that call its own budget
    expect(await runner.call({ code, method: 'getPopular', args: [1], host: {}, budgetMs: 20_000 })).toBe('ok');
    runner.dispose();
  }, 60_000);
});
