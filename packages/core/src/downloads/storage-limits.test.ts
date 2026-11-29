import { describe, expect, it } from 'vitest';
import { StorageFullError } from '../ports';
import { setupDownloads as setup } from '../testing/download-harness';
import { failOn } from '../testing/fault';

const MB = 1024 * 1024;

describe('storage full', () => {
  it('StorageFullError mid-page removes the temp file, keeps the chapter queued and blocks with STORAGE_FULL', async () => {
    const t = await setup({ wrapFiles: (f) => failOn(f, 'replace', 1, new StorageFullError()) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    await t.svc.enqueue([c1]);
    await t.until(() => t.svc.status().blockedBy === 'STORAGE_FULL' && t.svc.status().running === 0);
    expect(await t.row(c1)).toMatchObject({ state: 'queued', error: null, attempts: 0 });
    expect(await t.dirFiles(c1)).toEqual([]);
    expect(await t.downloaded(c1)).toBe(0);
    expect(t.events).toContainEqual({ type: 'blocked', blockedBy: 'STORAGE_FULL' });
    t.svc.resume(); // space is fine again (the injected failure happened once)
    await t.until(t.isDone(c1));
    expect(t.svc.status().blockedBy).toBeNull();
  });

  it('free space under the reserve blocks before any request is made', async () => {
    const t = await setup();
    t.free.bytes = 100 * MB;
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(() => t.svc.status().blockedBy === 'STORAGE_FULL');
    await t.settle();
    expect(t.ports.http.calls).toEqual([]);
    expect(await t.row(c1)).toMatchObject({ state: 'queued', error: null });
  });

  it('the queue resumes after space is freed and resume() is called, and stays blocked while it is not', async () => {
    const t = await setup();
    t.free.bytes = 100 * MB;
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(() => t.svc.status().blockedBy === 'STORAGE_FULL');
    t.svc.resume();
    await t.settle();
    expect(t.svc.status().blockedBy).toBe('STORAGE_FULL'); // still full: the check did not pass
    expect(t.ports.http.calls).toEqual([]);
    t.free.bytes = 5 * 1024 * MB;
    expect(t.svc.status().blockedBy).toBe('STORAGE_FULL'); // nothing changes by itself
    t.svc.resume();
    await t.until(t.isDone(c1));
    expect(t.svc.status().blockedBy).toBeNull();
    expect(t.events.map((e) => e.type)).toContain('unblocked');
  });

  it('the disk filling in the middle of a chapter blocks it, keeps the finished pages and leaves no temp file', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 5);
    const release = t.hold((_c, idx) => idx === 3 || idx === 4);
    await t.svc.enqueue([c1]);
    await t.until(() => t.callsFor(c1, 3) > 0 && t.callsFor(c1, 4) > 0);
    t.free.bytes = 10 * MB; // pages 3 and 4 were already checked and are on their way; page 5 is checked next
    release();
    await t.until(() => t.svc.status().blockedBy === 'STORAGE_FULL' && t.svc.status().running === 0);
    expect(await t.row(c1)).toMatchObject({ state: 'queued', error: null });
    expect((await t.pageRows(c1)).map((p) => p.idx)).toEqual([1, 2, 3, 4]);
    expect((await t.dirFiles(c1)).filter((f) => f.endsWith('.partial'))).toEqual([]);
    expect(await t.downloaded(c1)).toBe(0);
    expect(t.callsFor(c1, 5)).toBe(0);
    t.free.bytes = 5 * 1024 * MB;
    t.svc.resume();
    await t.until(t.isDone(c1));
    expect([1, 2, 3, 4, 5].map((i) => t.callsFor(c1, i))).toEqual([1, 1, 1, 1, 1]);
  });
});

describe('download cap', () => {
  it('lowering the cap below current usage blocks with CAP_REACHED and leaves finished chapters untouched', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    const [c2] = (await t.addChapters(2, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1)); // 3 pages of 100 bytes
    await t.settings.set('downloadCapBytes', 200);
    await t.svc.enqueue([c2]);
    await t.until(() => t.svc.status().blockedBy === 'CAP_REACHED');
    expect(t.callCount.has(`${c2}/1`)).toBe(false);
    expect(await t.row(c1)).toMatchObject({ state: 'done', bytes: 300 });
    expect(await t.downloaded(c1)).toBe(1);
    expect((await t.dirFiles(c1)).length).toBe(3);
    expect((await t.row(c2))?.state).toBe('queued');
    expect(t.events).toContainEqual({ type: 'blocked', blockedBy: 'CAP_REACHED' });
  });

  it('raising the cap and calling resume continues; resume with the cap still too low stays blocked', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    const [c2] = (await t.addChapters(2, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    await t.settings.set('downloadCapBytes', 200);
    await t.svc.enqueue([c2]);
    await t.until(() => t.svc.status().blockedBy === 'CAP_REACHED');
    t.svc.resume();
    await t.settle();
    expect(t.svc.status().blockedBy).toBe('CAP_REACHED');
    await t.settings.set('downloadCapBytes', 10_000);
    t.svc.resume();
    await t.until(t.isDone(c2), 100);
    expect(t.svc.status().blockedBy).toBeNull();
  });

  it('the cap is reached in the middle of a chapter: it stays queued with its finished pages and no temp file', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 4);
    // The check counts bytes already stored, so a cap can be passed by the pages in flight (at most 2): with a cap of 150
    // and 100-byte pages, page 4 is always refused and page 3 may or may not be.
    await t.settings.set('downloadCapBytes', 150);
    await t.svc.enqueue([c1]);
    await t.until(() => t.svc.status().blockedBy === 'CAP_REACHED' && t.svc.status().running === 0);
    expect(await t.row(c1)).toMatchObject({ state: 'queued', error: null });
    expect(await t.downloaded(c1)).toBe(0);
    const pages = await t.pageRows(c1);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.length).toBeLessThan(4);
    expect((await t.dirFiles(c1)).filter((f) => f.endsWith('.partial'))).toEqual([]);
    await t.settings.set('downloadCapBytes', 10_000);
    t.svc.resume();
    await t.until(t.isDone(c1));
    expect((await t.dirFiles(c1)).length).toBe(4);
  });

  it('finished chapters stay readable while the queue is blocked', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    t.free.bytes = 1 * MB;
    t.svc.pause();
    const [c2] = (await t.addChapters(2, 1)) as [number];
    t.svc.resume();
    await t.svc.enqueue([c2]);
    await t.until(() => t.svc.status().blockedBy === 'STORAGE_FULL');
    expect(await t.downloaded(c1)).toBe(1);
    expect((await t.pageRows(c1)).length).toBe(3);
    for (const p of await t.pageRows(c1)) expect((await t.ports.files.stat(`downloads/1/${c1}/${p.file}`))?.size).toBe(p.bytes);
  });
});
