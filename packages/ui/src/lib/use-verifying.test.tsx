import { act, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowsePage, SourceCallState } from '@ostrel/core';
import { MangaDetail } from '../screens/detail/MangaDetail';
import { SourceCatalogue } from '../screens/browse/SourceCatalogue';
import { chapter, manga, renderWithCore, sourceInfo } from '../testing/test-utils';

// While a source waits for a site verification (a solve), the catalogue and the series page say so, with the brand loader.
let listeners: ((e: SourceCallState) => void)[] = [];
let verifying: number[] = [];
const sources = (id: number) => ({
  listSources: async () => [sourceInfo({ id, name: 'Example Source' })],
  subscribeCallState: (fn: (e: SourceCallState) => void) => {
    listeners.push(fn);
    return () => {
      listeners = listeners.filter((l) => l !== fn);
    };
  },
  verifyingSources: async () => verifying,
});
const emit = (e: SourceCallState) => act(() => listeners.forEach((l) => l(e)));

beforeEach(() => {
  listeners = [];
  verifying = [];
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

const never = () => new Promise<BrowsePage>(() => undefined);
function catalogue() {
  return renderWithCore(
    <Routes>
      <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
    </Routes>,
    { path: '/browse/source/70?tab=popular', overrides: { browse: { popular: never, latest: never }, sources: sources(70) } as never },
  );
}
function detail() {
  const m = manga({ id: 1, sourceId: 70, title: 'Orbit Garden' });
  return renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    {
      path: '/manga/1',
      overrides: { manga: { get: async () => ({ manga: m, chapters: [chapter({ id: 1 })] }), refresh: never, url: async () => null }, chapters: { url: async () => null }, library: {}, categories: { list: async () => [] }, sources: sources(70) } as never,
    },
  );
}

describe('Verifying the site', () => {
  it('the catalogue shows the line while its source verifies, and removes it when the source works again', async () => {
    catalogue();
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    expect(screen.queryByText('Verifying the site')).toBeNull();
    await emit({ sourceId: 70, state: 'verifying' });
    expect(await screen.findByText('Verifying the site')).toBeInTheDocument();
    await emit({ sourceId: 70, state: 'working' });
    expect(screen.queryByText('Verifying the site')).toBeNull();
  });

  it('ignores another source', async () => {
    catalogue();
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    await emit({ sourceId: 99, state: 'verifying' });
    expect(screen.queryByText('Verifying the site')).toBeNull();
  });

  it('shows it at once when the source is already verifying as the screen opens', async () => {
    verifying = [70];
    catalogue();
    expect(await screen.findByText('Verifying the site')).toBeInTheDocument();
  });

  it('the series page shows the line while the series source verifies, and stops listening when it closes', async () => {
    const view = detail();
    await screen.findByRole('heading', { level: 2, name: 'Orbit Garden' });
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    await emit({ sourceId: 70, state: 'verifying' });
    expect(await screen.findByText('Verifying the site')).toBeInTheDocument();
    view.unmount();
    expect(listeners).toEqual([]);
  });

  it('a core without the call-state feed still renders (no line, no crash)', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
      </Routes>,
      { path: '/browse/source/70?tab=popular', overrides: { browse: { popular: never, latest: never }, sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source' })] } } as never },
    );
    expect(await screen.findByText('Example Source')).toBeInTheDocument();
    expect(screen.queryByText('Verifying the site')).toBeNull();
  });
});
