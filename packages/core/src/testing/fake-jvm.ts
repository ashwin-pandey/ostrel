import type { JvmCall, JvmInstalled, JvmNetHandler, JvmPort, JvmStatus, JvmWebViewEvent } from '../ports';

export type FakeJvmCall = JvmCall & { signal?: AbortSignal };

export type FakeJvm = JvmPort & {
  /** Every `call` received, in order. */
  calls: FakeJvmCall[];
  starts: number;
  /** Answers calls; default returns null. May hang (never resolve) or throw. */
  onCall: (req: FakeJvmCall) => Promise<unknown> | unknown;
  setState(state: JvmStatus['state'], detail?: string): void;
  installed: Map<string, JvmInstalled>;
  networkHandler: JvmNetHandler | null;
  emitWebView(event: JvmWebViewEvent): void;
};

/** An in-memory JvmPort for tests. Starts `stopped`; `start()` makes it `running`. */
export function createFakeJvm(initial: JvmStatus['state'] = 'stopped'): FakeJvm {
  let status: JvmStatus = { state: initial };
  const listeners = new Set<(e: JvmWebViewEvent) => void>();
  const fake: FakeJvm = {
    calls: [],
    starts: 0,
    installed: new Map(),
    networkHandler: null,
    onCall: () => null,
    setState(state, detail) {
      status = detail === undefined ? { state } : { state, detail };
    },
    async status() {
      return status;
    },
    async start() {
      fake.starts++;
      if (status.state === 'unavailable') throw new Error('the JVM is not available');
      status = { state: 'running' };
    },
    async stop() {
      status = { state: 'stopped' };
    },
    async installApk(req) {
      const info: JvmInstalled = { pkg: req.path, versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] };
      fake.installed.set(info.pkg, info);
      return info;
    },
    async uninstallApk(pkg) {
      fake.installed.delete(pkg);
    },
    async call(req, opts) {
      const entry: FakeJvmCall = opts?.signal ? { ...req, signal: opts.signal } : { ...req };
      fake.calls.push(entry);
      return fake.onCall(entry);
    },
    setNetworkHandler(handler) {
      fake.networkHandler = handler;
    },
    onWebViewEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emitWebView(event) {
      for (const l of listeners) l(event);
    },
  };
  return fake;
}
