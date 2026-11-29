import { registerPlugin } from '@capacitor/core';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError } from '@ostrel/core';
import type { JvmCall, JvmImageRequest, JvmInstalled, JvmNetHandler, JvmPort, JvmStatus, JvmWebViewEvent } from '@ostrel/core';

/**
 * The native JvmServer plugin's surface (JvmServerPlugin.swift). This file and `Surface` in the Swift plugin are the only
 * places that know the shapes crossing the Capacitor boundary. Nothing here carries an address, a port or a token: the
 * channel to the JVM is private to the native side.
 */
export type NativeStatus = {
  state: string;
  heapMB?: number;
  /** False when this build carries no extension runtime. */
  runtimeEmbedded?: boolean;
  footprintMB?: number;
  availableMB?: number;
  restartNeeded?: boolean;
  /** Changes with every launch of the VM. */
  launchId?: string;
  /** Why the last start failed: a short plain message, absent when it did not. */
  detail?: string;
  /** The jar's own version, from its `ready`. */
  serverVersion?: string;
};

export type JvmPluginLike = {
  status(): Promise<NativeStatus>;
  start(options?: { heapMB?: number }): Promise<{ state: string; heapMB?: number }>;
  stop(): Promise<{ state: string; heapMB?: number }>;
  call(options: { key: string; pkg: string; sourceKey?: string; method: string; args: unknown[]; timeoutMs: number }): Promise<{ value: unknown }>;
  cancel(options: { key: string }): Promise<void>;
  /** `timeoutMs` is the load budget the host asks the jar for (and waits for, plus its own grace). */
  installApk(options: { path: string; sha256: string; pkg: string; timeoutMs?: number }): Promise<{ value: unknown }>;
  inspectApk(options: { path: string }): Promise<{ value: unknown }>;
  uninstallApk(options: { pkg: string }): Promise<void>;
  /** Tells the host that core has stored the cookies of a solved challenge; the jar is answered only after this. */
  webSolvedAck(options: { callId: string }): Promise<void>;
  /** Turns the native network relay on or off. Off means the jar's requests fail closed on the native side. */
  netHandler(options: { enabled: boolean }): Promise<void>;
  /** `bodyPath` is an app-relative `jvm-net/<name>` file written by core: the host hands it to the jar and deletes it. */
  netReply(options: { id: string; status: number; headers: [string, string][]; finalUrl: string; bodyB64?: string; bodyPath?: string }): Promise<void>;
  /** Moves a file the jar wrote (a plain name in the shared folder) to an app-relative path, where core's file port reads it. */
  takeFile(options: { file: string; to: string }): Promise<void>;
  netFail(options: { id: string; code: string; message: string }): Promise<void>;
  addListener(eventName: 'webSolved' | 'netRequest' | 'netAbort' | 'loadProgress', listener: (data: unknown) => void): Promise<{ remove(): Promise<void> }>;
};

/**
 * The load budget for an APK. The first load of a big extension converts its code in pure CPU, which takes minutes on the
 * phone; the conversion is cached afterwards. The jar caps it at 10 minutes.
 */
export const INSTALL_TIMEOUT_MS = 300_000;

/** What the host reports while the jar prepares an APK: which package, what it is doing, and for how long (milliseconds). */
export type LoadProgressEvent = { pkg: string; step: 'converting' | 'starting'; elapsedMs: number };

/** JvmPort plus what only this adapter offers. */
export type IosJvm = JvmPort & {
  /** Calls `listener` for every progress report of an APK being prepared. Returns the function that removes it. */
  onLoadProgress(listener: (event: LoadProgressEvent) => void): () => void;
};

/** Largest request body the relay forwards to core (protocol section 4.2). */
export const MAX_NET_REQUEST_BODY_BYTES = 2 * 1024 * 1024;
const NET_METHODS = new Set(['GET', 'POST', 'HEAD']);

type NetFrame = { id: string; key: string; method: string; url: string; headers: [string, string][]; bodyB64?: string };

