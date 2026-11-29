import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Chapter, ReaderDefaults } from '@ostrel/core';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chapter, libraryItem, manga, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourceCatalogue } from '../browse/SourceCatalogue';
import { MangaDetail } from '../detail/MangaDetail';
import { ReaderRoute } from './Reader';

// The history stack must be Browse > source catalogue > series > reader, and each Back pops exactly one entry.
beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

const DEFAULTS: ReaderDefaults = { mode: 'paged-ltr', showPageNumber: true, keepAwake: false, cropBorders: false, doubleTapZoom: false };
const CHAPTERS: Chapter[] = [chapter({ id: 3, name: 'Chapter 3', position: 0 }), chapter({ id: 2, name: 'Chapter 2', position: 1 }), chapter({ id: 1, name: 'Chapter 1', position: 2 })];

function Probe() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}
const where = () => screen.getByTestId('where').textContent;

function render(initial: string[], index?: number) {
  const m = manga({ id: 1, title: 'Orbit Garden', sourceId: 70, lastCheckedAt: 1 });
  const settings = { get: async (k: string) => (k === 'readerDefaults' ? DEFAULTS : k === 'hideNsfw' ? false : undefined), set: async () => undefined, subscribe: () => () => undefined };
  return renderWithCore(
    <>
      <Probe />
      <Routes>
        <Route path="/browse" element={<p>sources</p>} />
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
        <Route path="/manga/:mangaId" element={<MangaDetail />} />
        <Route path="/manga/:mangaId/read/:chapterId" element={<ReaderRoute />} />
        <Route path="/library" element={<p>library</p>} />
      </Routes>
    </>,
    {
      path: initial,
      ...(index !== undefined ? { index } : {}),
      overrides: {
        browse: { popular: async () => ({ items: [{ ...libraryItem({ id: 1, title: 'Orbit Garden', sourceId: 70 }), inLibrary: false }], hasNext: false }) },
        sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example (network)' })] },
        manga: { get: async () => ({ manga: m, chapters: CHAPTERS }), refresh: async () => ({ manga: m, chapters: CHAPTERS, newCount: 0 }), url: async () => null, setReadingMode: async () => undefined },
        chapters: { pages: async () => [{ url: 'https://example.invalid/p/1' }, { url: 'https://example.invalid/p/2' }], saveProgress: async () => undefined, url: async () => null },
        images: { load: async () => ({ path: 'p.jpg', mime: 'image/jpeg', size: 1 }), prefetch: () => undefined, clear: async () => undefined, usage: async () => ({ bytes: 0, count: 0 }) },
        history: { record: async () => undefined },
        categories: { list: async () => [] },
        settings,
      } as never,
    },
  );
}

const openChapter = async (name: RegExp) => {
  await userEvent.click(await screen.findByRole('link', { name }));
  await waitFor(() => expect(where()).toMatch(/\/read\//));
};
const showControls = async () => {
  await waitFor(() => expect(document.querySelector('[data-zone="center"]')).not.toBeNull());
  await userEvent.click(document.querySelector('[data-zone="center"]') as HTMLElement);
};

describe('back navigation from the reader', () => {
  it('Back to series pops the reader, and Back again goes to the source page, not to the reader', async () => {
    render(['/browse', '/browse/source/70']);
    await userEvent.click(await screen.findByRole('link', { name: /Orbit Garden/ }));
    await waitFor(() => expect(where()).toBe('/manga/1'));
    await openChapter(/Chapter 2/);
    expect(where()).toBe('/manga/1/read/2');

    await showControls();
    await userEvent.click(await screen.findByRole('link', { name: 'Back to series' }));
    await waitFor(() => expect(where()).toBe('/manga/1'));

    await userEvent.click(screen.getByRole('button', { name: /Back/ }));
    await waitFor(() => expect(where()).toBe('/browse/source/70'));
    expect(await screen.findByText('Example (network)')).toBeInTheDocument();
  });

  it('next and previous chapter replace the reader entry, so one Back from any chapter reaches the series', async () => {
    render(['/browse/source/70', '/manga/1']);
    await openChapter(/Chapter 2/);
    await showControls();
    await userEvent.click(await screen.findByRole('link', { name: 'Next chapter' }));
    await waitFor(() => expect(where()).toBe('/manga/1/read/3'));
    await showControls();
    await userEvent.click(await screen.findByRole('link', { name: 'Previous chapter' }));
    await waitFor(() => expect(where()).toBe('/manga/1/read/2'));
    await showControls();
    await userEvent.click(await screen.findByRole('link', { name: 'Back to series' }));
    await waitFor(() => expect(where()).toBe('/manga/1'));
    await userEvent.click(screen.getByRole('button', { name: /Back/ }));
    await waitFor(() => expect(where()).toBe('/browse/source/70'));
  });

  it('a reader opened without a series before it (a link into the app) goes to the series, and Back from there does not return to the reader', async () => {
    render(['/browse/source/70', '/manga/1/read/2'], 1);
    await showControls();
    await userEvent.click(await screen.findByRole('link', { name: 'Back to series' }));
    await waitFor(() => expect(where()).toBe('/manga/1'));
    await userEvent.click(screen.getByRole('button', { name: /Back/ }));
    await waitFor(() => expect(where()).not.toMatch(/\/read\//));
  });
});
