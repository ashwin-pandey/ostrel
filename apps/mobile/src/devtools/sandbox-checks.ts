import { SandboxMemory, SandboxTimeout, type Runner } from '@ostrel/source-runtime';
import type { TestApi } from '@ostrel/core/testing/contracts';

const src = (body: string) => `export default { async getPopular() { ${body} } };`;
const call = (runner: Runner, code: string, limits: { cpuMs?: number } = {}) =>
  runner.call({ code, method: 'getPopular', args: [1], host: {}, ...(limits.cpuMs ? { limits } : {}) });

/** Shapes that got past, or were slow to hit, the QuickJS heap limit in the Node tests (memory-cap.test.ts). */
const BOMBS: Record<string, string> = {
  'arrays filled natively': 'const a = []; for (;;) a.push(new Array(10000).fill("x".repeat(100)));',
  'doubling string': 'let s = "x"; for (;;) s = s + s;',
  'one huge array': 'return new Array(50000000).fill(1);',
  'array buffers': 'const a = []; for (;;) a.push(new ArrayBuffer(8 * 1048576));',
};

/**
 * Proof, on the real device and its real WebKit worker, that the sandbox stops runaway sources and that the app is
 * still alive and the runner still usable afterwards. The app staying alive is itself part of the result: the file the
 * self-test writes at the end only exists if the web view survived every bomb.
 */
export function runSandboxChecks(makeRunner: () => Runner, t: TestApi): void {
  const { describe, it, expect } = t;
  describe('Sandbox on this device', () => {
    it('a normal source returns its data', async () => {
      const runner = makeRunner();
      expect(await call(runner, src('return { items: [{ key: "a", title: "A" }], hasNext: false };'))).toEqual({ items: [{ key: 'a', title: 'A' }], hasNext: false });
      runner.dispose();
    });

    it('an infinite loop ends with SandboxTimeout well inside the call budget', async () => {
      const runner = makeRunner();
      const t0 = Date.now();
      await expect(call(runner, src('while (true) {}'), { cpuMs: 2_000 })).rejects.toThrow(SandboxTimeout);
      expect(Date.now() - t0 > 20_000).toBe(false);
      runner.dispose();
    });

    for (const [name, body] of Object.entries(BOMBS)) {
      it(`memory bomb "${name}" ends with SandboxMemory and the runner still works`, async () => {
        const runner = makeRunner();
        await expect(call(runner, src(body))).rejects.toThrow(SandboxMemory);
        expect(await call(runner, src('return { items: [], hasNext: false };'))).toEqual({ items: [], hasNext: false });
        runner.dispose();
      });
    }
  });
}