function isNetFrame(d: unknown): d is NetFrame {
  if (typeof d !== 'object' || d === null) return false;
  const f = d as Record<string, unknown>;
  return (
    typeof f.id === 'string' && typeof f.key === 'string' && typeof f.method === 'string' && typeof f.url === 'string' &&
    Array.isArray(f.headers) && f.headers.every((h) => Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string') &&
    (f.bodyB64 === undefined || typeof f.bodyB64 === 'string')
  );
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Maps what the gateway throws onto the protocol's net.err codes. */
function netCode(e: unknown): string {
  if (e instanceof BlockedAddressError) return 'blocked';
  if (e instanceof HttpTimeoutError) return 'timeout';
  if (e instanceof BodyTooLargeError) return 'too_large';
  if (e instanceof Error && e.name === 'AbortError') return 'aborted';
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && ['blocked', 'timeout', 'aborted', 'too_large', 'tls', 'dns', 'network'].includes(code)) return code;
  return 'network';
}

function coded(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/** The only place core puts large response bodies for the jar (`JvmNetResponse.bodyPath`). */
const BODY_PATH_PATTERN = /^jvm-net\/[A-Za-z0-9._-]{1,64}$/;
/** A file the jar wrote into the shared folder: a plain name only. */
const IO_FILE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const IMAGE_DIR = 'jvm-img';

const PKG_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * The jar's answer to apk.load or apk.inspect, checked field by field: the signer, library version and package are
 * never guessed. `expectedPkg` is the package the caller asked for: if the answer names another one it is refused, and
 * an answer that names none is taken to be for it (load only; inspect passes no expected package).
 */
function toInstalled(value: unknown, expectedPkg?: string): JvmInstalled {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const answered = typeof v.pkg === 'string' ? v.pkg : expectedPkg;
  if (answered === undefined || !PKG_PATTERN.test(answered) || (expectedPkg !== undefined && answered !== expectedPkg)) {
    throw coded('the extension runtime named a different package than the one asked for', 'internal');
  }
  const pkg = answered;
  const sources = v.sources;
  const okSources =
    Array.isArray(sources) &&
    sources.every((s) => typeof s === 'object' && s !== null && typeof (s as Record<string, unknown>).key === 'string' && typeof (s as Record<string, unknown>).name === 'string' && typeof (s as Record<string, unknown>).lang === 'string');
  if (typeof v.versionCode !== 'number' || typeof v.libVersion !== 'number' || typeof v.signerSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(v.signerSha256) || !okSources) {
    throw coded('the extension runtime did not report the version, signer and sources of this APK', 'internal');
  }
  const out: JvmInstalled = {
    pkg,
    versionCode: v.versionCode,
    libVersion: v.libVersion,
    signerSha256: v.signerSha256.toLowerCase(),
    sources: (sources as Record<string, unknown>[]).map((s) => {
      const src: JvmInstalled['sources'][number] = { key: s.key as string, name: s.name as string, lang: s.lang as string };
      if (typeof s.homeUrl === 'string') src.homeUrl = s.homeUrl;
      return src;
    }),
  };
  if (Array.isArray(v.androidPermissions) && v.androidPermissions.every((p) => typeof p === 'string')) out.androidPermissions = v.androidPermissions as string[];
  return out;
}

type SolvedPayload = { callId: string; sourceKey?: string; url: string; cookies: unknown[] };

function isSolved(data: unknown): data is SolvedPayload {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return typeof d.callId === 'string' && typeof d.url === 'string' && Array.isArray(d.cookies);
}

function isLoadProgress(data: unknown): data is LoadProgressEvent {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return typeof d.pkg === 'string' && PKG_PATTERN.test(d.pkg) && (d.step === 'converting' || d.step === 'starting') && Number.isInteger(d.elapsedMs) && (d.elapsedMs as number) >= 0;
}

/** Longest a call may run; the same cap as the loopback protocol. */
export const MAX_JVM_CALL_MS = 120_000;

function abortError(): Error {
  return Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
}

function mapState(native: NativeStatus): JvmStatus {
  if (native.runtimeEmbedded === false) return { state: 'unavailable', detail: 'This build has no extension runtime.' };
  const reason = typeof native.detail === 'string' && native.detail.length > 0 ? native.detail.slice(0, 240) : undefined;
  switch (native.state) {
    case 'stopped':
      return reason ? { state: 'error', detail: reason } : { state: 'stopped' };
    case 'stopping':
      return { state: 'stopped' };
    case 'starting':
      return { state: 'starting' };
    case 'running':
      return {
        state: 'running',
        ...(native.heapMB === undefined ? {} : { heapLimitMb: native.heapMB }),
        ...(typeof native.launchId === 'string' && native.launchId.length > 0 ? { launchId: native.launchId } : {}),
      };
    case 'needsRelaunch':
      return { state: 'error', detail: reason ?? 'Restart the app to run these sources again.' };
    default:
      return { state: 'error', detail: 'The extension runtime reported an unknown state.' };
  }
}

/** What a status screen shows beyond JvmStatus: whether the runtime is embedded, the heap setting and memory readings. */
export type JvmRuntimeInfo = {
  runtimeEmbedded: boolean;
  heapSettingMb?: number;
  footprintMb?: number;
  availableMb?: number;
  restartNeeded: boolean;
  /** The native state name (stopped, running, ...), absent when the plugin could not be read. */
  state?: string;
  serverVersion?: string;
};

/** Reads the native status once. A missing plugin reads as "no runtime". Absent readings stay absent. */
export async function readJvmRuntimeInfo(plugin: JvmPluginLike = registerPlugin<JvmPluginLike>('JvmServer')): Promise<JvmRuntimeInfo> {
  let n: NativeStatus;
  try {
    n = await plugin.status();
  } catch {
    return { runtimeEmbedded: false, restartNeeded: false };
  }
  const info: JvmRuntimeInfo = { runtimeEmbedded: n.runtimeEmbedded !== false, restartNeeded: n.restartNeeded === true };
  if (n.heapMB !== undefined) info.heapSettingMb = n.heapMB;
  if (n.footprintMB !== undefined) info.footprintMb = n.footprintMB;
  if (n.availableMB !== undefined) info.availableMb = n.availableMB;
  info.state = n.state;
  if (typeof n.serverVersion === 'string' && /^[A-Za-z0-9._+-]{1,64}$/.test(n.serverVersion)) info.serverVersion = n.serverVersion;
  return info;
}

let keyCounter = 0;
function newKey(): string {
  keyCounter += 1;
  return `k${Date.now().toString(36)}-${keyCounter}`;
}

/** JvmPort over the native plugin. APK install and the network and web view hooks arrive with J2.3 and J5/J7. */
export function createIosJvm(plugin: JvmPluginLike = registerPlugin<JvmPluginLike>('JvmServer'), opts: { keepAwake?: (on: boolean) => Promise<void> } = {}): IosJvm {
  const webListeners = new Set<(event: JvmWebViewEvent) => void>();
  const progressListeners = new Set<(event: LoadProgressEvent) => void>();
  let progressSub: Promise<{ remove(): Promise<void> }> | null = null;
  // The screen stays on while a package is prepared (it can take minutes); counted, so overlapping installs share it.
  let awakeCount = 0;
  const awake = (on: boolean): void => {
    awakeCount += on ? 1 : -1;
    if (on ? awakeCount === 1 : awakeCount === 0) void Promise.resolve(opts.keepAwake?.(on)).catch(() => {});
  };
  let networkHandler: JvmNetHandler | null = null;
  let subscription: Promise<{ remove(): Promise<void> }> | null = null;
  const activeCalls = new Map<string, { pkg: string; sourceKey?: string }>();
  const netControllers = new Map<string, AbortController>();
  let netSubs: Promise<{ remove(): Promise<void> }>[] = [];

  const fail = (id: string, code: string, message: string) => plugin.netFail({ id, code, message }).catch(() => {});

  // A request from the jar: validated here, answered by core's handler (the gateway), never sent anywhere else.
  const relayNet = async (data: unknown): Promise<void> => {
    if (!isNetFrame(data) || !networkHandler) return;
    const f = data;
    if (!NET_METHODS.has(f.method)) return void (await fail(f.id, 'unsupported_method', 'only GET, POST and HEAD'));
    const call = activeCalls.get(f.key);
    if (!call) return void (await fail(f.id, 'blocked', 'no such call'));
    if (f.bodyB64 !== undefined && (f.bodyB64.length / 4) * 3 > MAX_NET_REQUEST_BODY_BYTES) return void (await fail(f.id, 'too_large', 'request body over 2 MiB'));
    const headers: Record<string, string> = {};
    for (const [n, v] of f.headers) headers[n] = n in headers ? `${headers[n]}, ${v}` : v;
    const controller = new AbortController();
    netControllers.set(f.id, controller);
    try {
      const req: Parameters<JvmNetHandler>[0] = { callId: f.key, pkg: call.pkg, method: f.method, url: f.url, headers };
      if (call.sourceKey !== undefined) req.sourceKey = call.sourceKey;
      if (f.bodyB64 !== undefined) req.body = fromBase64(f.bodyB64);
      const res = await networkHandler(req, { signal: controller.signal });
      if (controller.signal.aborted) return; // the jar gave up; nothing is sent for it
      if (res.bodyPath !== undefined && !BODY_PATH_PATTERN.test(res.bodyPath)) return void (await fail(f.id, 'internal', 'the response body path is not a jvm-net file'));
      const pairs: [string, string][] = Object.entries(res.headers).flatMap(([n, vs]) => vs.map((v): [string, string] => [n, v]));
      const reply: Parameters<JvmPluginLike['netReply']>[0] = { id: f.id, status: res.status, headers: pairs, finalUrl: f.url };
      if (res.bodyPath !== undefined) reply.bodyPath = res.bodyPath;
      else if (res.body !== undefined && res.body.length > 0) reply.bodyB64 = toBase64(res.body);
      await plugin.netReply(reply).catch(() => {});
    } catch (e) {
      if (!controller.signal.aborted) await fail(f.id, netCode(e), e instanceof Error ? e.message.slice(0, 200) : 'request failed');
    } finally {
      netControllers.delete(f.id);
    }
  };

  const stopNetRelay = () => {
    for (const c of netControllers.values()) c.abort();
    netControllers.clear();
    const subs = netSubs;
    netSubs = [];
    for (const s of subs) void s.then((h) => h.remove()).catch(() => {});
  };

  // A solve is relayed to every listener; the host is acked only if all of them resolve. A listener that fails (or no
  // listener at all) means no ack, and the host fails the solve after its own timeout rather than wait forever.
  const relaySolved = async (data: unknown): Promise<void> => {
    if (!isSolved(data) || webListeners.size === 0) return;
    const event: JvmWebViewEvent = { kind: 'solved', data };
    try {
      await Promise.all([...webListeners].map((l) => Promise.resolve(l(event) as unknown)));
    } catch {
      return;
    }
    await plugin.webSolvedAck({ callId: data.callId }).catch(() => {});
  };
  // Work that does not come through core's runner (inspect, install, image fetch) needs the jar running, and the native side
  // answers "jar not running" otherwise. The heap is the one the host stored from the user's setting.
  let starting: Promise<void> | null = null;
  const ensureRunning = (): Promise<void> => {
    starting ??= (async () => {
      let native: NativeStatus;
      try {
        native = await plugin.status();
      } catch {
        throw coded('This build has no extension runtime.', 'unavailable');
      }
      if (native.runtimeEmbedded === false) throw coded('This build has no extension runtime.', 'unavailable');
      if (native.state !== 'running') await plugin.start();
    })().finally(() => {
      starting = null;
    });
    return starting;
  };

  /**
   * One rpc.call. The key is core's call id when it gave one: the jar puts that id on the network requests of the call, and
   * core's network handler finds the call (its budget, its source) by it.
   */
  async function runCall(req: JvmCall, signal: AbortSignal | undefined): Promise<unknown> {
    if (signal?.aborted) throw abortError();
    const key = req.callId ?? newKey();
    if (activeCalls.has(key)) throw coded('a call with this id is already running', 'bad_request');
    activeCalls.set(key, req.sourceKey === undefined ? { pkg: req.pkg } : { pkg: req.pkg, sourceKey: req.sourceKey });
    const timeoutMs = Math.min(req.budgetMs ?? MAX_JVM_CALL_MS, MAX_JVM_CALL_MS);
    const options: Parameters<JvmPluginLike['call']>[0] = { key, pkg: req.pkg, method: req.method, args: req.args, timeoutMs };
    if (req.sourceKey !== undefined) options.sourceKey = req.sourceKey;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return;
      onAbort = () => {
        void plugin.cancel({ key }).catch(() => {});
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const done = plugin.call(options);
      done.catch(() => {}); // an abort wins the race; the late native result must not be an unhandled rejection
      return (await Promise.race([done, aborted])).value;
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      activeCalls.delete(key);
    }
  }

  return {
    async status() {
      try {
        return mapState(await plugin.status());
      } catch {
        return { state: 'unavailable', detail: 'This build has no extension runtime.' };
      }
    },
    async start(opts) {
      await (opts?.heapLimitMb === undefined ? plugin.start() : plugin.start({ heapMB: opts.heapLimitMb }));
    },
    async stop() {
      await plugin.stop();
    },
    // The extension fetches the image itself (its interceptors rewrite or descramble it) and leaves it in the shared folder;
    // the host moves that file into app storage and core takes it over. A jar without the method answers `unsupported`.
    async fetchImage(req: JvmImageRequest, opts?: { signal?: AbortSignal }) {
      await ensureRunning();
      const value = await runCall({ pkg: req.pkg, ...(req.sourceKey === undefined ? {} : { sourceKey: req.sourceKey }), ...(req.callId === undefined ? {} : { callId: req.callId }), method: 'fetchImage', args: [{ url: req.url, headers: req.headers }], ...(req.budgetMs === undefined ? {} : { budgetMs: req.budgetMs }) }, opts?.signal);
      const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
      if (typeof v.file !== 'string' || !IO_FILE_PATTERN.test(v.file) || /^\.+$/.test(v.file) || typeof v.mime !== 'string') {
        throw coded('the extension runtime returned an image answer that is not a file name and a content type', 'internal');
      }
      const to = `${IMAGE_DIR}/${globalThis.crypto.randomUUID()}`;
      await plugin.takeFile({ file: v.file, to });
      return { path: to, mime: v.mime };
    },
    // The jar verifies the signature and reports the facts without loading anything; `sources` is empty on purpose
    // (core takes them from the repository index). The package comes from the answer, not from the caller.
    async inspectApk(req: { path: string }) {
      await ensureRunning();
      const res = await plugin.inspectApk({ path: req.path });
      return toInstalled(res.value);
    },
    // The jar needs the package id to load an APK (apk.load). JvmPort's request does not carry one yet, so a caller passes
    // it as an extra field; without it the install is refused before anything is sent.
    async installApk(req: { path: string; sha256: string; pkg?: string }) {
      if (typeof req.pkg !== 'string' || req.pkg.length === 0) throw coded('installApk needs the package id (pkg)', 'bad_request');
      awake(true);
      try {
        await ensureRunning();
        const res = await plugin.installApk({ path: req.path, sha256: req.sha256, pkg: req.pkg, timeoutMs: INSTALL_TIMEOUT_MS });
        return toInstalled(res.value, req.pkg);
      } finally {
        awake(false);
      }
    },
    async uninstallApk(pkg: string) {
      if (pkg.length === 0) throw coded('uninstallApk needs the package id (pkg)', 'bad_request');
      await plugin.uninstallApk({ pkg });
    },
    call: (req: JvmCall, opts?: { signal?: AbortSignal }) => runCall(req, opts?.signal),
    setNetworkHandler(handler) {
      networkHandler = handler;
      if (handler && netSubs.length === 0) {
        netSubs = [
          plugin.addListener('netRequest', (d) => void relayNet(d)),
          plugin.addListener('netAbort', (d) => {
            const id = typeof d === 'object' && d !== null ? (d as { id?: unknown }).id : undefined;
            if (typeof id === 'string') netControllers.get(id)?.abort();
          }),
        ];
        void plugin.netHandler({ enabled: true }).catch(() => {});
      } else if (!handler) {
        stopNetRelay();
        void plugin.netHandler({ enabled: false }).catch(() => {});
      }
    },
    onLoadProgress(listener) {
      progressListeners.add(listener);
      progressSub ??= plugin.addListener('loadProgress', (data) => {
        if (!isLoadProgress(data)) return;
        for (const l of [...progressListeners]) {
          try {
            l({ pkg: data.pkg, step: data.step, elapsedMs: data.elapsedMs });
          } catch {
            // one bad listener must not stop the others
          }
        }
      });
      return () => {
        progressListeners.delete(listener);
        if (progressListeners.size === 0 && progressSub) {
          const s = progressSub;
          progressSub = null;
          void s.then((h) => h.remove()).catch(() => {});
        }
      };
    },
    onWebViewEvent(listener) {
      webListeners.add(listener);
      subscription ??= plugin.addListener('webSolved', (data) => void relaySolved(data));
      return () => {
        webListeners.delete(listener);
        if (webListeners.size === 0 && subscription) {
          const s = subscription;
          subscription = null;
          void s.then((h) => h.remove()).catch(() => {});
        }
      };
    },
  };
}
