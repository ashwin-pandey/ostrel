/**
 * Fault injection for tests: returns a view of `port` whose `op` rejects on its `n`-th call (1-based, counted from
 * now) and behaves normally otherwise. Lives in testing/ only; never wraps a real adapter.
 */
export function failOn<T extends object>(port: T, op: keyof T & string, n = 1, error: Error = new Error(`injected failure in ${op}`)): T {
  let calls = 0;
  return new Proxy(port, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (prop !== op || typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls++;
        if (calls === n) return Promise.reject(error);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/**
 * Simulates the process being killed at a precise point: the `n`-th call of `op` (1-based, counted from now) never
 * returns, so the code that made it stops dead there, like an app killed at that moment. Whatever was written before
 * stays; nothing after happens. Test the aftermath by starting a fresh service on the same ports.
 */
export function hangOn<T extends object>(port: T, op: keyof T & string, n = 1): T {
  let calls = 0;
  return new Proxy(port, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (prop !== op || typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls++;
        if (calls === n) return new Promise(() => undefined);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}
