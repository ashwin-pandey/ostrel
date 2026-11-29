import type { Platform } from '@ostrel/ui';

export type RawConnectivity = Platform['connectivity'];

export type StableOptions = {
  /** How long a changed state must hold before it is reported (default 1.5 s). */
  settleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

/**
 * Makes a noisy connectivity source steady. WKWebView can fire `online` and `offline` repeatedly (on resume, on a
 * network path change, in bursts), and a screen that retries on every `online` event turns that into a request loop.
 * This reports a change only when the new state has held for `settleMs`, never reports a state that is already the
 * current one, and lets a flap that reverts inside the window pass unnoticed. `online()` is the settled state.
 */
export function createStableConnectivity(raw: RawConnectivity, opts: StableOptions = {}): Platform['connectivity'] {
  const settleMs = opts.settleMs ?? 1_500;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let stable = raw.online();
  let pending: unknown;
  const listeners = new Set<(online: boolean) => void>();
  let stopRaw: (() => void) | undefined;

  const onRaw = (value: boolean): void => {
    if (pending !== undefined) {
      clearTimer(pending);
      pending = undefined;
    }
    if (value === stable) return; // a flap that came back, or a repeat of the current state
    pending = setTimer(() => {
      pending = undefined;
      if (value === stable) return;
      stable = value;
      for (const fn of [...listeners]) {
        try {
          fn(stable);
        } catch {
          // one broken listener must not stop the others
        }
      }
    }, settleMs);
  };

  return {
    online: () => stable,
    subscribe(fn) {
      listeners.add(fn);
      stopRaw ??= raw.subscribe(onRaw);
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0) {
          stopRaw?.();
          stopRaw = undefined;
          if (pending !== undefined) {
            clearTimer(pending);
            pending = undefined;
          }
        }
      };
    },
  };
}
