import { describe, expect, it } from 'vitest';
import { startNetworkSync, type NetworkPluginLike } from './network';

function fakePlugin(initial: { connected: boolean; connectionType: string }) {
  let listener: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  let removed = false;
  const plugin: NetworkPluginLike = {
    getStatus: async () => initial,
    addListener: async (_event, cb) => {
      listener = cb;
      return { remove: async () => void (removed = true) };
    },
  };
  return { plugin, emit: (s: { connected: boolean; connectionType: string }) => listener?.(s), wasRemoved: () => removed };
}

describe('startNetworkSync', () => {
  it('pushes the state at start and on every change, unmetered only for wifi and ethernet', async () => {
    const f = fakePlugin({ connected: true, connectionType: 'wifi' });
    const pushed: Array<{ online: boolean; unmetered: boolean }> = [];
    await startNetworkSync(f.plugin, (s) => pushed.push(s));
    f.emit({ connected: true, connectionType: 'cellular' });
    f.emit({ connected: true, connectionType: 'ethernet' });
    f.emit({ connected: false, connectionType: 'none' });
    f.emit({ connected: true, connectionType: 'unknown' });
    expect(pushed).toEqual([
      { online: true, unmetered: true },
      { online: true, unmetered: false },
      { online: true, unmetered: true },
      { online: false, unmetered: false },
      { online: true, unmetered: false },
    ]);
  });

  it('does not push the same state twice in a row', async () => {
    const f = fakePlugin({ connected: true, connectionType: 'wifi' });
    const pushed: unknown[] = [];
    await startNetworkSync(f.plugin, (s) => pushed.push(s));
    f.emit({ connected: true, connectionType: 'wifi' });
    expect(pushed).toHaveLength(1);
  });

  it('a throwing receiver never breaks the listener, and stop removes it', async () => {
    const f = fakePlugin({ connected: true, connectionType: 'wifi' });
    const stop = await startNetworkSync(f.plugin, () => {
      throw new Error('core not ready');
    });
    expect(() => f.emit({ connected: false, connectionType: 'none' })).not.toThrow();
    await stop();
    expect(f.wasRemoved()).toBe(true);
  });

  it('treats a failing getStatus as offline-unknown: not unmetered, and keeps listening', async () => {
    const f = fakePlugin({ connected: true, connectionType: 'wifi' });
    f.plugin.getStatus = async () => {
      throw new Error('no plugin');
    };
    const pushed: Array<{ online: boolean; unmetered: boolean }> = [];
    await startNetworkSync(f.plugin, (s) => pushed.push(s));
    expect(pushed[0]).toEqual({ online: true, unmetered: false });
    f.emit({ connected: true, connectionType: 'wifi' });
    expect(pushed.at(-1)).toEqual({ online: true, unmetered: true });
  });
});
