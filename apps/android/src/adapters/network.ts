import type { PluginListenerHandle } from '@capacitor/core';

/** The part of `@capacitor/network` we use. */
export type NetworkPluginLike = {
  getStatus(): Promise<{ connected: boolean; connectionType: string }>;
  addListener(event: 'networkStatusChange', cb: (s: { connected: boolean; connectionType: string }) => void): Promise<Pick<PluginListenerHandle, 'remove'>>;
};

export type NetworkState = { online: boolean; unmetered: boolean };

/** Wi-Fi and wired connections are unmetered; cellular, unknown and none are not (the "Wi-Fi only" rule fails safe). */
const UNMETERED = new Set(['wifi', 'ethernet']);

const toState = (s: { connected: boolean; connectionType: string }): NetworkState => ({ online: s.connected, unmetered: s.connected && UNMETERED.has(s.connectionType) });

/**
 * Tells core about the network now and on every change (`core.downloads.setNetwork`). The same state twice in a row is
 * not repeated, a failing receiver never breaks the listener, and a plugin that cannot report a status counts as
 * online and metered until the first change arrives. Returns a function that stops listening.
 */
export async function startNetworkSync(plugin: NetworkPluginLike, receive: (s: NetworkState) => void): Promise<() => Promise<void>> {
  let last: NetworkState | null = null;
  const push = (s: NetworkState) => {
    if (last && last.online === s.online && last.unmetered === s.unmetered) return;
    last = s;
    try {
      receive(s);
    } catch {
      // core may not be ready yet; the next change pushes again
    }
  };
  let first: NetworkState;
  try {
    first = toState(await plugin.getStatus());
  } catch {
    first = { online: true, unmetered: false };
  }
  push(first);
  const handle = await plugin.addListener('networkStatusChange', (s) => push(toState(s)));
  return () => handle.remove();
}
