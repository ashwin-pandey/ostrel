import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import type { FromWorker, ToWorker } from './protocol';
import type { HostApi, Limits } from './types';

/** What the runner needs from a worker; adapters wrap a Web Worker (app) or `worker_threads` (tests). */
export interface WorkerLike {
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  onError(listener: (error: Error) => void): void;
  terminate(): void;
}

export interface RunnerOptions {
  /** Default wall-clock budget per call in ms (independent of CPU time). Spec default: 45 000. */
  watchdogMs?: number;
  /** Concurrent calls (one worker per in-flight call). Spec maximum: 4. */
  maxWorkers?: number;
}

/** A call into a JavaScript source package, run in a sandboxed worker. */
export interface JsCallRequest {
  /** Absent means JavaScript. */
  kind?: 'js';
  code: string;
  /** Which sub-source to serve when the package's default export is a factory function (manifest `sources[].key`). */
  sourceKey?: string;
  method: string;
  args: unknown[];
  /** Runs on the calling thread; the worker only holds proxies for these functions. */
  host: HostApi;
  limits?: Partial<Limits>;
  /** Overrides the runner's wall-clock budget for this call. */
  budgetMs?: number;
  /**
   * Cancels the call: a queued call is rejected at once and never starts; a running call has its worker terminated
   * and its host requests aborted. Rejects with a SandboxError.
   */
  signal?: AbortSignal;
}

/**
 * A call into an Android extension on the on-device JVM (decision D8). The package is installed through `JvmPort`;
 * `pkg` names it. Only a JVM runner serves this kind; `createRunner` (QuickJS) refuses it.
 */
export interface JvmCallRequest {
  kind: 'jvm';
  pkg: string;
  /** Identifies the call for network accounting (see JvmCall.callId). */
  callId?: string;
  /** The extension's own source id when the package holds several sources. */
  sourceKey?: string;
  method: string;
  args: unknown[];
  /** Overrides the runner's wall-clock budget for this call. */
  budgetMs?: number;
  /** Cancels the call; the JVM runner must also stop the work inside the JVM. */
  signal?: AbortSignal;
}

export type CallRequest = JsCallRequest | JvmCallRequest;

export interface Runner {
  call(req: CallRequest): Promise<unknown>;
  /** Terminates every worker and fails queued and in-flight calls. */
  dispose(): void;
}

interface Slot {
  worker: WorkerLike;
  /** Settles the call currently on this worker, if any. */
  current?: ActiveCall;
}

interface ActiveCall {
  id: number;
  req: JsCallRequest;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | undefined;
  settle(result: { ok: true; value: unknown } | { ok: false; error: Error }): void;
}

const HARD_MAX_WORKERS = 4;

