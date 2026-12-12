import type { TestApi } from '@ostrel/core/testing/contracts';

export type TestResult = { suite: string; test: string; ok: boolean; error?: string };

class AssertionError extends Error {}

const show = (v: unknown): string => {
  if (v instanceof Uint8Array) return `Uint8Array[${[...v].join(',')}]`;
  if (typeof v === 'string') return JSON.stringify(v);
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array) return a.length === b.length && a.every((x, i) => x === b[i]);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/**
 * A minimal runner that implements the small TestApi the port contract suites are written against, so the same
 * suites that run under Vitest can run inside the app on a real device (the device has no Vitest).
 */
export function createTestRunner(): { api: TestApi; run(): Promise<TestResult[]> } {
  const path: string[] = [];
  const tests: { suite: string; name: string; fn: () => Promise<void> | void }[] = [];

  const api: TestApi = {
    describe(name, fn) {
      path.push(name);
      try {
        fn();
      } finally {
        path.pop();
      }
    },
    it(name, fn) {
      tests.push({ suite: path.join(' > '), name, fn });
    },
    expect(actual) {
      return {
        toBe(x) {
          if (!Object.is(actual, x)) throw new AssertionError(`expected ${show(actual)} to be ${show(x)}`);
        },
        toEqual(x) {
          if (!deepEqual(actual, x)) throw new AssertionError(`expected ${show(actual)} to equal ${show(x)}`);
        },
        toBeNull() {
          if (actual !== null) throw new AssertionError(`expected ${show(actual)} to be null`);
        },
        toBeGreaterThan(n) {
          if (!(typeof actual === 'number' && actual > n)) throw new AssertionError(`expected ${show(actual)} to be greater than ${n}`);
        },
        rejects: {
          async toThrow(ctor) {
            let threw = false;
            let error: unknown;
            try {
              await actual;
            } catch (e) {
              threw = true;
              error = e;
            }
            if (!threw) throw new AssertionError('expected the promise to reject, but it resolved');
            if (ctor && !(error instanceof ctor)) throw new AssertionError(`expected the rejection to be an instance of ${ctor.name}`);
          },
        },
      };
    },
  };

  async function run(): Promise<TestResult[]> {
    const results: TestResult[] = [];
    for (const t of tests) {
      try {
        await t.fn();
        results.push({ suite: t.suite, test: t.name, ok: true });
      } catch (e) {
        results.push({ suite: t.suite, test: t.name, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return results;
  }

  return { api, run };
}
