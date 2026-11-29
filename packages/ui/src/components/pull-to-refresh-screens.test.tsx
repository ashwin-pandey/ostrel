import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { available, category, historyItem, libraryItem, pkgRow, renderWithCore, repo, sourceInfo } from '../testing/test-utils';
import { Repositories } from '../screens/browse/Repositories';
import { RepoSources } from '../screens/browse/RepoSources';
import { SourceCatalogue } from '../screens/browse/SourceCatalogue';
import { SourcesList } from '../screens/browse/SourcesList';
import { History } from '../screens/history/History';
import { Library } from '../screens/library/Library';

// Each list screen refreshes when pulled down from the top of the shell's scroll area.
beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));
afterEach(() => vi.unstubAllGlobals());

const settings = { get: async (k: string) => (k === 'libraryGridColumns' ? 3 : false), set: async () => undefined, subscribe: () => () => undefined };

/** The shell's scroll area, as the screens find it. */
const shell = (ui: React.ReactNode) => <div data-scroll-root data-testid="root">{ui}</div>;
const pull = () => {
  const root = screen.getByTestId('root');
  fireEvent.touchStart(root, { touches: [{ clientX: 0, clientY: 0 }] });
  fireEvent.touchMove(root, { touches: [{ clientX: 0, clientY: 220 }] });
  fireEvent.touchEnd(root);
};

describe('pull to refresh on the list screens', () => {
  it('a repository page refreshes that repository', async () => {
    const refresh = vi.fn<(id: number) => Promise<'ok'>>(async () => 'ok');
    renderWithCore(
      shell(
        <Routes>
          <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
        </Routes>,
      ),
      { path: '/browse/repositories/1', overrides: { repos: { list: async () => [repo()], refresh }, sources: { available: async () => [available()], list: async () => [] }, settings } as never },
    );
    await screen.findByText('Example Source');
    pull();
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(1));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('the repository list refreshes every repository', async () => {
    const refresh = vi.fn<(id: number) => Promise<'ok'>>(async () => 'ok');
    renderWithCore(shell(<Repositories />), {
      overrides: { repos: { list: async () => [repo(), repo({ id: 2, name: 'Community Mirror', url: 'https://mirror.example.invalid/x' })], refresh }, sources: { available: async () => [available()], list: async () => [] } } as never,
    });
    await screen.findByText('Community Mirror');
    pull();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(refresh.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  it('the installed sources list asks core again', async () => {
    const listSources = vi.fn(async () => [sourceInfo({ id: 70, name: 'Example Source' })]);
    renderWithCore(shell(<SourcesList />), { overrides: { sources: { listSources, checkUpdates: async () => [], list: async () => [pkgRow()] } } as never });
    await screen.findByText('Example Source');
    const before = listSources.mock.calls.length;
    pull();
    await waitFor(() => expect(listSources.mock.calls.length).toBeGreaterThan(before));
  });

  it('a catalogue loads its first page again', async () => {
    const popular = vi.fn(async () => ({ items: [], hasNext: false }));
    renderWithCore(
      shell(
        <Routes>
          <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
        </Routes>,
      ),
      { path: '/browse/source/70', overrides: { browse: { popular }, sources: { listSources: async () => [sourceInfo({ id: 70 })] } } as never },
    );
    await waitFor(() => expect(popular).toHaveBeenCalledTimes(1));
    pull();
    await waitFor(() => expect(popular).toHaveBeenCalledTimes(2));
  });

  it('the library lists again', async () => {
    const list = vi.fn(async () => [libraryItem()]);
    renderWithCore(shell(<Library />), { overrides: { library: { list }, categories: { list: async () => [category()] }, sources: { list: async () => [pkgRow()], listSources: async () => [] }, settings } as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    const before = list.mock.calls.length;
    pull();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it('history lists again', async () => {
    const list = vi.fn(async () => [historyItem({ readAt: Date.now() })]);
    renderWithCore(shell(<History />), { overrides: { history: { list, remove: async () => undefined, clear: async () => undefined, record: async () => undefined } } as never });
    await screen.findByText('Orbit Garden');
    const before = list.mock.calls.length;
    pull();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it('a short pull refreshes nothing', async () => {
    const list = vi.fn(async () => [historyItem({ readAt: Date.now() })]);
    renderWithCore(shell(<History />), { overrides: { history: { list, remove: async () => undefined, clear: async () => undefined, record: async () => undefined } } as never });
    await screen.findByText('Orbit Garden');
    const before = list.mock.calls.length;
    const root = screen.getByTestId('root');
    fireEvent.touchStart(root, { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchMove(root, { touches: [{ clientX: 0, clientY: 30 }] });
    fireEvent.touchEnd(root);
    await new Promise((r) => setTimeout(r, 50));
    expect(list.mock.calls.length).toBe(before);
  });
});
