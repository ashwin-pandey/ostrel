import { beforeEach, describe, expect, it } from 'vitest';
import { createIosDb, openConnection, type SqliteLike } from './db';

type Call = { method: 'execute' | 'run' | 'query'; sql: string; params?: unknown[]; transaction?: boolean };

function mockConnection(rows: Record<string, unknown>[] = []) {
  const calls: Call[] = [];
  const gates = new Map<string, Promise<void>>();
  const conn: SqliteLike = {
    execute: async (sql, transaction) => {
      calls.push({ method: 'execute', sql, transaction });
      await gates.get(sql);
    },
    run: async (sql, params, transaction) => {
      calls.push({ method: 'run', sql, params, transaction });
      await gates.get(sql);
    },
    query: async (sql, params) => {
      calls.push({ method: 'query', sql, params });
      return { values: rows };
    },
  };
  return { conn, calls, gate: (sql: string, p: Promise<void>) => gates.set(sql, p), sqls: () => calls.map((c) => c.sql) };
}

let n = 0;
const open = (conn: SqliteLike) => ({ name: `db-${++n}`, open: async () => conn });

describe('createIosDb', () => {
  beforeEach(() => undefined);

  it('every plugin call passes transaction:false', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    await db.exec('CREATE TABLE t(a)');
    await db.exec('INSERT INTO t VALUES (?)', [1]);
    await db.transaction(async (tx) => {
      await tx.exec('INSERT INTO t VALUES (2)');
      await tx.transaction(async (inner) => inner.exec('INSERT INTO t VALUES (3)'));
    });
    const flagged = m.calls.filter((c) => c.method !== 'query');
    expect(flagged.length).toBeGreaterThan(5);
    expect(flagged.every((c) => c.transaction === false)).toBe(true);
  });

  it('params are passed separately from the SQL string', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    await db.exec('INSERT INTO t(b) VALUES (?)', ["o'brien"]);
    expect(m.calls[0]).toMatchObject({ method: 'run', sql: 'INSERT INTO t(b) VALUES (?)', params: ["o'brien"] });
  });

  it('query returns the rows, drops the ios column marker row, and passes params', async () => {
    const m = mockConnection([{ ios_columns: ['a'] }, { a: 1 }, { a: 2 }]);
    const db = await createIosDb(open(m.conn));
    expect(await db.query('SELECT a FROM t WHERE a > ?', [0])).toEqual([{ a: 1 }, { a: 2 }]);
    expect(m.calls[0]).toMatchObject({ method: 'query', params: [0] });
  });

  it('a transaction is BEGIN ... COMMIT and rolls back when fn throws', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    await db.transaction(async (tx) => tx.exec('INSERT INTO t VALUES (1)'));
    expect(m.sqls()).toEqual(['BEGIN', 'INSERT INTO t VALUES (1)', 'COMMIT']);
    m.calls.length = 0;
    await expect(
      db.transaction(async (tx) => {
        await tx.exec('INSERT INTO t VALUES (2)');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(m.sqls()).toEqual(['BEGIN', 'INSERT INTO t VALUES (2)', 'ROLLBACK']);
  });

  it('a nested transaction uses a SAVEPOINT and rolls back to it when it fails', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    await db.transaction(async (tx) => {
      await tx.transaction(async (inner) => inner.exec('A'));
      await expect(tx.transaction(async () => Promise.reject(new Error('inner')))).rejects.toThrow('inner');
    });
    expect(m.sqls()).toEqual(['BEGIN', 'SAVEPOINT sp_1', 'A', 'RELEASE sp_1', 'SAVEPOINT sp_2', 'ROLLBACK TO sp_2', 'RELEASE sp_2', 'COMMIT']);
  });

  it('transactions serialize through a mutex instead of interleaving', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    const a = db.transaction(async (tx) => {
      await tx.exec('A1');
      await new Promise((r) => setTimeout(r, 10));
      await tx.exec('A2');
    });
    const b = db.transaction(async (tx) => tx.exec('B1'));
    await Promise.all([a, b]);
    expect(m.sqls()).toEqual(['BEGIN', 'A1', 'A2', 'COMMIT', 'BEGIN', 'B1', 'COMMIT']);
  });

  it('an exec issued while a transaction is open waits instead of joining it', async () => {
    const m = mockConnection();
    const db = await createIosDb(open(m.conn));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const open1 = db.transaction(async (tx) => {
      await tx.exec('INSIDE');
      await gate;
    });
    const outside = db.exec('OUTSIDE');
    await new Promise((r) => setTimeout(r, 20));
    expect(m.sqls()).toEqual(['BEGIN', 'INSIDE']);
    release();
    await Promise.all([open1, outside]);
    expect(m.sqls()).toEqual(['BEGIN', 'INSIDE', 'COMMIT', 'OUTSIDE']);
  });

  it('a failed statement does not leave the port stuck', async () => {
    const m = mockConnection();
    m.conn.execute = async (sql) => {
      m.calls.push({ method: 'execute', sql, transaction: false });
      if (sql === 'BAD') throw new Error('sql error');
    };
    const db = await createIosDb(open(m.conn));
    await expect(db.exec('BAD')).rejects.toThrow('sql error');
    await db.exec('GOOD');
    expect(m.sqls()).toEqual(['BAD', 'GOOD']);
  });

  it('is idempotent per name', async () => {
    const m = mockConnection();
    let opened = 0;
    const o = { name: `same-${++n}`, open: async () => { opened++; return m.conn; } };
    const [a, b] = await Promise.all([createIosDb(o), createIosDb(o)]);
    expect(a).toBe(b);
    expect(opened).toBe(1);
    await createIosDb({ ...o, name: `other-${++n}` });
    expect(opened).toBe(2);
  });

  it('sends data-changing statements without parameters through run, not execute (the plugin ignores a bare DELETE in execute on iOS)', async () => {
    const m = mockConnection();
    const db = await createIosDb({ name: 'dml-bare', open: async () => m.conn });
    m.calls.length = 0;
    await db.exec('DELETE FROM history');
    await db.exec('UPDATE t SET a = 1');
    await db.exec('  insert into t(a) values (1)');
    expect(m.calls.map((c) => c.method)).toEqual(['run', 'run', 'run']);
    expect(m.calls.every((c) => c.transaction === false)).toBe(true);
  });

  it('keeps schema and transaction statements on execute', async () => {
    const m = mockConnection();
    const db = await createIosDb({ name: 'ddl-bare', open: async () => m.conn });
    m.calls.length = 0;
    await db.exec('CREATE TABLE x (a INTEGER)');
    await db.exec('PRAGMA foreign_keys = ON');
    expect(m.calls.map((c) => c.method)).toEqual(['execute', 'execute']);
  });
});

