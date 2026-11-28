import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import type { FromWorker, ToWorker } from './protocol';
import { createSandbox } from './sandbox';
import type { HostApi, HostFn } from './types';

/** The messaging surface of a worker, as seen from inside it (adapters wrap `self` or `parentPort`). */
export interface WorkerPort {
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
}

/**
 * Worker side of the runner. Workers are stateless: every `run` message carries
 * everything the call needs and the WASM module is initialised lazily inside
 * `createSandbox` (spike decision 8), so it does not matter which worker instance
 * receives which message.
 */
export function serveWorker(port: WorkerPort): void {
  const send = (m: FromWorker) => port.postMessage(m);
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let nextCallId = 1;

  port.onMessage((raw) => {
    const msg = raw as ToWorker;
    if (msg.t === 'hostResult') {
      const w = waiting.get(msg.callId);
      if (!w) return;
      waiting.delete(msg.callId);
      if (msg.ok) w.resolve(msg.value);
      else w.reject(msg.name === 'RangeError' ? new RangeError(msg.message) : new Error(msg.message));
      return;
    }
    if (msg.t === 'run') void run(msg);
  });

  async function run(msg: Extract<ToWorker, { t: 'run' }>): Promise<void> {
    const controller = new AbortController();
    const host: HostApi = {};
    for (const [ns, fns] of Object.entries(msg.hostSpec)) {
      const table: Record<string, HostFn> = {};
      for (const fn of fns) {
        table[fn] = (_ctx, ...args: unknown[]) =>
          new Promise((resolve, reject) => {
            const callId = nextCallId++;
            waiting.set(callId, { resolve, reject });
            send({ t: 'host', id: msg.id, callId, ns, fn, args });
          });
      }
      host[ns] = table;
    }
    const sandbox = createSandbox({ code: msg.code, limits: msg.limits, host, signal: controller.signal });
    try {
      const value = await sandbox.call(msg.method, msg.args);
      send({ t: 'done', id: msg.id, ok: true, value });
    } catch (e) {
      const err = e instanceof SandboxError ? e : new SandboxError(e instanceof Error ? e.message : String(e));
      send({
        t: 'done',
        id: msg.id,
        ok: false,
        kind: err instanceof SandboxTimeout ? 'timeout' : err instanceof SandboxMemory ? 'memory' : 'error',
        message: err.message,
        fatal: err.fatal || sandbox.broken,
      });
    } finally {
      controller.abort();
      sandbox.dispose();
      for (const [id, w] of waiting) {
        waiting.delete(id);
        w.reject(new Error('call ended'));
      }
    }
  }
}
