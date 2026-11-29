import type { DbPort } from '../../ports';
import type { TestApi } from './test-api';

export type DbContractOptions = {
  /**
   * True for ports that reject use of the outer port inside a transaction callback (a development-time guard).
   * Real adapters cannot tell that apart from a concurrent unrelated call, so only the fake turns this on.
   */
  guardsOuterUse?: boolean;
};

/** Behaviour every DbPort must have. `make` returns a fresh, empty database. */
export function runDbPortContract(make: () => Promise<DbPort>, t: TestApi, options: DbContractOptions = {}): void {
  const { describe, it, expect } = t;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const withTable = async () => {
    const db = await make();
    await db.exec('CREATE TABLE t (a INTEGER, b TEXT)');
    return db;
  };

  describe('DbPort contract', () => {
    it('exec then query roundtrips rows', async () => {
      const db = await withTable();
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [1, 'x']);
      expect(await db.query('SELECT a, b FROM t')).toEqual([{ a: 1, b: 'x' }]);
    });

    it('a DELETE without parameters removes the rows and they stay removed (clear history does exactly this)', async () => {
      const db = await withTable();
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [1, 'x']);
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [2, 'y']);
      await db.exec('DELETE FROM t');
      expect(await db.query('SELECT a FROM t')).toEqual([]);
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [3, 'z']);
      expect(await db.query('SELECT a FROM t')).toEqual([{ a: 3 }]);
    });

    it('a DELETE with a bound parameter removes only that row', async () => {
      const db = await withTable();
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [1, 'x']);
      await db.exec('INSERT INTO t(a, b) VALUES (?, ?)', [2, 'y']);
      await db.exec('DELETE FROM t WHERE a = ?', [1]);
      expect(await db.query('SELECT a FROM t')).toEqual([{ a: 2 }]);
    });

    it('transaction commits on success', async () => {
      const db = await withTable();
      await db.transaction(async (tx) => {
        await tx.exec('INSERT INTO t(a) VALUES (1)');
        await tx.exec('INSERT INTO t(a) VALUES (2)');
      });
      expect(await db.query('SELECT a FROM t ORDER BY a')).toEqual([{ a: 1 }, { a: 2 }]);
    });

    it('transaction rolls back when fn throws and rethrows', async () => {
      const db = await withTable();
      await expect(
        db.transaction(async (tx) => {
          await tx.exec('INSERT INTO t(a) VALUES (1)');
          throw new Error('boom');
        }),
      ).rejects.toThrow();
      expect(await db.query('SELECT a FROM t')).toEqual([]);
    });

    it('bound parameter containing a quote is stored literally', async () => {
      const db = await withTable();
      await db.exec('INSERT INTO t(b) VALUES (?)', ["o'brien; DROP TABLE t; --"]);
      expect(await db.query('SELECT b FROM t')).toEqual([{ b: "o'brien; DROP TABLE t; --" }]);
    });

    it('exec outside a transaction waits for an open transaction instead of interleaving', async () => {
      const db = await withTable();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const open = db.transaction(async (tx) => {
        await tx.exec("INSERT INTO t(b) VALUES ('inside')");
        await gate;
        throw new Error('abort');
      });
      const outside = db.exec("INSERT INTO t(b) VALUES ('outside')");
      await sleep(25);
      release();
      await expect(open).rejects.toThrow();
      await outside;
      expect(await db.query('SELECT b FROM t')).toEqual([{ b: 'outside' }]);
    });

    it('nested transaction rolls back to its savepoint only', async () => {
      const db = await withTable();
      await db.transaction(async (tx) => {
        await tx.exec("INSERT INTO t(b) VALUES ('outer')");
        await expect(
          tx.transaction(async (inner) => {
            await inner.exec("INSERT INTO t(b) VALUES ('inner')");
            throw new Error('inner failed');
          }),
        ).rejects.toThrow();
      });
      expect(await db.query('SELECT b FROM t')).toEqual([{ b: 'outer' }]);
    });

    it('throwing in the outer fn rolls back inner commits', async () => {
      const db = await withTable();
      await expect(
        db.transaction(async (tx) => {
          await tx.transaction(async (inner) => {
            await inner.exec("INSERT INTO t(b) VALUES ('inner')");
          });
          throw new Error('outer failed');
        }),
      ).rejects.toThrow();
      expect(await db.query('SELECT b FROM t')).toEqual([]);
    });

    it('query on a missing table rejects', async () => {
      const db = await make();
      await expect(db.query('SELECT * FROM no_such_table')).rejects.toThrow();
    });

    it('a failed statement does not leave the database unusable', async () => {
      const db = await withTable();
      await expect(db.exec('INSERT INTO no_such_table VALUES (1)')).rejects.toThrow();
      await db.exec('INSERT INTO t(a) VALUES (7)');
      expect(await db.query('SELECT a FROM t')).toEqual([{ a: 7 }]);
    });

    if (options.guardsOuterUse) {
      it('using the outer db inside fn is rejected (development guard)', async () => {
        const db = await withTable();
        await db.transaction(async () => {
          await expect(db.exec("INSERT INTO t(b) VALUES ('x')")).rejects.toThrow();
          await expect(db.query('SELECT 1')).rejects.toThrow();
        });
      });
    }
  });
}
