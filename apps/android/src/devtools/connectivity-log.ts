// Debug aid for the repeated online/offline events seen in the web view on a device. It records every event that
// could explain them (the connectivity events, focus, page show and hide, visibility) with the browser's own
// onLine flag and the time since the previous event, and writes the newest lines to a file that
// `xcrun devicectl device copy from ... --source "Library/Application Support/ostrel/debug/connectivity.log"` can fetch.
// It is switched on only by the launch argument `-ostrel-debug-connectivity`, which the native side passes through in
// Debug builds only.

export const CONNECTIVITY_LOG_ARGUMENT = '-ostrel-debug-connectivity';
export const CONNECTIVITY_LOG_PATH = 'debug/connectivity.log';

type Listenable = { addEventListener(type: string, fn: () => void): void; removeEventListener(type: string, fn: () => void): void };

export type LogEntry = { at: string; event: string; onLine: boolean; visibility: string; sinceLastMs: number | null; sinceSameMs: number | null };

export type ConnectivityLogOptions = {
  win: Listenable;
  doc: Listenable & { visibilityState: string };
  onLine: () => boolean;
  now?: () => number;
  /** Receives the whole current log text after every event. */
  write?: (text: string) => void | Promise<void>;
  max?: number;
};

const WINDOW_EVENTS = ['online', 'offline', 'focus', 'blur', 'pageshow', 'pagehide'] as const;

export function startConnectivityLog(opts: ConnectivityLogOptions) {
  const now = opts.now ?? (() => Date.now());
  const max = opts.max ?? 500;
  const entries: LogEntry[] = [];
  const times: number[] = [];
  const lastOf = new Map<string, number>();
  let last: number | null = null;
  let chain: Promise<void> = Promise.resolve();

  const text = () => entries.map((e) => `${e.at} ${e.event} onLine=${e.onLine} visibility=${e.visibility} sinceLast=${e.sinceLastMs ?? '-'}ms sinceSame=${e.sinceSameMs ?? '-'}ms`).join('\n') + '\n';

  const record = (event: string) => {
    const t = now();
    entries.push({ at: new Date(t).toISOString(), event, onLine: opts.onLine(), visibility: opts.doc.visibilityState, sinceLastMs: last === null ? null : t - last, sinceSameMs: lastOf.has(event) ? t - (lastOf.get(event) as number) : null });
    times.push(t);
    if (entries.length > max) {
      entries.shift();
      times.shift();
    }
    last = t;
    lastOf.set(event, t);
    if (opts.write) {
      const body = text();
      chain = chain.then(() => Promise.resolve(opts.write?.(body)).catch(() => undefined)); // the log must never break the app
    }
  };

  const handlers = new Map<string, () => void>();
  const attach = (target: Listenable, event: string) => {
    const fn = () => record(event);
    handlers.set(`${event}`, fn);
    target.addEventListener(event, fn);
    return () => target.removeEventListener(event, fn);
  };
  const detach = [...WINDOW_EVENTS.map((e) => attach(opts.win, e)), attach(opts.doc, 'visibilitychange')];

  return {
    stop: () => detach.forEach((d) => d()),
    entries: () => [...entries],
    text,
    /** Counts per event, and the largest number of online/offline events inside any 10 s span: a flap shows up here. */
    summary() {
      const counts: Record<string, number> = {};
      for (const e of entries) counts[e.event] = (counts[e.event] ?? 0) + 1;
      const net = entries.map((e, i) => ({ e, t: times[i] as number })).filter(({ e }) => e.event === 'online' || e.event === 'offline');
      let burst = 0;
      for (let i = 0, j = 0; i < net.length; i++) {
        while ((net[i] as { t: number }).t - (net[j] as { t: number }).t > 10_000) j++;
        burst = Math.max(burst, i - j + 1);
      }
      return { counts, maxNetworkEventsIn10s: burst, flapping: burst >= 4 };
    },
    flush: () => chain,
  };
}