export function createRunner(spawn: () => WorkerLike, opts: RunnerOptions = {}): Runner {
  const watchdogMs = opts.watchdogMs ?? 45_000;
  const maxWorkers = Math.min(opts.maxWorkers ?? HARD_MAX_WORKERS, HARD_MAX_WORKERS);
  const idle: Slot[] = [];
  const busy = new Set<Slot>();
  const queue: Array<{ go(): void; fail(e: Error): void }> = [];
  let nextId = 1;
  let disposed = false;

  const kill = (slot: Slot) => {
    busy.delete(slot);
    const i = idle.indexOf(slot);
    if (i >= 0) idle.splice(i, 1);
    try {
      slot.worker.terminate();
    } catch {
      // already gone
    }
  };

  const drain = () => {
    while (queue.length > 0 && busy.size < maxWorkers) queue.shift()!.go();
  };

  const aborted = (): SandboxError => new SandboxError('the call was aborted', { fatal: true });

  function start(req: JsCallRequest, resolve: (v: unknown) => void, reject: (e: Error) => void): void {
    if (req.signal?.aborted) {
      reject(aborted());
      drain();
      return;
    }
    let slot: Slot | undefined = idle.pop();
    try {
      if (!slot) {
        const worker = spawn();
        slot = { worker };
        const s = slot;
        worker.onMessage((m) => onMessage(s, m as FromWorker));
        worker.onError((e) => onWorkerError(s, e));
      }
    } catch (e) {
      reject(new SandboxError(`could not start a worker: ${e instanceof Error ? e.message : String(e)}`, { fatal: true }));
      drain();
      return;
    }
    const s = slot;
    busy.add(s);

    const call: ActiveCall = {
      id: nextId++,
      req,
      controller: new AbortController(),
      timer: undefined,
      settle: (result) => {
        if (s.current !== call) return;
        s.current = undefined;
        if (call.timer !== undefined) clearTimeout(call.timer);
        call.controller.abort(); // cancels any host request still in flight
        if (result.ok) resolve(result.value);
        else reject(result.error);
      },
    };
    s.current = call;

    // An external abort ends only this call: its worker is terminated and its host requests are aborted by settle().
    const onAbort = () => {
      if (s.current !== call) return;
      kill(s);
      call.settle({ ok: false, error: aborted() });
      drain();
    };
    if (req.signal) {
      req.signal.addEventListener('abort', onAbort, { once: true });
      const done = call.settle;
      call.settle = (result) => {
        req.signal?.removeEventListener('abort', onAbort);
        done(result);
      };
    }

    // Watchdog: terminates only this call's worker.
    call.timer = setTimeout(() => {
      kill(s);
      call.settle({ ok: false, error: new SandboxTimeout(`source call exceeded its wall-clock budget of ${req.budgetMs ?? watchdogMs} ms`, { fatal: true }) });
      drain();
    }, req.budgetMs ?? watchdogMs);

    const hostSpec: Record<string, string[]> = {};
    for (const [ns, fns] of Object.entries(req.host)) hostSpec[ns] = Object.keys(fns);
    const msg: ToWorker = { t: 'run', id: call.id, code: req.code, ...(req.sourceKey === undefined ? {} : { sourceKey: req.sourceKey }), method: req.method, args: req.args, limits: req.limits, hostSpec };
    try {
      s.worker.postMessage(msg);
    } catch (e) {
      kill(s);
      call.settle({ ok: false, error: new SandboxError(`could not reach the worker: ${e instanceof Error ? e.message : String(e)}`, { fatal: true }) });
      drain();
    }
  }

  function onMessage(slot: Slot, m: FromWorker): void {
    const call = slot.current;
    if (!call || m.id !== call.id) return;
    if (m.t === 'host') {
      void serveHostCall(slot, call, m);
      return;
    }
    // done
    if (m.ok) {
      release(slot);
      call.settle({ ok: true, value: m.value });
    } else {
      const opts = { fatal: m.fatal };
      const error = m.kind === 'timeout' ? new SandboxTimeout(m.message, opts) : m.kind === 'memory' ? new SandboxMemory(m.message, opts) : new SandboxError(m.message, opts);
      if (m.fatal) kill(slot);
      else release(slot);
      call.settle({ ok: false, error });
    }
    drain();
  }

  function release(slot: Slot): void {
    busy.delete(slot);
    if (!disposed) idle.push(slot);
    else kill(slot);
  }

  async function serveHostCall(slot: Slot, call: ActiveCall, m: Extract<FromWorker, { t: 'host' }>): Promise<void> {
    const reply = (r: { ok: true; value: unknown } | { ok: false; name: string; message: string }) => {
      if (slot.current !== call) return; // call already ended; the worker is gone or idle
      slot.worker.postMessage({ t: 'hostResult', callId: m.callId, ...r } as ToWorker);
    };
    try {
      const table = Object.hasOwn(call.req.host, m.ns) ? call.req.host[m.ns] : undefined;
      const fn = table && Object.hasOwn(table, m.fn) ? table[m.fn] : undefined;
      if (!fn) throw new Error(`host function not available: ${m.ns}.${m.fn}`);
      const value = await fn({ signal: call.controller.signal }, ...m.args);
      reply({ ok: true, value: value === undefined ? null : value });
    } catch (e) {
      reply({ ok: false, name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  function onWorkerError(slot: Slot, e: Error): void {
    const call = slot.current;
    kill(slot);
    if (call) call.settle({ ok: false, error: new SandboxError(`worker failed: ${e.message}`, { fatal: true, cause: e }) });
    drain();
  }

  return {
    call(req) {
      if (disposed) return Promise.reject(new SandboxError('runner is disposed'));
      if (req.kind === 'jvm') return Promise.reject(new SandboxError('this runner only runs JavaScript sources; a jvm call needs the JVM runner', { fatal: true }));
      return new Promise((resolve, reject) => {
        const go = () => start(req, resolve, reject);
        if (busy.size < maxWorkers) return go();
        const entry = { go, fail: reject };
        queue.push(entry);
        req.signal?.addEventListener(
          'abort',
          () => {
            const i = queue.indexOf(entry);
            if (i < 0) return; // already started; the running-call handler takes over
            queue.splice(i, 1);
            reject(aborted());
          },
          { once: true },
        );
      });
    },
    dispose() {
      disposed = true;
      for (const slot of [...busy, ...idle]) {
        const call = slot.current;
        kill(slot);
        call?.settle({ ok: false, error: new SandboxError('runner is disposed', { fatal: true }) });
      }
      for (const q of queue.splice(0)) q.fail(new SandboxError('runner is disposed', { fatal: true }));
    },
  };
}
