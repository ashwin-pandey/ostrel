import { describe, expect, it } from 'vitest';
import { FileNotFoundError, PathEscapeError } from '../ports';
import { createFakeClock } from './fake-clock';
import { createFakeDb } from './fake-db';
import { createFakeFiles } from './fake-files';
import { createFakeHttp } from './fake-http';
import { createFakeSecrets } from './fake-secrets';

describe('FakeDb', () => {
  it('commits a transaction on success and rolls back when the function throws', async () => {
    const db = createFakeDb();
    await db.exec('CREATE TABLE t(v TEXT)');
    await db.transaction(async (tx) => tx.exec("INSERT INTO t VALUES ('kept')"));
    await expect(db.transaction(async (tx) => { await tx.exec("INSERT INTO t VALUES ('lost')"); throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await db.query('SELECT v FROM t')).toEqual([{ v: 'kept' }]);
  });

  it('rolls a nested transaction back to its savepoint only', async () => {
    const db = createFakeDb();
    await db.exec('CREATE TABLE t(v TEXT)');
    await db.transaction(async (tx) => {
      await tx.exec("INSERT INTO t VALUES ('outer')");
      await expect(tx.transaction(async (inner) => { await inner.exec("INSERT INTO t VALUES ('inner')"); throw new Error('x'); })).rejects.toThrow('x');
    });
    expect(await db.query('SELECT v FROM t')).toEqual([{ v: 'outer' }]);
  });

  it('makes an unrelated exec wait for an open transaction instead of joining it', async () => {
    const db = createFakeDb();
    await db.exec('CREATE TABLE t(v TEXT)');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const tx = db.transaction(async (t) => { await t.exec("INSERT INTO t VALUES ('inside')"); await gate; throw new Error('abort'); });
    const other = db.exec("INSERT INTO t VALUES ('other')");
    await new Promise((r) => setTimeout(r, 20));
    release();
    await expect(tx).rejects.toThrow('abort');
    await other;
    expect(await db.query('SELECT v FROM t')).toEqual([{ v: 'other' }]);
  });

  it('binds parameters instead of interpolating them', async () => {
    const db = createFakeDb();
    await db.exec('CREATE TABLE t(v TEXT)');
    await db.exec('INSERT INTO t VALUES (?)', ["o'brien"]);
    expect(await db.query('SELECT v FROM t')).toEqual([{ v: "o'brien" }]);
  });
});

describe('FakeFiles', () => {
  it('writes and reads bytes and creates parent directories', async () => {
    const f = createFakeFiles();
    await f.write('a/b/c.bin', Uint8Array.from([1, 2, 3]));
    expect(await f.read('a/b/c.bin')).toEqual(Uint8Array.from([1, 2, 3]));
    expect(await f.list('a')).toEqual(['b']);
  });
  it('throws FileNotFoundError for a missing file and ignores removing one', async () => {
    const f = createFakeFiles();
    await expect(f.read('nope')).rejects.toBeInstanceOf(FileNotFoundError);
    await expect(f.remove('nope')).resolves.toBeUndefined();
  });
  it('rejects paths that escape the root', async () => {
    const f = createFakeFiles();
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a\\b']) await expect(f.write(bad, new Uint8Array())).rejects.toBeInstanceOf(PathEscapeError);
  });
  it('replace overwrites the target and removes the source', async () => {
    const f = createFakeFiles();
    await f.write('from', Uint8Array.from([9]));
    await f.write('to', Uint8Array.from([1]));
    await f.replace('from', 'to');
    expect(await f.read('to')).toEqual(Uint8Array.from([9]));
    expect(await f.stat('from')).toBeNull();
  });
  it('removeRecursive deletes a whole tree', async () => {
    const f = createFakeFiles();
    await f.write('d/x', new Uint8Array());
    await f.write('d/e/y', new Uint8Array());
    await f.removeRecursive('d');
    expect(await f.stat('d')).toBeNull();
    expect(await f.list('d')).toEqual([]);
  });
  it('reports free space', async () => {
    expect(await createFakeFiles({ freeBytes: 1234 }).freeBytes()).toBe(1234);
  });
});

describe('FakeClock', () => {
  it('fires timers in order as time advances and supports cancelling', async () => {
    const clock = createFakeClock(new Date('2026-01-01T00:00:00Z'));
    const fired: string[] = [];
    clock.setTimer(() => fired.push('b'), 200);
    clock.setTimer(() => fired.push('a'), 100);
    const cancel = clock.setTimer(() => fired.push('never'), 150);
    cancel();
    await clock.advance(99);
    expect(fired).toEqual([]);
    await clock.advance(101);
    expect(fired).toEqual(['a', 'b']);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.200Z');
  });
  it('sleep resolves when time is advanced and rejects when aborted', async () => {
    const clock = createFakeClock();
    let done = false;
    const s = clock.sleep(500).then(() => { done = true; });
    await clock.advance(499);
    expect(done).toBe(false);
    await clock.advance(1);
    await s;
    expect(done).toBe(true);
    const ac = new AbortController();
    const aborted = clock.sleep(1000, ac.signal);
    ac.abort();
    await expect(aborted).rejects.toThrow();
  });
});

describe('FakeSecrets and FakeHttp', () => {
  it('stores, overwrites and deletes secrets', async () => {
    const s = createFakeSecrets();
    expect(await s.get('k')).toBeNull();
    await s.set('k', 'v1');
    await s.set('k', 'v2');
    expect(await s.get('k')).toBe('v2');
    await s.delete('k');
    expect(await s.get('k')).toBeNull();
  });
  it('answers scripted routes, records calls and fails loudly for unknown requests', async () => {
    const http = createFakeHttp();
    const url = { scheme: 'https', host: 'repo.example.invalid', port: 443, pathAndQuery: '/x' } as const;
    http.route((r) => r.url.host === 'repo.example.invalid', () => ({ status: 200, headers: {}, body: Uint8Array.from([1]) }));
    expect((await http.request({ url, method: 'GET', headers: {}, timeoutMs: 1000 })).status).toBe(200);
    expect(http.calls).toHaveLength(1);
    await expect(http.request({ url: { ...url, host: 'other.example.invalid' }, method: 'GET', headers: {}, timeoutMs: 1000 })).rejects.toThrow(/no fake route/);
  });
});
