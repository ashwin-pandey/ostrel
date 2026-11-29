import { describe, expect, it } from 'vitest';
import { REASON } from '../downloads/reasons';
import { classifyError } from '../library/connectivity';
import { SourceDisabledError } from '../sources/errors';
import { setupDownloads } from '../testing/download-harness';
import { createChapterService } from './chapter-service';

const remotePages = (host: string, n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://${host}/p/${i + 1}`, imageUrl: `https://${host}/img/${i + 1}.png`, headers: { referer: `https://${host}/` } }));

async function setup(opts: { offline?: boolean } = {}) {
  const t = await setupDownloads();
  const calls = { invoke: 0 };
  const chapters = createChapterService(t.ports, {
    settings: t.settings,
    invoke: (async (sourceId: number, method: string) => {
      calls.invoke++;
      if (opts.offline) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      if (method !== 'getPages') throw new Error(`unexpected ${method}`);
      return remotePages(`img${sourceId}.example.invalid`, 3);
    }) as never,
    hooks: { afterRead: (ids) => t.svc.afterRead(ids) },
  });
  const download = async (mangaId: number) => {
    const [c] = (await t.addChapters(mangaId, 1)) as [number];
    await t.svc.enqueue([c]);
    await t.until(t.isDone(c));
    return c;
  };
  return { ...t, chapters, calls, download };
}

describe('ChapterService.pageRefs', () => {
  it('a downloaded chapter returns local refs in page order', async () => {
    const t = await setup();
    const c = await t.download(1);
    expect(await t.chapters.pageRefs(c)).toEqual([
      { kind: 'local', path: `downloads/1/${c}/0001.png`, mime: 'image/png' },
      { kind: 'local', path: `downloads/1/${c}/0002.png`, mime: 'image/png' },
      { kind: 'local', path: `downloads/1/${c}/0003.png`, mime: 'image/png' },
    ]);
  });

  it('pageRefs makes no request and does not touch the source for a downloaded chapter', async () => {
    const t = await setup();
    const c = await t.download(1);
    const before = t.ports.http.calls.length;
    await t.chapters.pageRefs(c);
    expect(t.calls.invoke).toBe(0);
    expect(t.ports.http.calls.length).toBe(before);
  });

  it('a missing page file falls back to remote refs and fixes the row', async () => {
    const t = await setup();
    const c = await t.download(1);
    await t.ports.files.remove(`downloads/1/${c}/0002.png`);
    const refs = await t.chapters.pageRefs(c);
    expect(refs.map((r) => r.kind)).toEqual(['remote', 'remote', 'remote']);
    expect(t.calls.invoke).toBe(1);
    expect(await t.row(c)).toMatchObject({ state: 'failed', error: REASON.FILES_MISSING });
    expect(await t.downloaded(c)).toBe(0);
  });

  it('a chapter that is not downloaded returns remote refs carrying the source id, address, image address and headers', async () => {
    const t = await setup();
    const [c] = (await t.addChapters(2, 1)) as [number];
    expect((await t.chapters.pageRefs(c))[0]).toEqual({ kind: 'remote', sourceId: 2, url: 'https://img2.example.invalid/p/1', imageUrl: 'https://img2.example.invalid/img/1.png', headers: { referer: 'https://img2.example.invalid/' } });
    expect(await t.chapters.pageRefs(c)).toHaveLength(3);
  });

  it('a chapter flagged downloaded with no finished download row is repaired and read remotely', async () => {
    const t = await setup();
    const [c] = (await t.addChapters(1, 1)) as [number];
    await t.db.exec('UPDATE chapter SET downloaded = 1 WHERE id = ?', [c]);
    expect((await t.chapters.pageRefs(c))[0]?.kind).toBe('remote');
    expect(await t.downloaded(c)).toBe(0);
  });

  it('offline and not downloaded fails with the offline classification, offline and downloaded works', async () => {
    const t = await setup({ offline: true });
    const [fresh] = (await t.addChapters(2, 1)) as [number];
    const err = await t.chapters.pageRefs(fresh).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(classifyError(err)).toBe('offline');
    const c = await t.download(1);
    expect((await t.chapters.pageRefs(c)).every((r) => r.kind === 'local')).toBe(true);
  });

  it('after a source is revoked a downloaded chapter is still readable', async () => {
    const t = await setup();
    const c = await t.download(1);
    await t.db.exec('UPDATE source_pkg SET enabled = 0, trusted_at = NULL WHERE id = 1');
    expect((await t.chapters.pageRefs(c)).every((r) => r.kind === 'local')).toBe(true);
    const [other] = (await t.addChapters(1, 1)) as [number];
    const revoked = createChapterService(t.ports, { invoke: (async () => Promise.reject(new SourceDisabledError())) as never });
    await expect(revoked.pageRefs(other)).rejects.toBeInstanceOf(SourceDisabledError);
  });
});

describe('deleting read downloads', () => {
  it('deleteReadDownloads on: reading a chapter to the end deletes its files and row; off: it does not', async () => {
    const t = await setup();
    const kept = await t.download(1);
    await t.chapters.saveProgress(kept, 2, 3);
    expect(await t.downloaded(kept)).toBe(1);
    expect((await t.dirFiles(kept)).length).toBe(3);

    await t.settings.set('deleteReadDownloads', true);
    const gone = await t.download(2);
    await t.chapters.saveProgress(gone, 1, 3); // not at the end yet
    expect(await t.downloaded(gone)).toBe(1);
    await t.chapters.saveProgress(gone, 2, 3);
    expect(await t.downloaded(gone)).toBe(0);
    expect(await t.row(gone)).toBeUndefined();
    expect(await t.ports.files.list(`downloads/2/${gone}`)).toEqual([]);
  });

  it('marking chapters read by hand deletes their downloads the same way', async () => {
    const t = await setup();
    await t.settings.set('deleteReadDownloads', true);
    const a = await t.download(1);
    const b = await t.download(2);
    await t.chapters.setRead([a, b], true);
    expect([await t.downloaded(a), await t.downloaded(b)]).toEqual([0, 0]);
  });

  it('a bookmarked chapter is never auto-deleted', async () => {
    const t = await setup();
    await t.settings.set('deleteReadDownloads', true);
    const c = await t.download(1);
    await t.chapters.setBookmark([c], true);
    await t.chapters.saveProgress(c, 2, 3);
    expect(await t.downloaded(c)).toBe(1);
    expect((await t.dirFiles(c)).length).toBe(3);
  });

  it('only a chapter that becomes read is deleted: one that was already read is kept', async () => {
    const t = await setup();
    const c = await t.download(1);
    await t.chapters.setRead([c], true); // read, option off: kept
    await t.settings.set('deleteReadDownloads', true);
    await t.chapters.saveProgress(c, 2, 3); // read again, not a change
    expect(await t.downloaded(c)).toBe(1);
  });

  it('a failing hook never fails setRead or saveProgress', async () => {
    const t = await setup();
    const chapters = createChapterService(t.ports, { hooks: { afterRead: () => Promise.reject(new Error('disk gone')) } });
    const [c] = (await t.addChapters(1, 1)) as [number];
    await expect(chapters.setRead([c], true)).resolves.toBeUndefined();
    await expect(chapters.saveProgress(c, 2, 3)).resolves.toBeUndefined();
  });
});
