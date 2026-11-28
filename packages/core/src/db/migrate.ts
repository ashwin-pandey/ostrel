import type { ClockPort, DbPort } from '../ports';

export type Migration = { id: string; statements: readonly string[] };

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

/**
 * Applies pending migrations, each in its own transaction, and records them in `schema_migration`.
 * Idempotent. Refuses a database that already holds migrations this app does not know about.
 * (A pre-migration snapshot is not taken here; see docs/SPIKE_RESULTS.md, the SQLite plugin owns the file.)
 */
export async function runMigrations(db: DbPort, clock: ClockPort, migrations: readonly Migration[]): Promise<void> {
  for (let i = 1; i < migrations.length; i++) {
    const prev = migrations[i - 1];
    const cur = migrations[i];
    if (prev && cur && cur.id <= prev.id) {
      throw new MigrationError(`migrations must have strictly ascending unique ids: ${prev.id} then ${cur.id}`);
    }
  }

  await db.exec('CREATE TABLE IF NOT EXISTS schema_migration (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migration')).map((r) => r.id));
  const known = new Set(migrations.map((m) => m.id));
  for (const id of applied) {
    if (!known.has(id)) {
      throw new MigrationError(`the database has migration ${id} that this app does not know: the database is newer than the app`);
    }
  }

  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    await db.transaction(async (tx) => {
      for (const statement of m.statements) await tx.exec(statement);
      await tx.exec('INSERT INTO schema_migration(id, applied_at) VALUES (?, ?)', [m.id, clock.now().getTime()]);
    });
  }
}
