import type { DbPort, DbTx } from '@ostrel/core';
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';

/** The part of an open @capacitor-community/sqlite connection this adapter uses. */
export interface SqliteLike {
  execute(statements: string, transaction: boolean): Promise<unknown>;
  run(statement: string, values: unknown[], transaction: boolean): Promise<unknown>;
  query(statement: string, values?: unknown[]): Promise<{ values?: Record<string, unknown>[] }>;
}

export type IosDbOptions = {
  name: string;
  /** The file is encrypted: the plugin opens it with the key it reads from the Keychain itself. */
  encrypted?: boolean;
  /** Opens the connection. Defaults to the real plugin; tests pass a mock. */
  open?: (name: string, encrypted: boolean) => Promise<SqliteLike>;
};

/** Serialises async work: every call waits for the previous one to finish. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

/**
 * Opens the named database, reusing a connection that survived a web view reload. An encrypted file is opened in `secret` mode:
 * the plugin reads the passphrase from its own Keychain item (written by the native `DbCrypto` plugin), so the key never passes
 * through JavaScript.
 */
export async function openConnection(name: string, encrypted: boolean, sqlite: SQLiteConnection = new SQLiteConnection(CapacitorSQLite)): Promise<SqliteLike> {
  const exists = (await sqlite.isConnection(name, false)).result === true;
  const conn = exists ? await sqlite.retrieveConnection(name, false) : await sqlite.createConnection(name, encrypted, encrypted ? 'secret' : 'no-encryption', 1, false);
  await conn.open();
  return conn as unknown as SqliteLike;
}

const cache = new Map<string, Promise<DbPort>>();

/**
 * DbPort over SQLite on the device. Spike findings (docs/SPIKE_RESULTS.md, E3) shape every line:
 * the plugin wraps each call in its own transaction unless told not to, so EVERY call passes `transaction:false`;
 * transactions are explicit BEGIN/COMMIT/ROLLBACK with SAVEPOINT for nesting; and an unrelated write issued while a
 * transaction is open would join it, so a mutex serialises everything.
 */
const DML = /^\s*(delete|update|insert|replace)\b/i;

export function createIosDb(opts: IosDbOptions): Promise<DbPort> {
  const existing = cache.get(opts.name);
  if (existing) return existing;
  const created = (async (): Promise<DbPort> => {
    const conn = await (opts.open ?? openConnection)(opts.name, opts.encrypted ?? false);
    const mutex = new Mutex();
    let savepoints = 0;

    const raw = {
      exec: async (sql: string, params?: readonly unknown[]): Promise<void> => {
        if (params && params.length > 0) await conn.run(sql, [...params], false);
        // Found on a real iPhone: the plugin's execute() silently ignores a bare `DELETE FROM x` (clear history did
        // nothing). Single data-changing statements go through run(); schema, pragma and transaction statements stay on execute().
        else if (DML.test(sql)) await conn.run(sql, [], false);
        else await conn.execute(sql, false);
      },
      query: async <T>(sql: string, params?: readonly unknown[]): Promise<T[]> => {
        const res = await conn.query(sql, params ? [...params] : []);
        // On iOS the plugin can prefix the rows with a column-name marker row.
        return (res.values ?? []).filter((row) => !('ios_columns' in row)) as T[];
      },
    };

    const makeTx = (): DbTx => ({
      ...raw,
      transaction: async <T>(fn: (tx: DbTx) => Promise<T>): Promise<T> => {
        const name = `sp_${++savepoints}`;
        await conn.execute(`SAVEPOINT ${name}`, false);
        try {
          const result = await fn(makeTx());
          await conn.execute(`RELEASE ${name}`, false);
          return result;
        } catch (e) {
          await conn.execute(`ROLLBACK TO ${name}`, false);
          await conn.execute(`RELEASE ${name}`, false);
          throw e;
        }
      },
    });

    return {
      exec: (sql, params) => mutex.run(() => raw.exec(sql, params)),
      query: <T>(sql: string, params?: readonly unknown[]) => mutex.run(() => raw.query<T>(sql, params)),
      transaction: <T>(fn: (tx: DbTx) => Promise<T>) =>
        mutex.run(async () => {
          await conn.execute('BEGIN', false);
          try {
            const result = await fn(makeTx());
            await conn.execute('COMMIT', false);
            return result;
          } catch (e) {
            await conn.execute('ROLLBACK', false);
            throw e;
          }
        }),
    };
  })();
  cache.set(opts.name, created);
  created.catch(() => cache.delete(opts.name));
  return created;
}
