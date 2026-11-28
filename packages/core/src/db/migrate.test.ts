import { describe, expect, it } from 'vitest';
import { MigrationError, runMigrations, type Migration } from './migrate';
import { createFakeClock } from '../testing/fake-clock';
import { createFakeDb } from '../testing/fake-db';

const m = (id: string, ...statements: string[]): Migration => ({ id, statements });

describe('runMigrations', () => {
  it('applies migrations in order and records applied_at from the clock', async () => {
    const db = createFakeDb();
    const clock = createFakeClock(new Date('2026-03-01T00:00:00Z'));
    await runMigrations(db, clock, [m('0001_a', 'CREATE TABLE a(x INTEGER)'), m('0002_b', 'CREATE TABLE b(x INTEGER)')]);
    const rows = await db.query<{ id: string; applied_at: number }>('SELECT id, applied_at FROM schema_migration ORDER BY id');
    expect(rows).toEqual([
      { id: '0001_a', applied_at: Date.parse('2026-03-01T00:00:00Z') },
      { id: '0002_b', applied_at: Date.parse('2026-03-01T00:00:00Z') },
    ]);
  });

  it('skips migrations that were already applied', async () => {
    const db = createFakeDb();
    const clock = createFakeClock();
    const list = [m('0001_a', 'CREATE TABLE a(x INTEGER)')];
    await runMigrations(db, clock, list);
    await runMigrations(db, clock, [...list, m('0002_b', 'CREATE TABLE b(x INTEGER)')]);
    expect((await db.query('SELECT id FROM schema_migration')).length).toBe(2);
  });

  it('a failing migration leaves no table and no record behind', async () => {
    const db = createFakeDb();
    const clock = createFakeClock();
    await expect(runMigrations(db, clock, [m('0001_bad', 'CREATE TABLE ok_table(x INTEGER)', 'THIS IS NOT SQL')])).rejects.toThrow();
    expect(await db.query("SELECT name FROM sqlite_master WHERE name = 'ok_table'")).toEqual([]);
    expect(await db.query('SELECT id FROM schema_migration')).toEqual([]);
  });

  it('refuses a database that has migrations this app does not know (newer database)', async () => {
    const db = createFakeDb();
    const clock = createFakeClock();
    await runMigrations(db, clock, [m('0001_a', 'CREATE TABLE a(x INTEGER)'), m('0002_b', 'CREATE TABLE b(x INTEGER)')]);
    await expect(runMigrations(db, clock, [m('0001_a', 'CREATE TABLE a(x INTEGER)')])).rejects.toBeInstanceOf(MigrationError);
  });

  it('rejects migration lists that are not strictly ascending or have duplicate ids', async () => {
    const db = createFakeDb();
    const clock = createFakeClock();
    await expect(runMigrations(db, clock, [m('0002_b', 'SELECT 1'), m('0001_a', 'SELECT 1')])).rejects.toBeInstanceOf(MigrationError);
    await expect(runMigrations(db, clock, [m('0001_a', 'SELECT 1'), m('0001_a', 'SELECT 1')])).rejects.toBeInstanceOf(MigrationError);
  });
});
