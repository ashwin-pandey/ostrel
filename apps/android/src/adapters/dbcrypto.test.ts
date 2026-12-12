import { describe, expect, it } from 'vitest';
import { PathEscapeError } from '@ostrel/core';
import { createIosDbCrypto, DB_PATH, type DbCryptoPluginLike } from './dbcrypto';

function plugin(over: Partial<DbCryptoPluginLike> = {}) {
  const calls: { method: string; arg: unknown }[] = [];
  const rec = <T>(method: string, result: T) => async (arg?: unknown) => (calls.push({ method, arg }), result);
  const p: DbCryptoPluginLike = {
    keyState: rec('keyState', { state: 'present' }),
    createKey: rec('createKey', undefined),
    deleteKey: rec('deleteKey', undefined),
    inspect: rec('inspect', { kind: 'encrypted', integrity: 'ok', tables: { manga: 3, chapter: 10 }, userVersion: 27 }),
    exportEncrypted: rec('exportEncrypted', undefined),
    ...over,
  } as DbCryptoPluginLike;
  return { p, calls };
}

describe('createIosDbCrypto', () => {
  it('the database lives in the storage root, where the file port can reach it', () => {
    expect(DB_PATH).toBe('db/ostrelSQLite.db');
  });

  it('keyState says present or absent and nothing else', async () => {
    expect(await createIosDbCrypto(plugin().p).keyState()).toBe('present');
    expect(await createIosDbCrypto(plugin({ keyState: async () => ({ state: 'absent' }) }).p).keyState()).toBe('absent');
    await expect(createIosDbCrypto(plugin({ keyState: async () => ({ state: 'maybe' }) }).p).keyState()).rejects.toThrow(/key state/i);
  });

  it('createKey and deleteKey take no argument, so no key can pass through JavaScript', async () => {
    const { p, calls } = plugin();
    const crypto = createIosDbCrypto(p);
    await crypto.createKey();
    await crypto.deleteKey();
    expect(calls.map((c) => [c.method, c.arg])).toEqual([['createKey', undefined], ['deleteKey', undefined]]);
  });

  it('inspect passes a clean app-relative path and returns the facts of an encrypted or plain file', async () => {
    const { p, calls } = plugin();
    const out = await createIosDbCrypto(p).inspect('db//./ostrelSQLite.db');
    expect(calls[0]).toEqual({ method: 'inspect', arg: { path: 'db/ostrelSQLite.db' } });
    expect(out).toEqual({ kind: 'encrypted', integrity: 'ok', tables: { manga: 3, chapter: 10 }, userVersion: 27 });
    const plain = createIosDbCrypto(plugin({ inspect: async () => ({ kind: 'plain', integrity: 'ok', tables: {}, userVersion: 0 }) }).p);
    expect(await plain.inspect(DB_PATH)).toEqual({ kind: 'plain', integrity: 'ok', tables: {}, userVersion: 0 });
  });

  it('inspect reports a missing and an unreadable file', async () => {
    expect(await createIosDbCrypto(plugin({ inspect: async () => ({ kind: 'missing' }) }).p).inspect(DB_PATH)).toEqual({ kind: 'missing' });
    expect(await createIosDbCrypto(plugin({ inspect: async () => ({ kind: 'unreadable' }) }).p).inspect(DB_PATH)).toEqual({ kind: 'unreadable' });
  });

  it.each([
    ['not an object', 'x'],
    ['an unknown kind', { kind: 'weird' }],
    ['a plain file without facts', { kind: 'plain' }],
    ['a non-text integrity', { kind: 'plain', integrity: 5, tables: {}, userVersion: 0 }],
    ['a negative row count', { kind: 'plain', integrity: 'ok', tables: { a: -1 }, userVersion: 0 }],
    ['a fractional row count', { kind: 'plain', integrity: 'ok', tables: { a: 1.5 }, userVersion: 0 }],
    ['a table name that is not plain', { kind: 'plain', integrity: 'ok', tables: { 'a; drop': 1 }, userVersion: 0 }],
    ['a version that is not whole', { kind: 'plain', integrity: 'ok', tables: {}, userVersion: Number.NaN }],
    ['too many tables', { kind: 'plain', integrity: 'ok', tables: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`t${i}`, 1])), userVersion: 0 }],
  ])('inspect refuses an answer with %s, so the conversion never goes on a guess', async (_name, answer) => {
    await expect(createIosDbCrypto(plugin({ inspect: async () => answer }).p).inspect(DB_PATH)).rejects.toMatchObject({ code: 'internal' });
  });

  it('a long integrity text is cut, never passed on in full', async () => {
    const out = await createIosDbCrypto(plugin({ inspect: async () => ({ kind: 'plain', integrity: 'x'.repeat(5000), tables: {}, userVersion: 1 }) }).p).inspect(DB_PATH);
    expect(out.kind === 'plain' && out.integrity.length).toBeLessThanOrEqual(200);
  });

  it('exportEncrypted passes two clean paths and nothing else', async () => {
    const { p, calls } = plugin();
    await createIosDbCrypto(p).exportEncrypted('db/ostrelSQLite.db', 'db/ostrelSQLite.db.enc-work');
    expect(calls[0]).toEqual({ method: 'exportEncrypted', arg: { from: 'db/ostrelSQLite.db', to: 'db/ostrelSQLite.db.enc-work' } });
  });

  it('refuses a path that escapes the storage root before the plugin is called', async () => {
    const { p, calls } = plugin();
    const crypto = createIosDbCrypto(p);
    await expect(crypto.inspect('../x.db')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(crypto.exportEncrypted('/etc/x', 'db/y')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(crypto.exportEncrypted('db/x', '../y')).rejects.toBeInstanceOf(PathEscapeError);
    expect(calls).toEqual([]);
  });

  it('a plugin error keeps its message and code for the log', async () => {
    const { p } = plugin({ exportEncrypted: async () => { throw Object.assign(new Error('disk full'), { code: 'export_failed' }); } });
    await expect(createIosDbCrypto(p).exportEncrypted('db/a', 'db/b')).rejects.toMatchObject({ code: 'export_failed' });
  });

  it('carries no key, passphrase or secret in any value that crosses the boundary', async () => {
    const { p, calls } = plugin();
    const crypto = createIosDbCrypto(p);
    await crypto.keyState();
    await crypto.createKey();
    await crypto.inspect(DB_PATH);
    await crypto.exportEncrypted(DB_PATH, `${DB_PATH}.enc-work`);
    expect(JSON.stringify(calls.map((c) => c.arg))).not.toMatch(/key|passphrase|secret|password/i);
  });
});
