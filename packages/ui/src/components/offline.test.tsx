import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { GatewayError, HttpTimeoutError, RepoFetchError, SourceDisabledError, SourceError } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { classifyError } from '../lib/connectivity';
import { Reader } from '../screens/reader/Reader';
import { Library } from '../screens/library/Library';
import { MangaDetail } from '../screens/detail/MangaDetail';
import { SourceCatalogue } from '../screens/browse/SourceCatalogue';
import { category, chapter, fakeConnectivity, libraryItem, manga, pkgRow, renderWithCore, sourceInfo } from '../testing/test-utils';
import { ErrorState } from './ErrorState';
import { OfflineBanner } from './OfflineBanner';

const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const named = (name: string) => Object.assign(new Error('secret https://leak.invalid'), { name });

describe('classifyError', () => {
  it('maps each known error to its class', () => {
    expect(classifyError(named('HttpTimeoutError'))).toBe('timeout');
    expect(classifyError(named('SandboxTimeout'))).toBe('timeout');
    expect(classifyError(named('BlockedAddressError'))).toBe('blocked');
    expect(classifyError(named('SourceResultError'))).toBe('source');
    expect(classifyError(named('SandboxError'))).toBe('source');
    expect(classifyError(named('SandboxMemory'))).toBe('source');
    expect(classifyError(named('Whatever'))).toBe('unknown');
    expect(classifyError('text')).toBe('unknown');
    expect(classifyError(undefined)).toBe('unknown');
  });

  it('uses core\'s typed errors, not only names: gateway refusals, source failures, an unreachable repository', () => {
    expect(classifyError(new GatewayError('DOMAIN', 'x'))).toBe('blocked');
    expect(classifyError(new GatewayError('PERMISSION', 'x'))).toBe('blocked');
    expect(classifyError(new SourceError('x'))).toBe('source');
    expect(classifyError(new SourceDisabledError())).toBe('source');
    expect(classifyError(new RepoFetchError('NETWORK', 'x'))).toBe('offline');
    expect(classifyError(new RepoFetchError('HTTP_STATUS', 'x'))).toBe('unknown');
  });

  it('looks through a wrapped cause: a source error caused by a timeout is a timeout', () => {
    expect(classifyError(new SourceError('x', { cause: new HttpTimeoutError('slow') }))).toBe('timeout');
  });
});

