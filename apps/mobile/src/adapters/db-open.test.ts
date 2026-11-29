import { describe, expect, it, vi } from 'vitest';
import type { DbCryptoPort, DbPort, FilePort, PrepareResult } from '@ostrel/core';
import { DatabaseUnreadableError, getDbPrepareStatus, openDatabase, subscribeDbPrepare } from './db-open';

const fakeDb = {} as DbPort;
const setup = (result: PrepareResult | Error, steps: string[] = []) => {
  const opened: { name: string; encrypted: boolean }[] = [];
  const prepare = vi.fn(async (deps: { onStep?: (s: never) => void }) => {
    steps.forEach((s) => deps.onStep?.(s as never));
    if (result instanceof Error) throw result;
    return result;
  });
  const open = async (o: { name: string; encrypted: boolean }) => (opened.push(o), fakeDb);
  const deps = { files: {} as FilePort, crypto: {} as DbCryptoPort, name: 'ostrel', path: 'db/ostrelSQLite.db', open, prepare: prepare as never };
  return { deps, opened, prepare };
};

describe('openDatabase (decision D9)', () => {
  it.each<PrepareResult>(['ready', 'created', 'converted'])('%s: the database is opened encrypted', async (result) => {
    const { deps, opened } = setup(result);
    expect(await openDatabase(deps)).toBe(fakeDb);
    expect(opened).toEqual([{ name: 'ostrel', encrypted: true }]);
  });

  it('cannot-convert: the app runs on the plain file this time and tries again at the next start', async () => {
    const { deps, opened } = setup('cannot-convert');
    await openDatabase(deps);
    expect(opened).toEqual([{ name: 'ostrel', encrypted: false }]);
  });

  it('unreadable: nothing is opened, and the error says why, so no empty library is ever made over the old file', async () => {
    const { deps, opened } = setup('unreadable');
    await expect(openDatabase(deps)).rejects.toBeInstanceOf(DatabaseUnreadableError);
    expect(opened).toEqual([]);
  });

  it('a failing native step with a plain file: the app opens the plain file this time instead of going down', async () => {
    const { deps, opened } = setup(new Error('the export failed'));
    const inspect = vi.fn(async () => ({ kind: 'plain', integrity: 'ok', tables: {}, userVersion: 0 }));
    await openDatabase({ ...deps, crypto: { inspect } as unknown as DbCryptoPort });
    expect(opened).toEqual([{ name: 'ostrel', encrypted: false }]);
  });

  it('a failing step after the swap, with an encrypted file: it is opened encrypted', async () => {
    const { deps, opened } = setup(new Error('cleanup failed'));
    const inspect = vi.fn(async () => ({ kind: 'encrypted', integrity: 'ok', tables: {}, userVersion: 0 }));
    await openDatabase({ ...deps, crypto: { inspect } as unknown as DbCryptoPort });
    expect(opened).toEqual([{ name: 'ostrel', encrypted: true }]);
  });

  it('a failing step with an unreadable file or no way to inspect: the start stops with the original error and nothing is opened', async () => {
    const { deps, opened } = setup(new Error('boom'));
    const inspect = vi.fn(async () => 'unreadable');
    await expect(openDatabase({ ...deps, crypto: { inspect } as unknown as DbCryptoPort })).rejects.toThrow('boom');
    const failing = vi.fn(async () => { throw new Error('cannot inspect'); });
    await expect(openDatabase({ ...deps, crypto: { inspect: failing } as unknown as DbCryptoPort })).rejects.toThrow('boom');
    expect(opened).toEqual([]);
  });

  it('a failure in the preparation stops the start and opens nothing', async () => {
    const { deps, opened } = setup(new Error('keychain failed'));
    await expect(openDatabase(deps)).rejects.toThrow('keychain failed');
    expect(opened).toEqual([]);
  });

  it('hands core the files, the crypto port and the path, and nothing else', async () => {
    const { deps, prepare } = setup('ready');
    await openDatabase(deps);
    expect(Object.keys(prepare.mock.calls[0]![0]).sort()).toEqual(['crypto', 'files', 'onStep', 'path']);
  });

  it('says "securing" while a conversion runs and is quiet when nothing needs doing', async () => {
    const seen: boolean[] = [];
    const off = subscribeDbPrepare(() => seen.push(getDbPrepareStatus().securing));
    await openDatabase(setup('ready').deps);
    expect(seen).toEqual([]);
    const { deps } = setup('converted', ['key', 'export', 'verify', 'swap', 'cleanup']);
    await openDatabase(deps);
    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
    expect(getDbPrepareStatus().securing).toBe(false);
    off();
  });

  it('the securing line ends even when the conversion fails', async () => {
    const { deps } = setup(new Error('x'), ['key', 'export']);
    await openDatabase(deps).catch(() => undefined);
    expect(getDbPrepareStatus().securing).toBe(false);
  });

  it('the unreadable error has a plain message and a stable name', () => {
    const e = new DatabaseUnreadableError();
    expect(e.name).toBe('DatabaseUnreadableError');
    expect(e.message).toMatch(/cannot be opened on this device/i);
  });
});
