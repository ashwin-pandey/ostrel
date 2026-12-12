import { SandboxError, type CallRequest, type Runner } from '@ostrel/source-runtime';

export type ResilientRunner = Runner & {
  /** Call when the app returns to the foreground: pings the runner and replaces it if it is dead. */
  resume(): Promise<void>;
};

const PING: CallRequest = { code: 'export default {}', method: 'ping', args: [], host: {}, budgetMs: 3_000 };

/**
 * A Runner that can be replaced underneath the core. iOS may kill the web view's workers while the app is in the
 * background; core holds one Runner for its whole life, so this wrapper forwards to the current one and `resume`
 * swaps in a fresh one when the current one no longer answers. A ping counts as "alive" when it settles at all
 * (even with an ordinary error: the engine answered) and as "dead" on a timeout or a fatal sandbox error.
 */
export function createResilientRunner(make: () => Runner, opts: { pingTimeoutMs?: number } = {}): ResilientRunner {
  const pingTimeoutMs = opts.pingTimeoutMs ?? 4_000;
  let current = make();
  let disposed = false;

  async function alive(r: Runner): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), pingTimeoutMs);
    });
    const ping = r.call(PING).then(
      () => 'ok' as const,
      (e: unknown) => (e instanceof SandboxError && e.fatal ? ('dead' as const) : ('ok' as const)),
    );
    const outcome = await Promise.race([ping, timeout]);
    clearTimeout(timer);
    return outcome === 'ok';
  }

  return {
    call: (req) => current.call(req),
    dispose() {
      disposed = true;
      current.dispose();
    },
    async resume() {
      if (disposed || (await alive(current))) return;
      current.dispose();
      current = make();
    },
  };
}

const FOREGROUND_COOLDOWN_MS = 60_000;

/**
 * What happens when the app opens or comes back to the front (plan T4.8): the library refresh, then the source update
 * check. Both are fire-and-forget (the first screen never waits for them), a failed refresh does not stop the check, and
 * a second return within a minute is ignored. Core applies its own throttles on top (6 h for the library on open, 24 h
 * for sources).
 */
export function createForegroundRefresh(deps: { updatesRun: () => Promise<unknown>; checkUpdates: () => Promise<unknown>; now?: () => number }): { onForeground(): void } {
  const now = deps.now ?? Date.now;
  let lastRun = -Infinity;
  return {
    onForeground() {
      const t = now();
      if (t - lastRun < FOREGROUND_COOLDOWN_MS) return;
      lastRun = t;
      void (async () => {
        try {
          await deps.updatesRun();
        } catch {
          // offline or a source failing is normal; the source check below is independent
        }
        try {
          await deps.checkUpdates();
        } catch {
          // same
        }
      })();
    },
  };
}
