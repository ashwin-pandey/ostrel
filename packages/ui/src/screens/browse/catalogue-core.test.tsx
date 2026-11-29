import { act, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScriptedCore, type ScriptedSource } from '../../testing/scripted-core';
import { renderWithCore } from '../../testing/test-utils';
import { SourceCatalogue } from './SourceCatalogue';

// The catalogue on the real Core, counting how often the source is really asked. A 6-series source with 2 titles per
// page has 3 pages; opening Popular must ask for each page at most once, and only as scrolling needs it.
vi.setConfig({ testTimeout: 20_000 });
afterEach(() => vi.unstubAllGlobals());

const PAGE = 2;
const pagedSource = (): ScriptedSource => ({
  id: 1,
  key: 'en',
  name: 'Demo Source',
  lang: 'en',
  script: ({ method, args }) => {
    const page = Number(args[0]);
    const items = Array.from({ length: PAGE }, (_, i) => ({ key: `/s${(page - 1) * PAGE + i + 1}`, title: `Series ${(page - 1) * PAGE + i + 1}` }));
    return method === 'getPopular' || method === 'getLatest' ? { items, hasNext: page < 3 } : { items: [], hasNext: false };
  },
});

/** A device-like IntersectionObserver: it reports the observed element as visible as soon as it observes it. */
class VisibleObserver {
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    queueMicrotask(() => this.cb([{ isIntersecting: true }]));
  }
  unobserve() {}
  disconnect() {}
}

/** Like a real observer while covers load and rows change height: it keeps reporting the sentinel as visible. */
class JitterObserver {
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    this.timer = setInterval(() => this.cb([{ isIntersecting: true }]), 30);
  }
  unobserve() {}
  disconnect() {
    if (this.timer) clearInterval(this.timer);
  }
}

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const popularPages = (calls: { method: string; args: unknown[] }[], method = 'getPopular') => calls.filter((c) => c.method === method).map((c) => c.args[0]);

async function open(tab: 'popular' | 'latest') {
  const env = await createScriptedCore([pagedSource()]);
  renderWithCore(
    <Routes>
      <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
    </Routes>,
    { core: env.core, path: `/browse/source/1?tab=${tab}` },
  );
  return env;
}

describe('SourceCatalogue source calls on the real Core', () => {
  it('online events and the app coming back do not ask the source for the loaded pages again', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const env = await open('popular');
    await screen.findByRole('link', { name: /Series 1/ });
    await act(async () => {
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      }
    });
    await wait(500);
    expect(popularPages(env.calls)).toEqual([1]);
  });

  it('a sentinel that keeps reporting visible still loads each page once', async () => {
    vi.stubGlobal('IntersectionObserver', JitterObserver);
    const env = await open('popular');
    await screen.findByRole('link', { name: /Series 1/ });
    await wait(2000);
    expect(popularPages(env.calls)).toEqual([1, 2, 3]);
  });

  it('Popular with a sentinel that is always visible loads pages 1 to 3 once each and then stops', async () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver);
    const env = await open('popular');
    await screen.findByRole('link', { name: /Series 1/ });
    await wait(1500);
    expect(popularPages(env.calls)).toEqual([1, 2, 3]);
    expect(await screen.findByRole('link', { name: /Series 6/ })).toBeInTheDocument();
  });

  it('Latest does the same with getLatest', async () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver);
    const env = await open('latest');
    await screen.findByRole('link', { name: /Series 1/ });
    await wait(1500);
    expect(popularPages(env.calls, 'getLatest')).toEqual([1, 2, 3]);
    expect(popularPages(env.calls, 'getPopular')).toEqual([]);
  });

  it('without IntersectionObserver only page 1 loads until Load more is pressed', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const env = await open('popular');
    await screen.findByRole('link', { name: /Series 1/ });
    await wait(1000);
    expect(popularPages(env.calls)).toEqual([1]);
  });
});
