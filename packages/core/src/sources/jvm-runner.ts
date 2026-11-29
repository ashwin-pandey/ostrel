import { SandboxError, SandboxTimeout, type CallRequest, type Runner } from '@ostrel/source-runtime';
import type { JvmPort } from '../ports';
import { isNotLoaded, type JvmPackageLoader } from './jvm-loader';
import type { JvmCallGate } from './jvm-gate';

export type JvmRunnerOptions = {
  /** Wall-clock budget per call in ms (default 45 000, like the JS runner). A stuck JVM thread cannot be killed, so the budget is enforced here too. */
  watchdogMs?: number;
  /** The heap limit to start a stopped JVM with (the user's setting). */
  heapLimitMb?: () => Promise<number>;
  /** Loads a package again when the JVM has forgotten it (before the first call of a launch, and after `not_loaded`). */
  loader?: JvmPackageLoader;
  /** Every call into the JVM takes a place here first: source calls go before image calls and never wait behind them. */
  gate?: JvmCallGate;
  /** Sleeps between the retries of a `busy` answer (default: a real timer). Core passes its clock's. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Longest one challenge solve may last, in ms, while the call's own clock is stopped (default 120 s). */
  solveMs?: number;
  /** Longest the start of the JVM plus the load of a package may take, before the call's own clock starts (default 10 minutes, the jar's cap). */
  prepareMs?: number;
};

/** The jar's answer when it already runs as many calls as it takes: not a fault of the extension. */
export function isBusy(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'busy') return true;
  return e instanceof Error && /too many calls at once/.test(e.message);
}

/** The runtime stayed busy through every retry. Not counted against the extension. */
export class JvmBusyError extends SandboxError {
  readonly code = 'BUSY' as const;
  constructor(cause?: unknown) {
    super('the extension runtime is busy, try again in a moment', cause === undefined ? {} : { cause });
    this.name = 'JvmBusyError';
  }
}

/** Solves per call that stop its clock (a third one does not), each at most `solveMs`. */
export const MAX_SOLVES = 2;
export const SOLVE_MS = 120_000;
export const BUSY_RETRIES = 3;
export const BUSY_RETRY_MS = 250;

/** No call may ask for more than this, whatever `budgetMs` says (the host's own deadline is the call timeout plus 5 s). */
export const MAX_JVM_CALL_MS = 120_000;

/**
 * A `Runner` for Android extensions on the on-device JVM (decision D8). It sits at the same seam as the QuickJS runner,
 * so the invoker's validation, error counting and call registry apply unchanged. It starts the JVM on demand.
 */
