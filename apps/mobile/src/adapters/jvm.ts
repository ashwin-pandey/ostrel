import { registerPlugin } from '@capacitor/core';
import type { JvmCall, JvmNetHandler, JvmPort, JvmStatus, JvmWebViewEvent } from '@ostrel/core';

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
};

export type JvmPluginLike = {
  status(): Promise<NativeStatus>;
  start(options?: { heapMB?: number }): Promise<{ state: string; heapMB?: number }>;
  stop(): Promise<{ state: string; heapMB?: number }>;
  call(options: { key: string; pkg: string; sourceKey?: string; method: string; args: unknown[]; timeoutMs: number }): Promise<{ value: unknown }>;
  cancel(options: { key: string }): Promise<void>;
  /** Tells the host that core has stored the cookies of a solved challenge; the jar is answered only after this. */
  webSolvedAck(options: { callId: string }): Promise<void>;
  addListener(eventName: 'webSolved', listener: (data: unknown) => void): Promise<{ remove(): Promise<void> }>;
};

type SolvedPayload = { callId: string; sourceKey?: string; url: string; cookies: unknown[] };

function isSolved(data: unknown): data is SolvedPayload {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return typeof d.callId === 'string' && typeof d.url === 'string' && Array.isArray(d.cookies);
}

/** Longest a call may run; the same cap as the loopback protocol. */
export const MAX_JVM_CALL_MS = 120_000;

function abortError(): Error {
  return Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
}

function mapState(native: NativeStatus): JvmStatus {
  if (native.runtimeEmbedded === false) return { state: 'unavailable', detail: 'This build has no extension runtime.' };
  switch (native.state) {
    case 'stopped':
    case 'stopping':
      return { state: 'stopped' };
    case 'starting':
      return { state: 'starting' };
    case 'running':
      return native.heapMB === undefined ? { state: 'running' } : { state: 'running', heapLimitMb: native.heapMB };
    case 'needsRelaunch':
      return { state: 'error', detail: 'Restart the app to run these sources again.' };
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
  return info;
}

let keyCounter = 0;
function newKey(): string {
  keyCounter += 1;
  return `k${Date.now().toString(36)}-${keyCounter}`;
}

/** JvmPort over the native plugin. APK install and the network and web view hooks arrive with J2.3 and J5/J7. */
export function createIosJvm(plugin: JvmPluginLike = registerPlugin<JvmPluginLike>('JvmServer')): JvmPort {
  const webListeners = new Set<(event: JvmWebViewEvent) => void>();
  let networkHandler: JvmNetHandler | null = null;
  void networkHandler;
  let subscription: Promise<{ remove(): Promise<void> }> | null = null;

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
  return {
    async status() {
      try {
        return mapState(await plugin.status());
      } catch {
        return { state: 'unavailable', detail: 'This build has no extension runtime.' };
      }
    },
    async start() {
      await plugin.start();
    },
    async stop() {
      await plugin.stop();
    },
    async inspectApk() {
      throw new Error('inspecting APKs is not supported by the native side yet');
    },
    async installApk() {
      throw new Error('installing APKs is not supported by the native side yet');
    },
    async uninstallApk() {
      throw new Error('uninstalling APKs is not supported by the native side yet');
    },
    async call(req: JvmCall, opts?: { signal?: AbortSignal }) {
      const signal = opts?.signal;
      if (signal?.aborted) throw abortError();
      const key = newKey();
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
      }
    },
    setNetworkHandler(handler) {
      networkHandler = handler;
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
