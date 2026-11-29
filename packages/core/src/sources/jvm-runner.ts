import { SandboxError, SandboxTimeout, type CallRequest, type Runner } from '@ostrel/source-runtime';
import type { JvmPort } from '../ports';

export type JvmRunnerOptions = {
  /** Wall-clock budget per call in ms (default 45 000, like the JS runner). A stuck JVM thread cannot be killed, so the budget is enforced here too. */
  watchdogMs?: number;
  /** The heap limit to start a stopped JVM with (the user's setting). */
  heapLimitMb?: () => Promise<number>;
};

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

  async function ensureRunning(): Promise<void> {
    const status = await jvm.status();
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

  return {
    async call(req: CallRequest): Promise<unknown> {
      if (disposed) throw new SandboxError('runner is disposed', { fatal: true });
      if (req.kind !== 'jvm') throw new SandboxError('this runner only runs Android extensions', { fatal: true });
      const aborted = () => new SandboxError('the call was aborted', { fatal: true });
      if (req.signal?.aborted) throw aborted();
      const budgetMs = Math.min(req.budgetMs ?? watchdogMs, MAX_JVM_CALL_MS);
      const inner = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      // Settles first: the JVM answer, the budget, or the caller's abort. Either of the last two also stops the work in the JVM.
      const ended = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          inner.abort();
          reject(new SandboxTimeout(`source call exceeded its wall-clock budget of ${budgetMs} ms`, { fatal: true }));
        }, budgetMs);
        onAbort = () => {
          inner.abort();
          reject(aborted());
        };
        req.signal?.addEventListener('abort', onAbort, { once: true });
      });
      ended.catch(() => undefined);
      try {
        return await Promise.race([
          (async () => {
            await ensureRunning();
            if (inner.signal.aborted) throw aborted();
            return jvm.call({ pkg: req.pkg, ...(req.callId === undefined ? {} : { callId: req.callId }), ...(req.sourceKey === undefined ? {} : { sourceKey: req.sourceKey }), method: req.method, args: req.args, budgetMs }, { signal: inner.signal });
          })(),
          ended,
        ]);
      } catch (e) {
        if (e instanceof SandboxError) throw e;
        throw new SandboxError(e instanceof Error ? e.message : String(e), { cause: e });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (onAbort) req.signal?.removeEventListener('abort', onAbort);
      }
    },
    dispose() {
      disposed = true;
    },
  };
}
