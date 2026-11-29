import { describe, expect, it } from 'vitest';
import { setupDownloads as setup } from '../testing/download-harness';
import { hangOn } from '../testing/fault';
import { recoverDownloads } from './recover';
import { REASON } from './reasons';

const online = { online: true, unmetered: true };

describe('recovery after a kill (the app dies at each step of one page download)', () => {
  it('killed after the temp write: recovery removes the temp file and resume completes the chapter', async () => {
    const t = await setup({ wrapFiles: (f) => hangOn(f, 'replace', 1) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.dirFiles(c1)).includes('0001.partial'));
    await t.settle();
    const { svc, recovery } = await t.restart();
    expect(recovery).toEqual({ removedFiles: 1, fixedRows: 1 });
    expect(await t.dirFiles(c1)).toEqual([]);
    expect((await t.row(c1))?.state).toBe('queued');
    svc.setNetwork(online);
    await t.until(t.isDone(c1));
    expect(await t.dirFiles(c1)).toEqual(['0001.png']);
    expect(await t.downloaded(c1)).toBe(1);
    expect(t.callsFor(c1, 1)).toBe(2);
  });

  it('killed after the replace but before the row insert: recovery removes the orphan file and resume refetches that page', async () => {
    // Transactions in order: enqueue (1), the page row (2). The hang is the page row insert.
    const t = await setup({ wrapDb: (db) => hangOn(db, 'transaction', 2) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 1);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.dirFiles(c1)).includes('0001.png'));
    await t.settle();
    expect(await t.pageRows(c1)).toEqual([]);
    const { svc, recovery } = await t.restart();
    expect(recovery).toEqual({ removedFiles: 1, fixedRows: 1 });
    expect(await t.dirFiles(c1)).toEqual([]);
    svc.setNetwork(online);
    await t.until(t.isDone(c1));
    expect(await t.dirFiles(c1)).toEqual(['0001.png']);
    expect(t.callsFor(c1, 1)).toBe(2);
  });

  it('killed after the row insert: resume skips that page', async () => {
    // Two pages; the second file replace never returns, so exactly one page has its row.
    const t = await setup({ wrapFiles: (f) => hangOn(f, 'replace', 2) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 2);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.pageRows(c1)).length === 1 && (await t.dirFiles(c1)).some((f) => f.endsWith('.partial')));
    await t.settle();
    const kept = ((await t.pageRows(c1))[0] as { idx: number }).idx;
    const { svc, recovery } = await t.restart();
    expect(recovery.removedFiles).toBe(1); // the temp file of the page that was in flight
    svc.setNetwork(online);
    await t.until(t.isDone(c1));
    expect(t.callsFor(c1, kept)).toBe(1);
    expect(t.callsFor(c1, kept === 1 ? 2 : 1)).toBe(2);
    expect((await t.dirFiles(c1)).sort()).toEqual(['0001.png', '0002.png']);
  });

  it('killed just before the completion transaction: resume completes without refetching and downloaded becomes 1 once', async () => {
    // Transactions in order: enqueue (1), two page rows (2, 3), completion (4).
    const t = await setup({ wrapDb: (db) => hangOn(db, 'transaction', 4) });
    const [c1] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c1, 2);
    await t.svc.enqueue([c1]);
    await t.until(async () => (await t.pageRows(c1)).length === 2);
    await t.settle();
    expect(await t.downloaded(c1)).toBe(0);
    expect((await t.row(c1))?.state).toBe('running');
    const { svc } = await t.restart();
    expect((await t.row(c1))?.state).toBe('queued');
    svc.setNetwork(online);
    await t.until(t.isDone(c1));
    expect(await t.downloaded(c1)).toBe(1);
    expect(t.callsFor(c1, 1)).toBe(1);
    expect(t.callsFor(c1, 2)).toBe(1);
    expect(await t.db.query('SELECT COUNT(*) AS n FROM download')).toEqual([{ n: 1 }]);
    expect((await t.dirFiles(c1)).sort()).toEqual(['0001.png', '0002.png']);
  });
});

describe('recoverDownloads', () => {
  it('after recovery there are no duplicate page files and no orphan directories', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    for (const f of ['downloads/1/1/0001.partial', 'downloads/1/1/0009.jpg', 'downloads/7/70/0001.png', 'downloads/7/71/0002.partial', 'downloads/1/999/0001.png']) await t.ports.files.write(f, new Uint8Array([1]));
    const r = await recoverDownloads({ db: t.db, files: t.ports.files });
    expect(r.removedFiles).toBe(5);
    expect((await t.ports.files.list('downloads')).sort()).toEqual(['1']);
    expect((await t.ports.files.list('downloads/1')).sort()).toEqual([String(c1)]);
    expect((await t.dirFiles(c1)).sort()).toEqual(['0001.png', '0002.png', '0003.png']);
    expect(await recoverDownloads({ db: t.db, files: t.ports.files })).toEqual({ removedFiles: 0, fixedRows: 0 });
  });

  it('a running row becomes queued after recovery', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.db.exec("INSERT INTO download(chapter_id,state,queued_at,started_at) VALUES (?,'running',5,6)", [c1]);
    expect(await recoverDownloads({ db: t.db, files: t.ports.files })).toEqual({ removedFiles: 0, fixedRows: 1 });
    expect((await t.row(c1))?.state).toBe('queued');
  });

  it('a done row with a missing file becomes failed MISSING_FILES and downloaded 0', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.svc.enqueue([c1]);
    await t.until(t.isDone(c1));
    await t.ports.files.remove(`downloads/1/${c1}/0002.png`);
    const r = await recoverDownloads({ db: t.db, files: t.ports.files });
    expect(r.fixedRows).toBe(1);
    expect(await t.row(c1)).toMatchObject({ state: 'failed', error: REASON.FILES_MISSING });
    expect(await t.downloaded(c1)).toBe(0);
  });

  it('a chapter flagged downloaded without a finished download row is reset', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.db.exec('UPDATE chapter SET downloaded = 1 WHERE id = ?', [c1]);
    expect((await recoverDownloads({ db: t.db, files: t.ports.files })).fixedRows).toBe(1);
    expect(await t.downloaded(c1)).toBe(0);
  });

  it('chapters named as active are left alone (reconcile while the queue runs)', async () => {
    const t = await setup();
    const [c1] = (await t.addChapters(1, 1)) as [number];
    await t.db.exec("INSERT INTO download(chapter_id,state,queued_at) VALUES (?,'running',5)", [c1]);
    await t.ports.files.write(`downloads/1/${c1}/0001.partial`, new Uint8Array([1]));
    expect(await recoverDownloads({ db: t.db, files: t.ports.files }, { active: new Set([c1]) })).toEqual({ removedFiles: 0, fixedRows: 0 });
    expect((await t.row(c1))?.state).toBe('running');
    expect(await t.dirFiles(c1)).toEqual(['0001.partial']);
  });
});
