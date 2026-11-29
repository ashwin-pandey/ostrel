import { describe, expect, it } from 'vitest';
import { createLibraryService } from '../library/library-service';
import { setupDownloads as setup } from '../testing/download-harness';
import { hangOn } from '../testing/fault';

async function downloadedCount(t: Awaited<ReturnType<typeof setup>>, mangaId: number): Promise<number> {
  await t.db.exec('UPDATE manga SET in_library = 1 WHERE id = ?', [mangaId]);
  const library = createLibraryService(t.ports, { settings: t.settings });
  const items = await library.list({ filters: {}, sort: 'alpha', direction: 'asc', hideNsfw: false });
  return items.find((i) => i.id === mangaId)?.downloadedCount ?? -1;
}

async function downloadChapters(t: Awaited<ReturnType<typeof setup>>, mangaId: number, n: number): Promise<number[]> {
  const ids = await t.addChapters(mangaId, n);
  await t.svc.enqueue(ids);
  for (const id of ids) await t.until(t.isDone(id), 100);
  return ids;
}

describe('downloads.delete', () => {
  it('removes rows then files, and the library downloadedCount drops', async () => {
    // Every file removal records what the database says at that moment: the rows must already be gone.
    const seen: { rows: number; flagged: number }[] = [];
    let probe: () => Promise<{ rows: number; flagged: number }> = async () => ({ rows: -1, flagged: -1 });
    const t = await setup({
      wrapFiles: (f) => ({
        ...f,
        removeRecursive: async (p: string) => {
          if (p.startsWith('downloads/')) seen.push(await probe());
          return f.removeRecursive(p);
        },
      }),
    });
    const [a, b] = (await downloadChapters(t, 1, 2)) as [number, number];
    probe = async () => ({
      rows: ((await t.db.query<{ n: number }>('SELECT COUNT(*) AS n FROM download WHERE chapter_id = ?', [a]))[0] as { n: number }).n,
      flagged: await t.downloaded(a),
    });
    expect(await downloadedCount(t, 1)).toBe(2);
    await t.svc.delete([a]);
    expect(seen).toEqual([{ rows: 0, flagged: 0 }]);
    expect(await t.row(a)).toBeUndefined();
    expect(await t.dirFiles(a)).toEqual([]);
    expect(await t.downloaded(b)).toBe(1);
    expect(await downloadedCount(t, 1)).toBe(1);
    expect((await t.dirFiles(b)).length).toBe(3);
  });

  it('delete of a chapter that is still downloading stops it and removes everything', async () => {
    const t = await setup();
    const [c] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c, 4);
    t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c]);
    await t.until(() => t.callsFor(c, 3) > 0);
    await t.svc.delete([c]);
    expect(await t.row(c)).toBeUndefined();
    expect(await t.dirFiles(c)).toEqual([]);
    expect(t.svc.status()).toMatchObject({ running: 0, queued: 0 });
  });

  it('a crash between the transaction and the file removal leaves only orphan files that recovery removes', async () => {
    const t = await setup({ wrapFiles: (f) => hangOn(f, 'removeRecursive', 1) });
    const [c] = (await downloadChapters(t, 1, 1)) as [number];
    void t.svc.delete([c]); // never returns: the app is killed at the first file removal
    await t.until(async () => (await t.row(c)) === undefined);
    await t.settle();
    expect(await t.downloaded(c)).toBe(0);
    expect((await t.dirFiles(c)).length).toBe(3); // orphans
    const { recovery } = await t.restart();
    expect(recovery.removedFiles).toBe(3);
    expect(await t.dirFiles(c)).toEqual([]);
    expect(await t.ports.files.list('downloads')).toEqual([]);
  });

  it('deleteForManga and deleteAll remove everything and leave other data alone', async () => {
    const t = await setup();
    const one = await downloadChapters(t, 1, 2);
    const two = await downloadChapters(t, 2, 1);
    const [queued] = (await t.addChapters(3, 1)) as [number];
    t.svc.pause();
    await t.svc.enqueue([queued]);

    await t.svc.deleteForManga(1);
    for (const c of one) {
      expect(await t.row(c)).toBeUndefined();
      expect(await t.downloaded(c)).toBe(0);
    }
    expect(await t.ports.files.list('downloads/1')).toEqual([]);
    expect(await t.downloaded(two[0] as number)).toBe(1);
    expect((await t.dirFiles(two[0] as number)).length).toBe(3);
    expect((await t.row(queued))?.state).toBe('queued');

    await t.svc.deleteAll();
    expect(await t.db.query('SELECT * FROM download')).toEqual([]);
    expect(await t.db.query('SELECT * FROM download_page')).toEqual([]);
    expect(await t.db.query('SELECT id FROM chapter WHERE downloaded = 1')).toEqual([]);
    expect(await t.ports.files.list('downloads')).toEqual([]);
    expect(await t.db.query('SELECT COUNT(*) AS n FROM chapter')).toEqual([{ n: 4 }]); // chapters themselves are untouched
    expect(await t.db.query('SELECT COUNT(*) AS n FROM manga')).toEqual([{ n: 3 }]);
    expect(t.svc.status()).toMatchObject({ queued: 0, running: 0 });
  });

  it('deleteAll also stops downloads in progress and removes files nothing refers to', async () => {
    const t = await setup();
    const [c] = (await t.addChapters(1, 1)) as [number];
    t.pageCount.set(c, 4);
    t.hold((_c, idx) => idx >= 3);
    await t.svc.enqueue([c]);
    await t.until(() => t.callsFor(c, 3) > 0);
    await t.ports.files.write('downloads/9/90/0001.png', new Uint8Array([1]));
    await t.svc.deleteAll();
    expect(await t.ports.files.list('downloads')).toEqual([]);
    expect(t.svc.status()).toMatchObject({ running: 0, queued: 0 });
  });
});