describe('opening the connection (decision D9)', () => {
  const fake = (exists: boolean) => {
    const calls: unknown[][] = [];
    const conn = { open: async () => undefined, execute: async () => undefined, run: async () => undefined, query: async () => ({ values: [] }) };
    return {
      calls,
      sqlite: {
        isConnection: async () => ({ result: exists }),
        retrieveConnection: async (...a: unknown[]) => (calls.push(['retrieve', ...a]), conn),
        createConnection: async (...a: unknown[]) => (calls.push(['create', ...a]), conn),
      },
    };
  };

  it('an encrypted file is opened in secret mode, so the plugin reads the key from the Keychain itself', async () => {
    const f = fake(false);
    await openConnection('ostrel', true, f.sqlite as never);
    expect(f.calls).toEqual([['create', 'ostrel', true, 'secret', 1, false]]);
  });

  it('a plain file is opened without encryption', async () => {
    const f = fake(false);
    await openConnection('ostrel', false, f.sqlite as never);
    expect(f.calls).toEqual([['create', 'ostrel', false, 'no-encryption', 1, false]]);
  });

  it('a connection that survived a web view reload is reused', async () => {
    const f = fake(true);
    await openConnection('ostrel', true, f.sqlite as never);
    expect(f.calls[0]![0]).toBe('retrieve');
  });

  it('the encrypted flag reaches the opener', async () => {
    const seen: [string, boolean][] = [];
    const m = mockConnection();
    await createIosDb({ name: `enc-${++n}`, encrypted: true, open: async (name, encrypted) => (seen.push([name, encrypted]), m.conn) });
    await createIosDb({ name: `plain-${++n}`, open: async (name, encrypted) => (seen.push([name, encrypted]), m.conn) });
    expect(seen.map((s) => s[1])).toEqual([true, false]);
  });
});
