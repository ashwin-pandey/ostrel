import type { ClockPort } from '../ports';

export type FakeClock = ClockPort & {
  /** Moves time forward, firing due timers in order. */
  advance(ms: number): Promise<void>;
};

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

export function createFakeClock(start: Date = new Date('2026-01-01T00:00:00Z')): FakeClock {
  let time = start.getTime();
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();

  const setTimer = (fn: () => void, ms: number) => {
    const id = ++seq;
    timers.set(id, { at: time + ms, fn });
    return () => {
      timers.delete(id);
    };
  };

  return {
    now: () => new Date(time),
    setTimer,
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const cancel = setTimer(resolve, ms);
        signal?.addEventListener(
          'abort',
          () => {
            cancel();
            reject(abortError());
          },
          { once: true },
        );
      }),
    advance: async (ms) => {
      const target = time + ms;
      for (;;) {
        let nextId: number | undefined;
        let nextAt = Infinity;
        for (const [id, t] of timers) {
          if (t.at <= target && (t.at < nextAt || (t.at === nextAt && nextId !== undefined && id < nextId))) {
            nextId = id;
            nextAt = t.at;
          }
        }
        if (nextId === undefined) break;
        const due = timers.get(nextId);
        timers.delete(nextId);
        time = Math.max(time, nextAt);
        due?.fn();
        await Promise.resolve();
      }
      time = target;
      await Promise.resolve();
    },
  };
}
