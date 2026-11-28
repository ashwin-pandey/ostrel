import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import type { FromWorker, ToWorker } from './protocol';
import { createSandbox, type SandboxOptions } from './sandbox';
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
export interface ServeWorkerOptions {
  /**
   * Replaces the default engine loader (a platform whose default loader does not work supplies its own). It receives
   * the bounded WebAssembly memory the engine must be created on; `loadQuickJS(memory, extra)` does that with extra
   * variant options such as `wasmBinary`. If it throws, the call fails with a fatal SandboxError "sandbox unavailable: ...".
   */
  loadModule?: SandboxOptions['loadModule'];
  /** Host namespaces that run inside the worker (for example `html`); created fresh for every call and merged with the proxied ones. */
  localHost?: () => HostApi;
}

export function serveWorker(port: WorkerPort, options: ServeWorkerOptions = {}): void {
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
    Object.assign(host, options.localHost?.() ?? {});
    const sandbox = createSandbox({
      code: msg.code,
      limits: msg.limits,
      host,
      signal: controller.signal,
      ...(msg.sourceKey === undefined ? {} : { sourceKey: msg.sourceKey }),
      ...(options.loadModule ? { loadModule: options.loadModule } : {}),
    });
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