describe('OfflineBanner', () => {
  it('shows while Connectivity reports offline and hides when it returns', async () => {
    const c = fakeConnectivity(false);
    renderWithCore(<OfflineBanner />, { platform: { connectivity: c } });
    expect(await screen.findByRole('status')).toHaveTextContent(/offline/i);
    act(() => c.set(true));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    act(() => c.set(false));
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('shows nothing when there is no connectivity source (always online)', () => {
    renderWithCore(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithCore(<OfflineBanner />, { platform: { connectivity: fakeConnectivity(false) } });
    await screen.findByRole('status');
    expect(await run(container)).toEqual([]);
  });
});

describe('ErrorState', () => {
  const cases: [string, string][] = [
    ['HttpTimeoutError', 'took too long'],
    ['BlockedAddressError', 'blocked'],
    ['SandboxError', 'source had a problem'],
    ['Whatever', 'Something went wrong'],
  ];
  it.each(cases)('says what kind of problem %s is, without the error text, and offers Retry', async (name, text) => {
    const onRetry = vi.fn();
    const { container } = renderWithCore(<ErrorState error={named(name)} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(text, 'i'));
    expect(container.textContent).not.toMatch(/leak\.invalid|secret/);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('while offline any error reads as offline', () => {
    renderWithCore(<ErrorState error={named('Whatever')} onRetry={() => undefined} />, { platform: { connectivity: fakeConnectivity(false) } });
    expect(screen.getByRole('alert')).toHaveTextContent("You're offline");
  });

  it('retries once by itself when the connection comes back', () => {
    const c = fakeConnectivity(false);
    const onRetry = vi.fn();
    renderWithCore(<ErrorState error={named('Whatever')} onRetry={onRetry} />, { platform: { connectivity: c } });
    expect(onRetry).not.toHaveBeenCalled();
    act(() => c.set(true));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('has no axe violations', async () => {
    const { container } = renderWithCore(<ErrorState error={named('HttpTimeoutError')} onRetry={() => undefined} />);
    expect(await run(container)).toEqual([]);
  });
});

describe('screens offline', () => {
  const catalogue = (popular: ReturnType<typeof vi.fn>, c = fakeConnectivity(false)) => {
    const view = renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
      </Routes>,
      { overrides: { browse: { popular }, sources: { listSources: async () => [sourceInfo({ id: 70 })] } } as never, path: '/browse/source/70', platform: { connectivity: c } },
    );
    return { ...view, c };
  };
  const page = { items: [{ ...manga({ id: 5, title: 'Night Tide' }), inLibrary: false }], hasNext: false };

  it('browse shows a retryable error state, not a blank list, when offline', async () => {
    const popular = vi.fn().mockRejectedValueOnce(named('HttpTimeoutError')).mockResolvedValue(page);
    catalogue(popular);
    expect(await screen.findByRole('alert')).toHaveTextContent("You're offline");
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Night Tide')).toBeInTheDocument();
  });

  it('browse loads again by itself after reconnecting', async () => {
    const popular = vi.fn().mockRejectedValueOnce(named('HttpTimeoutError')).mockResolvedValue(page);
    const { c } = catalogue(popular);
    await screen.findByRole('alert');
    act(() => c.set(true));
    expect(await screen.findByText('Night Tide')).toBeInTheDocument();
    expect(popular).toHaveBeenCalledTimes(2);
  });

  it('detail keeps the cached chapter list and explains a failed refresh while offline', async () => {
    const chapters = [chapter({ id: 2, name: 'Chapter 2', position: 0 }), chapter({ id: 1, name: 'Chapter 1', position: 1 })];
    const m = manga({ id: 1, title: 'Orbit Garden' });
    renderWithCore(
      <Routes>
        <Route path="/manga/:mangaId" element={<MangaDetail />} />
      </Routes>,
      {
        overrides: { manga: { get: async () => ({ manga: m, chapters }), refresh: async () => Promise.reject(named('HttpTimeoutError')), url: async () => null }, categories: { list: async () => [] }, sources: { listSources: async () => [] }, chapters: {} } as never,
        path: '/manga/1',
        platform: { connectivity: fakeConnectivity(false) },
      },
    );
    await screen.findByText('2 chapters');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline.*last refresh/i);
    expect(screen.getByText('2 chapters')).toBeInTheDocument();
    expect(document.querySelectorAll('li.crow')).toHaveLength(2);
  });

  it('reader shows Retry on a page that failed offline and loads it after reconnecting', async () => {
    const c = fakeConnectivity(false);
    const load = vi.fn().mockRejectedValueOnce(named('HttpTimeoutError')).mockResolvedValue({ path: '/p/1', mime: 'image/jpeg', size: 1 });
    renderWithCore(<Reader mangaId={1} chapterId={2} />, {
      overrides: {
        images: { load, prefetch: vi.fn() },
        chapters: { pages: async () => [{ url: 'https://example.invalid/p/1' }, { url: 'https://example.invalid/p/2' }], saveProgress: async () => undefined },
        settings: { get: async () => ({ mode: 'paged-ltr', showPageNumber: true, keepAwake: false, cropBorders: false, doubleTapZoom: false }), set: async () => undefined },
        manga: { get: async () => ({ manga: manga({ id: 1, sourceId: 70 }), chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0 })] }), setReadingMode: async () => undefined },
        history: { record: async () => undefined },
      } as never,
      platform: { connectivity: c, fileUrl: (p) => `file://${p}` },
    });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText(/offline/i)).toBeInTheDocument();
    act(() => c.set(true));
    await waitFor(() => expect(document.querySelector('img.reader__img')).toHaveAttribute('src', 'file:///p/1'));
  });

  it('the library works fully offline from the database', async () => {
    const list = vi.fn(async () => [libraryItem({ id: 1, title: 'Orbit Garden', unreadCount: 3 })]);
    renderWithCore(<Library />, {
      overrides: {
        library: { list },
        categories: { list: async () => [category()] },
        sources: { list: async () => [pkgRow()] },
        settings: { get: async (k: string) => (k === 'libraryGridColumns' ? 3 : true), set: async () => undefined, subscribe: () => () => undefined },
        images: { load: async () => Promise.reject(named('HttpTimeoutError')) },
      } as never,
      platform: { connectivity: fakeConnectivity(false) },
    });
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
