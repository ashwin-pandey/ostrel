import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import type { DbPort, DbTx } from '../ports';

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

const bind = (params?: readonly unknown[]) => (params ?? []) as SqlValue[];

function rawOps(db: Database): Pick<DbPort, 'exec' | 'query'> {
  return {
    exec: async (sql, params) => {
      if (params && params.length > 0) db.run(sql, bind(params));
      else db.exec(sql);
    },
    query: async <T>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.prepare(sql);
      try {
        stmt.bind(bind(params));
        const rows: T[] = [];
        while (stmt.step()) rows.push(stmt.getAsObject() as T);
        return rows;
      } finally {
        stmt.free();
      }
    },
  };
}

/**
 * In-memory SQLite (sql.js) behind DbPort. Transactions hold a mutex, so unrelated calls wait instead of joining
 * the open transaction; nested transactions are savepoints. The database is created lazily on first use.
 */
export function createFakeDb(): DbPort {
  const ready = initSqlJs().then((SQL) => {
    const db = new SQL.Database();
    db.run('PRAGMA foreign_keys = ON');
    return db;
  });
  const mutex = new Mutex();
  let savepoints = 0;

  const makeTx = (db: Database): DbTx => ({
    ...rawOps(db),
    transaction: async <T>(fn: (tx: DbTx) => Promise<T>) => {
      const name = `sp_${++savepoints}`;
      db.run(`SAVEPOINT ${name}`);
      try {
        const result = await fn(makeTx(db));
        db.run(`RELEASE ${name}`);
        return result;
      } catch (e) {
        db.run(`ROLLBACK TO ${name}`);
        db.run(`RELEASE ${name}`);
        throw e;
      }
    },
  });

  return {
    exec: (sql, params) => mutex.run(async () => rawOps(await ready).exec(sql, params)),
    query: <T>(sql: string, params?: readonly unknown[]) => mutex.run(async () => rawOps(await ready).query<T>(sql, params)),
    transaction: <T>(fn: (tx: DbTx) => Promise<T>) =>
      mutex.run(async () => {
        const db = await ready;
        db.run('BEGIN');
        try {
          const result = await fn(makeTx(db));
          db.run('COMMIT');
          return result;
        } catch (e) {
          db.run('ROLLBACK');
          throw e;
        }
      }),
  };
}
