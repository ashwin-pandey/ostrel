import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JvmPort } from '@ostrel/core';

const registered: string[] = [];
vi.mock('@capacitor/core', async (orig) => ({
  ...(await orig<typeof import('@capacitor/core')>()),
  registerPlugin: (name: string) => {
    registered.push(name);
    return { status: async () => ({ state: 'stopped', runtimeEmbedded: false }) };
  },
}));
vi.mock('./adapters/db', () => ({ createIosDb: async () => ({ query: async () => [], exec: async () => undefined, transaction: async (f: () => unknown) => f(), close: async () => undefined }) }));
vi.mock('./adapters/files', () => ({ createIosFiles: () => ({}) }));
vi.mock('./adapters/secrets', () => ({ createIosSecrets: () => ({}) }));
vi.mock('./adapters/http', () => ({ createIosHttp: () => ({}) }));

beforeEach(() => {
  registered.length = 0;
});

describe('the iOS ports include the extension runtime port', () => {
  it('ports.jvm is present, backed by the JvmServer plugin, so core builds its APK runner and network bridge', async () => {
    const { openIosPorts } = await import('./ios-ports');
    const ports = await openIosPorts();
    expect(ports.jvm).toBeDefined();
    expect(registered).toContain('JvmServer');
    expect(Object.keys(ports.jvm as JvmPort)).toEqual(expect.arrayContaining(['status', 'start', 'stop', 'inspectApk', 'installApk', 'uninstallApk', 'fetchImage', 'call', 'setNetworkHandler', 'onWebViewEvent']));
  });

  it('a build without the runtime still has the port and says plainly that it is unavailable', async () => {
    const { openIosPorts } = await import('./ios-ports');
    const ports = await openIosPorts();
    expect(await ports.jvm!.status()).toMatchObject({ state: 'unavailable' });
  });

  it('a caller can pass its own port (tests, other hosts)', async () => {
    const { openIosPorts } = await import('./ios-ports');
    const own = { status: async () => ({ state: 'stopped' }) } as unknown as JvmPort;
    expect((await openIosPorts({ jvm: own })).jvm).toBe(own);
  });
});
