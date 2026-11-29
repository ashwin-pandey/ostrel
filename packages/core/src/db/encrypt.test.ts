import { describe, expect, it } from 'vitest';
import type { DbCryptoPort, FilePort } from '../ports';
import { createFakeDbCrypto, writeFakeEncryptedDb, writeFakePlainDb, type FakeDbContent } from '../testing/fake-db-crypto';
import { createFakeFiles } from '../testing/fake-files';
import { prepareDatabase, startFresh } from './encrypt';

const MAIN = 'db/ostrel.db';
const ORIGINAL: FakeDbContent = { tables: { repo: 2, source_pkg: 3, manga: 140, migration: 23, app_setting: 9 }, userVersion: 23 };
const bytes = (s: string) => new TextEncoder().encode(s);

async function setup(opts: { plain?: boolean; freeBytes?: number } = {}) {
  const files = createFakeFiles(opts.freeBytes === undefined ? {} : { freeBytes: opts.freeBytes });
  const crypto = createFakeDbCrypto(files);
  if (opts.plain !== false) await writeFakePlainDb(files, MAIN, ORIGINAL);
  return { files, crypto };
}
const names = async (files: FilePort) => (await files.list('db')).sort();

class Killed extends Error {}

/** Wraps a port so its `killAt`-th call (1-based, shared across both ports) throws; the work done before stays. */
function killable(files: FilePort, crypto: DbCryptoPort, state: { n: number; killAt: number; partial?: () => Promise<void> }) {
  const wrap = <T extends object>(port: T, partialFor?: string): T =>
    new Proxy(port, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver) as unknown;
        if (typeof v !== 'function') return v;
        return async (...args: unknown[]) => {
          state.n++;
          if (state.n === state.killAt) {
            if (partialFor && prop === partialFor && state.partial) await state.partial();
            throw new Killed(`killed at call ${state.n} (${String(prop)})`);
          }
          return (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
  return { files: wrap(files), crypto: wrap(crypto, 'exportEncrypted') };
}

describe('prepareDatabase: what is found at start (ITT-98 D9)', () => {
  it('a first launch: no file, no key: a key is made, no file is created by core, result created', async () => {
    const { files, crypto } = await setup({ plain: false });
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('created');
    expect(crypto.keyId()).not.toBeNull();
    expect(await files.stat(MAIN)).toBeNull();
  });

  it('a reinstall: no file but an old key: the old key is replaced by a new one', async () => {
    const { files, crypto } = await setup({ plain: false });
    await crypto.createKey();
    const old = crypto.keyId();
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('created');
    expect(crypto.keyId()).not.toBe(old);
  });

  it('an encrypted database that opens: nothing changes', async () => {
    const { files, crypto } = await setup({ plain: false });
    await crypto.createKey();
    await writeFakeEncryptedDb(files, MAIN, crypto.keyId() as number, ORIGINAL);
    const before = await files.read(MAIN);
    const setupCalls = crypto.calls.length;
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('ready');
    expect(await files.read(MAIN)).toEqual(before);
    expect(crypto.calls.slice(setupCalls)).not.toContain('createKey');
  });

  it('an encrypted database whose key is gone or wrong is unreadable: nothing is created, deleted or replaced', async () => {
    const { files, crypto } = await setup({ plain: false });
    await writeFakeEncryptedDb(files, MAIN, 7, ORIGINAL); // no key at all
    const before = await files.read(MAIN);
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('unreadable');
    await crypto.createKey(); // a different key
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('unreadable');
    expect(await files.read(MAIN)).toEqual(before);
    expect(await names(files)).toEqual(['ostrel.db']);
    expect(crypto.calls.filter((c) => c === 'createKey')).toHaveLength(1); // only the test's own
  });

  it('a damaged file is unreadable too, never replaced', async () => {
    const { files, crypto } = await setup({ plain: false });
    await files.write(MAIN, bytes('not a database'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('unreadable');
    expect(new TextDecoder().decode(await files.read(MAIN))).toBe('not a database');
  });
});

describe('prepareDatabase: converting a plain database (ITT-98 D9)', () => {
  it('ends with one encrypted file holding every table and row, and nothing else left', async () => {
    const { files, crypto } = await setup();
    await files.write(`${MAIN}-wal`, bytes('wal'));
    await files.write(`${MAIN}-shm`, bytes('shm'));
    await files.write(`${MAIN}-journal`, bytes('j'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('converted');
    expect(await crypto.inspect(MAIN)).toMatchObject({ kind: 'encrypted', integrity: 'ok', tables: ORIGINAL.tables, userVersion: 23 });
    expect(await names(files)).toEqual(['ostrel.db']);
    expect(crypto.keyId()).not.toBeNull();
  });

  it('reports each step as it goes', async () => {
    const { files, crypto } = await setup();
    const steps: string[] = [];
    await prepareDatabase({ files, crypto, path: MAIN, onStep: (s) => steps.push(s) });
    expect(steps).toEqual(['key', 'export', 'verify', 'swap', 'cleanup']);
  });

  it('a second run on the converted database changes nothing', async () => {
    const { files, crypto } = await setup();
    await prepareDatabase({ files, crypto, path: MAIN });
    const after = await files.read(MAIN);
    const callsBefore = crypto.calls.length;
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('ready');
    expect(await files.read(MAIN)).toEqual(after);
    expect(crypto.calls.slice(callsBefore).filter((c) => c !== 'inspect' && c !== 'keyState')).toEqual([]);
  });

  for (const [name, tamper] of [
    ['a table missing from the copy', (c: FakeDbContent) => ({ ...c, tables: Object.fromEntries(Object.entries(c.tables).filter(([k]) => k !== 'manga')) })],
    ['a row count that differs', (c: FakeDbContent) => ({ ...c, tables: { ...c.tables, manga: 139 } })],
    ['an extra table', (c: FakeDbContent) => ({ ...c, tables: { ...c.tables, ghost: 0 } })],
    ['a different user_version', (c: FakeDbContent) => ({ ...c, userVersion: 22 })],
    ['a failed integrity check', (c: FakeDbContent) => ({ ...c, integrity: 'row 5 missing from index' })],
  ] as const) {
    it(`a copy with ${name} is refused: the plain database stays, the copy goes, the app can run and tries again later`, async () => {
      const { files, crypto } = await setup();
      crypto.tamperExport = tamper;
      expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('cannot-convert');
      expect(await crypto.inspect(MAIN)).toMatchObject({ kind: 'plain', tables: ORIGINAL.tables });
      expect((await names(files)).filter((n) => n.includes('enc-work'))).toEqual([]);
      delete crypto.tamperExport; // the next launch works
      expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('converted');
    });
  }

  it('too little free space: nothing is changed, not even a key is made', async () => {
    const { files, crypto } = await setup({ freeBytes: 10 });
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('cannot-convert');
    expect(crypto.keyId()).toBeNull();
    expect(await names(files)).toEqual(['ostrel.db']);
    expect(await crypto.inspect(MAIN)).toMatchObject({ kind: 'plain' });
  });

  it('a torn or unreadable marker is treated as "started": nothing is trusted, the work is redone', async () => {
    const { files, crypto } = await setup();
    await files.write(`${MAIN}.enc-state`, bytes('{"step":'));
    await files.write(`${MAIN}.enc-work`, bytes('half a copy'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('converted');
    expect(await names(files)).toEqual(['ostrel.db']);
  });
});

describe('prepareDatabase: killed at every step (ITT-98 D9)', () => {
  /** Runs the conversion once to count its calls. */
  async function countCalls(): Promise<number> {
    const { files, crypto } = await setup();
    const state = { n: 0, killAt: Number.POSITIVE_INFINITY };
    const k = killable(files, crypto, state);
    await prepareDatabase({ files: k.files, crypto: k.crypto, path: MAIN });
    return state.n;
  }

  it('after a kill at any call: a database with every original row still opens, and a second start finishes the job', async () => {
    const total = await countCalls();
    expect(total).toBeGreaterThan(15);
    for (let kill = 1; kill <= total; kill++) {
      const { files, crypto } = await setup();
      const state = { n: 0, killAt: kill };
      const k = killable(files, crypto, state);
      await expect(prepareDatabase({ files: k.files, crypto: k.crypto, path: MAIN }), `kill ${kill}`).rejects.toBeInstanceOf(Killed);
      // 1. the database is never lost or partial: plain with every row, or encrypted with every row
      const mid = await crypto.inspect(MAIN);
      expect(['plain', 'encrypted'], `kill ${kill}: a database exists`).toContain(mid.kind);
      expect(mid.kind === 'plain' || mid.kind === 'encrypted' ? mid.tables : null, `kill ${kill}: rows`).toEqual(ORIGINAL.tables);
      // 2. the plain original is never gone before an encrypted copy was verified: if main is encrypted, the swap happened
      //    after a verified copy (the fake only ever writes an encrypted file through exportEncrypted)
      // 3. the next start finishes
      const second = await prepareDatabase({ files, crypto, path: MAIN });
      expect(['converted', 'ready'], `kill ${kill}: second start`).toContain(second);
      expect(await crypto.inspect(MAIN), `kill ${kill}: final`).toMatchObject({ kind: 'encrypted', integrity: 'ok', tables: ORIGINAL.tables, userVersion: 23 });
      expect(await names(files), `kill ${kill}: nothing left over`).toEqual(['ostrel.db']);
      // 4. and a third start is a no-op
      expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('ready');
    }
  });

  it('a kill in the middle of the export leaves a half-written copy: it is never trusted', async () => {
    const { files, crypto } = await setup();
    await crypto.createKey();
    await files.write(`${MAIN}.enc-state`, bytes('{"step":"key"}'));
    await files.write(`${MAIN}.enc-work`, bytes('ostrel-fake-db\nENC:1\n{"tables":{"repo":2'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('converted');
    expect(await crypto.inspect(MAIN)).toMatchObject({ kind: 'encrypted', tables: ORIGINAL.tables });
  });

  it('killed after the swap but before the cleanup: only the cleanup is left to do, the old sidecars go', async () => {
    const { files, crypto } = await setup({ plain: false });
    await crypto.createKey();
    await writeFakeEncryptedDb(files, MAIN, crypto.keyId() as number, ORIGINAL);
    await files.write(`${MAIN}.enc-state`, bytes('{"step":"swapped"}'));
    await files.write(`${MAIN}-wal`, bytes('old plain wal'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('ready');
    expect(await names(files)).toEqual(['ostrel.db']);
  });

  it('a verified copy with the original already gone (killed inside a swap that was not atomic) is put in place', async () => {
    const { files, crypto } = await setup({ plain: false });
    await crypto.createKey();
    await writeFakeEncryptedDb(files, `${MAIN}.enc-work`, crypto.keyId() as number, ORIGINAL);
    await files.write(`${MAIN}.enc-state`, bytes('{"step":"verified"}'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('converted');
    expect(await crypto.inspect(MAIN)).toMatchObject({ kind: 'encrypted', tables: ORIGINAL.tables });
    expect(await names(files)).toEqual(['ostrel.db']);
  });
});

describe('startFresh: only when the person chooses it (ITT-98 D9)', () => {
  it('removes the unreadable file, its sidecars and the scrub list, makes a new key, and the next start creates a new database', async () => {
    const { files, crypto } = await setup({ plain: false });
    await writeFakeEncryptedDb(files, MAIN, 99, ORIGINAL);
    await files.write(`${MAIN}-wal`, bytes('w'));
    await files.write('diagnostics/errors.log', bytes('log'));
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('unreadable');
    await startFresh({ files, crypto, path: MAIN, scrub: ['diagnostics/errors.log'] });
    expect(await files.stat(MAIN)).toBeNull();
    expect(await files.stat(`${MAIN}-wal`)).toBeNull();
    expect(await files.stat('diagnostics/errors.log')).toBeNull();
    expect(crypto.keyId()).not.toBeNull();
    expect(await prepareDatabase({ files, crypto, path: MAIN })).toBe('created');
  });
});
