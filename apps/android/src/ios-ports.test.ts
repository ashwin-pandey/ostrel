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
const dbOpens: { name: string; encrypted?: boolean }[] = [];
const stubDb = { query: async () => [], exec: async () => undefined, transaction: async (f: () => unknown) => f(), close: async () => undefined };
vi.mock('./adapters/db', () => ({ createIosDb: async (o: { name: string; encrypted?: boolean }) => (dbOpens.push(o), stubDb) }));
const prepared: { path: string; name: string }[] = [];
vi.mock('./adapters/db-open', async (orig) => ({
  ...(await orig<typeof import('./adapters/db-open')>()),
  openDatabase: async (deps: { name: string; path: string; open: (o: { name: string; encrypted: boolean }) => Promise<unknown> }) => {
    prepared.push({ path: deps.path, name: deps.name });
    return deps.open({ name: deps.name, encrypted: true });
  },
}));
vi.mock('./adapters/files', () => ({ createIosFiles: () => ({}) }));
vi.mock('./adapters/secrets', () => ({ createIosSecrets: () => ({}) }));
vi.mock('./adapters/http', () => ({ createIosHttp: () => ({}) }));

beforeEach(() => {
  registered.length = 0;
  dbOpens.length = 0;
  prepared.length = 0;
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

describe('the iOS ports and the encrypted database (decision D9)', () => {
  it('the database is prepared before it is opened, at the storage root path, and opened encrypted', async () => {
    const { openIosPorts } = await import('./ios-ports');
    await openIosPorts();
    expect(prepared).toEqual([{ path: 'db/ostrelSQLite.db', name: 'ostrel' }]);
    expect(dbOpens).toEqual([{ name: 'ostrel', encrypted: true }]);
  });

  it('the ports carry the database crypto port, backed by the DbCrypto plugin', async () => {
    const { openIosPorts } = await import('./ios-ports');
    const ports = await openIosPorts();
    expect(ports.dbCrypto).toBeDefined();
    expect(registered).toContain('DbCrypto');
    expect(Object.keys(ports.dbCrypto!).sort()).toEqual(['createKey', 'deleteKey', 'exportEncrypted', 'inspect', 'keyState']);
  });
});

