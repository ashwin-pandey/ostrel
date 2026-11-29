import type { HostApi } from '../types';

/** A fake HostApi for tests (the real one is built in T1.6). Calls are recorded. */
export function createFakeHost(): { host: HostApi; calls: Array<{ ns: string; fn: string; args: unknown[] }> } {
  const calls: Array<{ ns: string; fn: string; args: unknown[] }> = [];
  const host: HostApi = {
    json: {
      echo: (_ctx, value: unknown) => {
        calls.push({ ns: 'json', fn: 'echo', args: [value] });
        return value;
      },
    },
    http: {
      request: async (_ctx, req: unknown) => {
        calls.push({ ns: 'http', fn: 'request', args: [req] });
        return { status: 200, body: 'ok' };
      },
      fail: async () => {
        throw new Error('host says no');
      },
      slow: (ctx, ms: unknown) =>
        new Promise((resolve) => {
          calls.push({ ns: 'http', fn: 'slow', args: [ms] }); // lets a test wait until the call has really arrived
          const t = setTimeout(() => resolve('slow-done'), Number(ms));
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            calls.push({ ns: 'http', fn: 'slow-aborted', args: [] });
          });
        }),
      hang: (ctx) =>
        new Promise(() => {
          ctx.signal.addEventListener('abort', () => calls.push({ ns: 'http', fn: 'hang-aborted', args: [] }));
        }),
      crash: () => {
        throw new RangeError('Maximum call stack size exceeded');
      },
    },
  };
  return { host, calls };
}
