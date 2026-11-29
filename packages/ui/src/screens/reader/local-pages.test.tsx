import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReaderDefaults } from '@ostrel/core';
import { createFakeOffline } from '../../testing/offline-fakes';
import { renderOffline } from '../../testing/offline-fakes';
import { chapter, manga } from '../../testing/test-utils';
import { Reader } from './Reader';

// Offline reading: a downloaded chapter is read from its files (`chapters.pageRefs` says which), without the image
// loader, and a chapter that is not downloaded still goes through the loader.
const DEFAULTS: ReaderDefaults = { mode: 'paged-ltr', showPageNumber: true, keepAwake: false, cropBorders: false, doubleTapZoom: true };

function setup(refs: Awaited<ReturnType<ReturnType<typeof createFakeOffline>['pageRefs']>>, opts: { withPageRefs?: boolean } = {}) {
  const fake = createFakeOffline();
  fake.stored.readerDefaults = DEFAULTS;
  fake.pageRefs.mockResolvedValue(refs);
  const load = vi.fn(async (req: { url: string }) => ({ path: new URL(req.url).pathname, mime: 'image/jpeg' as const, size: 1 }));
  const images = { load, prefetch: vi.fn(), clear: async () => undefined, usage: async () => ({ bytes: 0, count: 0 }) };
  const pages = vi.fn(async () => [{ url: 'https://example.invalid/p/1' }, { url: 'https://example.invalid/p/2' }]);
  const created: string[] = [];
  const released: string[] = [];
  const m = manga({ id: 1, title: 'Orbit Garden', sourceId: 70 });
  const view = renderOffline(<Reader mangaId={1} chapterId={2} />, fake, {
    overrides: { images, chapters: { pages, saveProgress: async () => undefined, url: async () => null }, manga: { get: async () => ({ manga: m, chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0 })] }), setReadingMode: async () => undefined, url: async () => null }, history: { record: async () => undefined } } as never,
    platform: { fileUrl: (p) => (created.push(p), `file://${p}`), releaseFileUrl: (u) => void released.push(u), keepAwake: async () => undefined },
  });
  void opts;
  return { ...view, fake, images, pages, created, released };
}
const imgs = () => Array.from(document.querySelectorAll('img.reader__img')).map((i) => i.getAttribute('src'));

describe('reading a downloaded chapter', () => {
  it('shows the local files and never calls the image loader or asks the source for the page list', async () => {
    const s = setup([
      { kind: 'local', path: 'downloads/1/2/0001.jpg', mime: 'image/jpeg' },
      { kind: 'local', path: 'downloads/1/2/0002.jpg', mime: 'image/jpeg' },
    ]);
    await waitFor(() => expect(imgs()).toEqual(['file://downloads/1/2/0001.jpg']));
    expect(s.images.load).not.toHaveBeenCalled();
    expect(s.images.prefetch).not.toHaveBeenCalled(); // nothing to warm: the next page is a file already
    expect(s.pages).not.toHaveBeenCalled();
    expect(s.fake.pageRefs).toHaveBeenCalledWith(2);
  });

  it('turns to the next local page and releases the URL of the one it leaves', async () => {
    const s = setup([
      { kind: 'local', path: 'downloads/1/2/0001.jpg', mime: 'image/jpeg' },
      { kind: 'local', path: 'downloads/1/2/0002.jpg', mime: 'image/jpeg' },
    ]);
    await waitFor(() => expect(imgs()).toHaveLength(1));
    (document.querySelector('[data-zone="right"]') as HTMLElement).click();
    await waitFor(() => expect(imgs()).toEqual(['file://downloads/1/2/0002.jpg']));
    expect(s.released).toContain('file://downloads/1/2/0001.jpg');
    expect(s.images.load).not.toHaveBeenCalled();
  });

  it('a chapter that is not downloaded still loads its remote pages through the image loader', async () => {
    const s = setup([
      { kind: 'remote', sourceId: 70, url: 'https://example.invalid/p/1' },
      { kind: 'remote', sourceId: 70, url: 'https://example.invalid/p/2' },
    ]);
    await waitFor(() => expect(imgs()).toEqual(['file:///p/1']));
    expect(s.images.load).toHaveBeenCalledWith({ sourceId: 70, url: 'https://example.invalid/p/1' }, expect.anything());
  });

  it('keeps a remote header and image address in the request', async () => {
    const s = setup([{ kind: 'remote', sourceId: 70, url: 'https://example.invalid/p/1', imageUrl: 'https://example.invalid/i/1', headers: { Referer: 'https://example.invalid/' } }]);
    await waitFor(() => expect(s.images.load).toHaveBeenCalled());
    expect(s.images.load.mock.calls[0]![0]).toEqual({ sourceId: 70, url: 'https://example.invalid/p/1', imageUrl: 'https://example.invalid/i/1', headers: { Referer: 'https://example.invalid/' } });
  });

  it('a mix of local and remote pages (a partly cleaned chapter) reads each from where it is', async () => {
    const s = setup([
      { kind: 'local', path: 'downloads/1/2/0001.jpg', mime: 'image/jpeg' },
      { kind: 'remote', sourceId: 70, url: 'https://example.invalid/p/2' },
    ]);
    await waitFor(() => expect(imgs()).toEqual(['file://downloads/1/2/0001.jpg']));
    (document.querySelector('[data-zone="right"]') as HTMLElement).click();
    await waitFor(() => expect(imgs()).toEqual(['file:///p/2']));
    expect(s.images.load).toHaveBeenCalledTimes(1);
  });

  it('a Core that cannot say yet (pageRefs not implemented) falls back to the remote page list', async () => {
    const fake = createFakeOffline();
    fake.stored.readerDefaults = DEFAULTS;
    fake.pageRefs.mockRejectedValue(Object.assign(new Error('core.chapters.pageRefs'), { name: 'NotImplementedError' }));
    const load = vi.fn(async (req: { url: string }) => ({ path: new URL(req.url).pathname, mime: 'image/jpeg' as const, size: 1 }));
    const pages = vi.fn(async () => [{ url: 'https://example.invalid/p/1' }]);
    const m = manga({ id: 1, sourceId: 70 });
    renderOffline(<Reader mangaId={1} chapterId={2} />, fake, {
      overrides: { images: { load, prefetch: vi.fn(), clear: async () => undefined, usage: async () => ({ bytes: 0, count: 0 }) }, chapters: { pages, saveProgress: async () => undefined, url: async () => null }, manga: { get: async () => ({ manga: m, chapters: [chapter({ id: 2, position: 0 })] }), setReadingMode: async () => undefined, url: async () => null }, history: { record: async () => undefined } } as never,
    });
    await waitFor(() => expect(imgs()).toHaveLength(1));
    expect(pages).toHaveBeenCalledWith(2);
  });
});