export function createJvmRunner(jvm: JvmPort, opts: JvmRunnerOptions = {}): Runner {
  const watchdogMs = opts.watchdogMs ?? 45_000;
  let disposed = false;
  let starting: Promise<void> | undefined;
  /** The pausable clocks of the calls that are running, by core's call id, so a solve event can stop the right one. */
  const clocks = new Map<string, { start(): void; end(): void }>();
  const solveMs = opts.solveMs ?? SOLVE_MS;
  const unsubscribe = jvm.onWebViewEvent((event) => {
    if (event.kind === 'solve' && 'state' in event) clocks.get(event.callId)?.[event.state === 'started' ? 'start' : 'end']();
  });

  async function ensureRunning(): Promise<void> {
    const status = await jvm.status();
    if (typeof status.maxCalls === 'number' && status.maxCalls > 0) opts.gate?.setCapacity(status.maxCalls);
    if (status.state === 'running') return;
    if (status.state === 'unavailable') throw new SandboxError(`the Android extension runtime is not available${status.detail ? `: ${status.detail}` : ''}`, { fatal: true });
    starting ??= (async () => {
      const heap = await opts.heapLimitMb?.();
      await jvm.start(heap === undefined ? undefined : { heapLimitMb: heap });
    })().finally(() => {
      starting = undefined;
    });
    await starting;
  }

  /** Rejects when the signal aborts, so a wait on the JVM or on a load ends with the call. */
  const raceAbort = <T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new SandboxError('the call was aborted', { fatal: true }));
      const onAbort = () => reject(new SandboxError('the call was aborted', { fatal: true }));
      signal?.addEventListener('abort', onAbort, { once: true });
      work.then(
        (v) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });

  /** The JVM is running and the package is loaded. Has its own bound: a first conversion of a big extension takes minutes. */
  async function prepare(req: CallRequest & { kind: 'jvm' }, force: boolean): Promise<void> {
    const bound = opts.prepareMs ?? 600_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SandboxTimeout(`starting the extension took longer than ${Math.round(bound / 1000)} s`, { fatal: true })), bound);
    });
    tooLong.catch(() => undefined);
    try {
      await Promise.race([
        raceAbort(
          (async () => {
            await ensureRunning();
            if (opts.loader) await opts.loader.ensure(req.pkg, { force, ...(req.signal ? { signal: req.signal } : {}) });
          })(),
          req.signal,
        ),
        tooLong,
      ]);
    } catch (e) {
      if (e instanceof SandboxError) throw e;
      throw new SandboxError(e instanceof Error ? e.message : String(e), { cause: e });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** One call into the JVM under its own wall-clock budget. */
  async function onceRaw(req: CallRequest & { kind: 'jvm' }): Promise<unknown> {
    const aborted = () => new SandboxError('the call was aborted', { fatal: true });
    if (req.signal?.aborted) throw aborted();
    const budgetMs = Math.min(req.budgetMs ?? watchdogMs, MAX_JVM_CALL_MS);
    const inner = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    // Settles first: the JVM answer, the budget, or the caller's abort. Either of the last two also stops the work in the JVM.
    let solveTimer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_, reject) => {
      // The call's own clock: it stops while the host solves a challenge for this call (at most MAX_SOLVES times, each at most
      // `solveMs`), so the time spent waiting for the person's site check is not charged to the source.
      let remaining = budgetMs;
      let armedAt = 0;
      let solving = false;
      let solves = 0;
      const arm = () => {
        armedAt = performance.now();
        timer = setTimeout(() => {
          inner.abort();
          reject(new SandboxTimeout(`source call exceeded its wall-clock budget of ${budgetMs} ms`, { fatal: true }));
        }, remaining);
      };
      arm();
      if (req.callId !== undefined) {
        clocks.set(req.callId, {
          start() {
            if (solving || solves >= MAX_SOLVES) return;
            solves++;
            solving = true;
            if (timer !== undefined) clearTimeout(timer);
            remaining = Math.max(1, remaining - (performance.now() - armedAt));
            solveTimer = setTimeout(() => {
              inner.abort();
              reject(new SandboxTimeout(`the site verification took longer than ${Math.round(solveMs / 1000)} s`, { fatal: true }));
            }, solveMs);
          },
          end() {
            if (!solving) return;
            solving = false;
            if (solveTimer !== undefined) clearTimeout(solveTimer);
            arm();
          },
        });
      }
      onAbort = () => {
        inner.abort();
        reject(aborted());
      };
      req.signal?.addEventListener('abort', onAbort, { once: true });
    });
    ended.catch(() => undefined);
    try {
      return await Promise.race([
        jvm.call({ pkg: req.pkg, ...(req.callId === undefined ? {} : { callId: req.callId }), ...(req.sourceKey === undefined ? {} : { sourceKey: req.sourceKey }), method: req.method, args: req.args, budgetMs }, { signal: inner.signal }),
        ended,
      ]);
    } catch (e) {
      if (e instanceof SandboxError) throw e;
      const err = new SandboxError(e instanceof Error ? e.message : String(e), { cause: e });
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (solveTimer !== undefined) clearTimeout(solveTimer);
      if (req.callId !== undefined) clocks.delete(req.callId);
      if (onAbort) req.signal?.removeEventListener('abort', onAbort);
    }
  }

  const sleep = opts.sleep ?? ((ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new SandboxError('the call was aborted', { fatal: true }));
    }, { once: true });
  }));

  /**
   * The call, inside a place in the gate (so the jar is never offered more than it takes) and outside the call's own clock. If the
   * jar still answers `busy` the place is given back and the call is tried again after a short wait; it ends as a JvmBusyError,
   * never as a fault of the extension.
   */
  async function once(req: CallRequest & { kind: 'jvm' }): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const release = opts.gate ? await opts.gate.acquire('source', { key: req.pkg, ...(req.signal ? { signal: req.signal } : {}) }).catch((e: unknown) => {
        throw new SandboxError(e instanceof Error ? e.message : 'the call was aborted', { fatal: true, cause: e });
      }) : () => undefined;
      try {
        return await onceRaw(req);
      } catch (e) {
        const cause = (e as { cause?: unknown }).cause ?? e;
        if (!isBusy(cause)) throw e;
        if (attempt >= BUSY_RETRIES) throw new JvmBusyError(e);
      } finally {
        release();
      }
      await sleep(BUSY_RETRY_MS * (attempt + 1), req.signal);
    }
  }

  return {
    async call(req: CallRequest): Promise<unknown> {
      if (disposed) throw new SandboxError('runner is disposed', { fatal: true });
      if (req.kind !== 'jvm') throw new SandboxError('this runner only runs Android extensions', { fatal: true });
      if (req.signal?.aborted) throw new SandboxError('the call was aborted', { fatal: true });
      await prepare(req, false);
      try {
        return await once(req);
      } catch (e) {
        // The JVM lost the package (a restart the adapter did not report): load it again and try once more, never more than once.
        if (!opts.loader || !isNotLoaded((e as { cause?: unknown }).cause ?? e)) throw e;
        await prepare(req, true);
        try {
          return await once(req);
        } catch (again) {
          if (isNotLoaded((again as { cause?: unknown }).cause ?? again)) throw new SandboxError('could not start this extension: the runtime does not keep it loaded', { cause: again });
          throw again;
        }
      }
    },
    dispose() {
      disposed = true;
      unsubscribe();
    },
  };
}
