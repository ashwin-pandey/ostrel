import type { JvmCall, JvmImageRequest, JvmImageResult, JvmInstalled, JvmNetHandler, JvmPort, JvmStatus, JvmWebViewEvent } from '../ports';

export type FakeJvmCall = JvmCall & { signal?: AbortSignal };

export type FakeJvm = JvmPort & {
  /** Every `call` received, in order. */
  calls: FakeJvmCall[];
  starts: number;
  /** The options of every `start` call. */
  startOptions: ({ heapLimitMb?: number } | undefined)[];
  /** Extra fields `status()` reports while the state is `running` (heap limit, launch id). */
  running: { heapLimitMb?: number; launchId?: string } | null;
  /** Answers calls; default returns null. May hang (never resolve) or throw. */
  onCall: (req: FakeJvmCall) => Promise<unknown> | unknown;
  setState(state: JvmStatus['state'], detail?: string): void;
  installed: Map<string, JvmInstalled>;
  /** What `inspectApk` and `installApk` report for a path. Default: a package named after the path with a made-up signer. */
  inspect: (path: string) => JvmInstalled | Promise<JvmInstalled>;
  inspected: string[];
  /** Every `fetchImage` request, in order. */
  imageCalls: JvmImageRequest[];
  /** Answers `fetchImage`. Default: unsupported. */
  onFetchImage: (req: JvmImageRequest) => Promise<JvmImageResult>;
  /** Every `installApk` request, in order. */
  installs: { path: string; sha256: string; pkg: string }[];
  networkHandler: JvmNetHandler | null;
  emitWebView(event: JvmWebViewEvent): void;
  /** Like emitWebView, but returns what the listeners returned, so a test can wait for them like the host does. */
  emitWebViewAsync(event: JvmWebViewEvent): Promise<void>[];
};

/** An in-memory JvmPort for tests. Starts `stopped`; `start()` makes it `running`. */
export function createFakeJvm(initial: JvmStatus['state'] = 'stopped'): FakeJvm {
  let status: JvmStatus = { state: initial };
  const listeners = new Set<(e: JvmWebViewEvent) => void | Promise<void>>();
  const fake: FakeJvm = {
    calls: [],
    starts: 0,
    startOptions: [],
    running: null,
    installed: new Map(),
    inspected: [],
    imageCalls: [],
    onFetchImage: async () => {
      throw Object.assign(new Error('fetchImage is not supported'), { code: 'unsupported' });
    },
    installs: [],
    inspect: (path) => ({ pkg: path, versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] }),
    networkHandler: null,
    onCall: () => null,
    setState(state, detail) {
      status = detail === undefined ? { state } : { state, detail };
    },
    async status() {
      return status.state === 'running' && fake.running ? { ...status, ...fake.running } : status;
    },
    async start(opts) {
      fake.starts++;
      fake.startOptions.push(opts);
      if (status.state === 'unavailable') throw new Error('the JVM is not available');
      status = { state: 'running' };
      fake.running = { ...fake.running, ...(opts?.heapLimitMb === undefined ? {} : { heapLimitMb: opts.heapLimitMb }) };
    },
    async stop() {
      status = { state: 'stopped' };
    },
    async inspectApk(req) {
      fake.inspected.push(req.path);
      return fake.inspect(req.path);
    },
    async installApk(req) {
      fake.installs.push(req);
      const info = await fake.inspect(req.path);
      fake.installed.set(info.pkg, info);
      return info;
    },
    async fetchImage(req) {
      fake.imageCalls.push(req);
      return fake.onFetchImage(req);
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
      for (const l of listeners) void l(event);
    },
    emitWebViewAsync(event) {
      return [...listeners].map((l) => Promise.resolve(l(event)));
    },
  };
  return fake;
}
