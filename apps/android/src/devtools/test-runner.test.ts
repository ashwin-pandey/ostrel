import { describe, expect, it } from 'vitest';
import { createTestRunner } from './test-runner';

describe('device test runner', () => {
  it('runs registered tests in order and reports each with its suite path', async () => {
    const { api, run } = createTestRunner();
    api.describe('Outer', () => {
      api.it('first', () => undefined);
      api.describe('Inner', () => {
        api.it('second', async () => undefined);
      });
    });
    const results = await run();
    expect(results).toEqual([
      { suite: 'Outer', test: 'first', ok: true },
      { suite: 'Outer > Inner', test: 'second', ok: true },
    ]);
  });

  it('records a failed expectation with its message and keeps running', async () => {
    const { api, run } = createTestRunner();
    api.describe('S', () => {
      api.it('fails', () => api.expect(1).toBe(2));
      api.it('still runs', () => undefined);
    });
    const results = await run();
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toMatch(/expected 1 to be 2/);
    expect(results[1]?.ok).toBe(true);
  });

  it('records an unexpected error thrown by a test body', async () => {
    const { api, run } = createTestRunner();
    api.describe('S', () => {
      api.it('throws', async () => {
        throw new Error('boom');
      });
    });
    expect((await run())[0]).toMatchObject({ ok: false, error: 'boom' });
  });

  it('toEqual compares objects, arrays and byte arrays deeply', async () => {
    const { api, run } = createTestRunner();
    api.describe('S', () => {
      api.it('equal', () => {
        api.expect({ a: [1, { b: 2 }], c: Uint8Array.from([1, 2]) }).toEqual({ a: [1, { b: 2 }], c: Uint8Array.from([1, 2]) });
      });
      api.it('different', () => api.expect({ a: [1, 2] }).toEqual({ a: [1, 3] }));
      api.it('different bytes', () => api.expect(Uint8Array.from([1])).toEqual(Uint8Array.from([2])));
    });
    expect((await run()).map((r) => r.ok)).toEqual([true, false, false]);
  });

  it('toBe uses Object.is, toBeNull and toBeGreaterThan work', async () => {
    const { api, run } = createTestRunner();
    api.describe('S', () => {
      api.it('same', () => api.expect('x').toBe('x'));
      api.it('different objects', () => api.expect({}).toBe({}));
      api.it('null', () => api.expect(null).toBeNull());
      api.it('not null', () => api.expect(0).toBeNull());
      api.it('greater', () => api.expect(2).toBeGreaterThan(1));
      api.it('not greater', () => api.expect(1).toBeGreaterThan(1));
    });
    expect((await run()).map((r) => r.ok)).toEqual([true, false, true, false, true, false]);
  });

  it('rejects.toThrow passes on a rejection, checks the class when given, and fails when nothing is thrown', async () => {
    class MyError extends Error {}
    const { api, run } = createTestRunner();
    api.describe('S', () => {
      api.it('rejects', async () => api.expect(Promise.reject(new Error('x'))).rejects.toThrow());
      api.it('right class', async () => api.expect(Promise.reject(new MyError('x'))).rejects.toThrow(MyError));
      api.it('wrong class', async () => api.expect(Promise.reject(new Error('x'))).rejects.toThrow(MyError));
      api.it('resolves', async () => api.expect(Promise.resolve(1)).rejects.toThrow());
    });
    expect((await run()).map((r) => r.ok)).toEqual([true, true, false, false]);
  });
});
