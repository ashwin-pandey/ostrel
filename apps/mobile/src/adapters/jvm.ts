import { registerPlugin } from '@capacitor/core';
import type { JvmCall, JvmNetHandler, JvmPort, JvmStatus, JvmWebViewEvent } from '@ostrel/core';

/**
 * The native JvmServer plugin's surface (JvmServerPlugin.swift). This file and `Surface` in the Swift plugin are the only
 * places that know the shapes crossing the Capacitor boundary. Nothing here carries an address, a port or a token: the
 * channel to the JVM is private to the native side.
 */
export type JvmPluginLike = {
  status(): Promise<{ state: string; heapMB?: number }>;
  start(options?: { heapMB?: number }): Promise<{ state: string; heapMB?: number }>;
  stop(): Promise<{ state: string; heapMB?: number }>;
  call(options: { key: string; pkg: string; sourceKey?: string; method: string; args: unknown[]; timeoutMs: number }): Promise<{ value: unknown }>;
  cancel(options: { key: string }): Promise<void>;
};

/** Longest a call may run; the same cap as the loopback protocol. */
export const MAX_JVM_CALL_MS = 120_000;

function abortError(): Error {
  return Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
}

function mapState(native: { state: string; heapMB?: number }): JvmStatus {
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
      return () => void webListeners.delete(listener);
    },
  };
}
