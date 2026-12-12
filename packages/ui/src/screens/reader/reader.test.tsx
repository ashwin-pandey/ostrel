import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { Chapter, ReaderDefaults } from '@ostrel/core';
import { describe, expect, it, vi } from 'vitest';
import type { Platform } from '../../platform/Platform';
import { chapter, manga, renderWithCore } from '../../testing/test-utils';
import { DOUBLE_TAP_MS } from './PagedView';
import { Reader } from './Reader';

const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

const DEFAULTS: ReaderDefaults = { mode: 'paged-ltr', showPageNumber: true, keepAwake: false, cropBorders: false, doubleTapZoom: false };
const pagesOf = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://example.invalid/p/${i + 1}` }));
const CHAPTERS: Chapter[] = [chapter({ id: 3, name: 'Chapter 3', position: 0 }), chapter({ id: 2, name: 'Chapter 2', position: 1 }), chapter({ id: 1, name: 'Chapter 1', position: 2 })];

type Opts = { pageCount?: number; chapterId?: number; startPage?: number; chapters?: Chapter[]; defaults?: Partial<ReaderDefaults>; readingMode?: ReaderDefaults['mode'] | null; contentType?: 'manga' | 'novel'; platform?: Partial<Platform>; pagesError?: boolean };

function setup(o: Opts = {}) {
  const defaults = { ...DEFAULTS, ...o.defaults };
  const m = manga({ id: 1, title: 'Orbit Garden', sourceId: 70, readingMode: o.readingMode ?? null, contentType: o.contentType ?? 'manga' });
  const load = vi.fn(async (req: { url: string }) => ({ path: new URL(req.url).pathname, mime: 'image/jpeg' as const, size: 1 }));
  const loadWrapped = load;
  const images = { load: loadWrapped, prefetch: vi.fn(), clear: async () => undefined, usage: async () => ({ bytes: 0, count: 0 }) };
  const chaptersSvc = {
    pages: vi.fn(async () => {
      if (o.pagesError) throw Object.assign(new Error('x'), { name: 'NoPagesError' });
      return pagesOf(o.pageCount ?? 10);
    }),
    saveProgress: vi.fn(async () => undefined),
    url: async () => null,
  };
  const settingsStore = { readerDefaults: defaults } as Record<string, unknown>;
  const settings = {
    get: vi.fn(async (k: string) => settingsStore[k]),
    set: vi.fn(async (k: string, v: unknown) => {
      settingsStore[k] = v;
    }),
    subscribe: () => () => undefined,
  };
  const mangaSvc = { get: vi.fn(async () => ({ manga: m, chapters: o.chapters ?? CHAPTERS })), setReadingMode: vi.fn(async () => undefined), url: async () => null };
  const history = { record: vi.fn(async () => undefined) };
  const created = new Set<string>();
  const released = new Set<string>();
  const platform: Partial<Platform> = {
    fileUrl: (p) => {
      created.add(`file://${p}`);
      return `file://${p}`;
    },
    releaseFileUrl: (u) => void released.add(u),
    keepAwake: vi.fn(async () => undefined),
    ...o.platform,
  };
  const view = renderWithCore(<Reader mangaId={1} chapterId={o.chapterId ?? 2} {...(o.startPage !== undefined ? { startPage: o.startPage } : {})} />, {
    overrides: { images, chapters: chaptersSvc, settings, manga: mangaSvc, history } as never,
    platform,
  });
  return { ...view, images, chaptersSvc, settings, mangaSvc, history, created, released, platform };
}

const pageImgs = (c: ParentNode = document) => Array.from(c.querySelectorAll('img.reader__img'));
const zone = (name: 'left' | 'center' | 'right') => document.querySelector(`[data-zone="${name}"]`) as HTMLElement;
const ready = async () => {
  await waitFor(() => expect(document.querySelector('[data-zone]') ?? document.querySelector('[data-mode="webtoon"]')).not.toBeNull());
};
const showControls = async () => {
  await ready();
  await userEvent.click(zone('center'));
};
const webtoonRoot = async () => {
  await waitFor(() => expect(document.querySelector('[data-mode="webtoon"]')).not.toBeNull());
  return document.querySelector('[data-mode="webtoon"]') as HTMLElement;
};

describe('Reader: paged', () => {
  it('shows one page and prefetches the next two', async () => {
    const { images } = setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/1');
    await waitFor(() => expect(images.prefetch).toHaveBeenCalledWith([expect.objectContaining({ sourceId: 70, url: 'https://example.invalid/p/2' }), expect.objectContaining({ url: 'https://example.invalid/p/3' })]));
  });

  it('starts on the page given, else on the saved page of an unfinished chapter, else on the first', async () => {
    const a = setup({ startPage: 4 });
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/5'));
    a.unmount();
    const b = setup({ chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0, lastPageRead: 6 })] });
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/7'));
    b.unmount();
    setup({ chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0, lastPageRead: 6, read: true })] });
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/1'));
  });

  it('left and right edge taps turn the page and the centre toggles the controls (left to right)', async () => {
    setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/2'));
    await userEvent.click(zone('left'));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/1'));
    expect(screen.queryByRole('toolbar', { name: 'Reader controls' })).toBeNull();
    await showControls();
    expect(screen.getByRole('toolbar', { name: 'Reader controls' })).toBeInTheDocument();
    await showControls();
    expect(screen.queryByRole('toolbar', { name: 'Reader controls' })).toBeNull();
  });

  it('right to left swaps the sides', async () => {
    setup({ defaults: { mode: 'paged-rtl' }, startPage: 3 });
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/4'));
    await userEvent.click(zone('left'));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/5'));
    await userEvent.click(zone('right'));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/4'));
  });

  it('arrow keys turn the page', async () => {
    setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/2'));
  });

  it('shows Retry for a failing page and reloads it when Retry is pressed', async () => {
    const { images } = setup();
    images.load.mockReset();
    images.load.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ path: '/p/1', mime: 'image/jpeg', size: 1 });
    // trigger a fresh load by moving away and back
    await userEvent.click(zone('right'));
    await userEvent.click(zone('left'));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await userEvent.click(retry);
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/1'));
  });

  it('Retry asks core for a fresh fetch, so it never rejoins one that is stuck, and a first load does not', async () => {
    const { images } = setup();
    images.load.mockReset();
    images.load.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ path: '/p/1', mime: 'image/jpeg', size: 1 });
    await userEvent.click(zone('right'));
    await userEvent.click(zone('left'));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/1'));
    const requests = images.load.mock.calls.map((c) => c[0] as { fresh?: boolean });
    expect(requests[0]?.fresh).toBeUndefined();
    expect(requests.at(-1)?.fresh).toBe(true);
  });

  it('releases every URL the platform created when the reader closes', async () => {
    const { created, released, unmount } = setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/2'));
    unmount();
    expect(created.size).toBeGreaterThan(0);
    expect([...created].every((u) => released.has(u))).toBe(true);
  });
});

describe('Reader: progress and history', () => {
  it('saves progress one second after the last page change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { chaptersSvc } = setup();
      await waitFor(() => expect(pageImgs()).toHaveLength(1));
      fireEvent.click(zone('right'));
      fireEvent.click(zone('right'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(900);
      });
      expect(chaptersSvc.saveProgress).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(chaptersSvc.saveProgress).toHaveBeenCalledTimes(1);
      expect(chaptersSvc.saveProgress).toHaveBeenCalledWith(2, 2, 10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves immediately when the app goes to the background', async () => {
    const { chaptersSvc, history } = setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(chaptersSvc.saveProgress).toHaveBeenCalledWith(2, 1, 10);
    expect(history.record).toHaveBeenCalledWith(2, expect.any(Number));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('saves the last page on close and records the reading time', async () => {
    const { chaptersSvc, history, unmount } = setup();
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    unmount();
    expect(chaptersSvc.saveProgress).toHaveBeenCalledWith(2, 1, 10);
    expect(history.record).toHaveBeenCalledWith(2, expect.any(Number));
  });

  it('a chapter with one page is saved as read on open', async () => {
    const { chaptersSvc } = setup({ pageCount: 1 });
    await waitFor(() => expect(chaptersSvc.saveProgress).toHaveBeenCalledWith(2, 0, 1));
  });
});

describe('Reader: chapter end', () => {
  it('the next tap on the last page shows the transition with the next chapter', async () => {
    setup({ pageCount: 3, startPage: 2 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    const card = await screen.findByRole('region', { name: 'End of chapter' });
    expect(within(card).getByText('Finished')).toBeInTheDocument();
    expect(within(card).getByText('Chapter 2')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Next.*Chapter 3/ })).toHaveAttribute('href', '/manga/1/read/3');
  });

  it('says there is no next chapter on the newest chapter', async () => {
    setup({ chapterId: 3, pageCount: 2, startPage: 1 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    const card = await screen.findByRole('region', { name: 'End of chapter' });
    expect(within(card).getByText('No next chapter')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Back to series' })).toHaveAttribute('href', '/manga/1');
  });

  it('Back to the last page closes the transition', async () => {
    setup({ pageCount: 2, startPage: 1 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to the last page' }));
    expect(screen.queryByRole('region', { name: 'End of chapter' })).toBeNull();
  });

  it('shows a downloaded marker for a next chapter that is downloaded', async () => {
    setup({ pageCount: 2, startPage: 1, chapters: [chapter({ id: 3, name: 'Chapter 3', position: 0, downloaded: true }), chapter({ id: 2, name: 'Chapter 2', position: 1 })] });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await userEvent.click(zone('right'));
    expect(within(await screen.findByRole('region', { name: 'End of chapter' })).getByText('Downloaded')).toBeInTheDocument();
  });
});

describe('Reader: controls and settings', () => {
  it('shows the chapter and series, a page slider and the page count', async () => {
    setup({ startPage: 3 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await showControls();
    const bar = screen.getByRole('toolbar', { name: 'Reader controls' });
    expect(within(bar).getByText('Chapter 2')).toBeInTheDocument();
    expect(within(bar).getByText('Orbit Garden')).toBeInTheDocument();
    expect(within(bar).getByText('4 / 10')).toBeInTheDocument();
    const slider = within(bar).getByRole('slider', { name: 'Page' });
    expect(slider).toHaveValue('4');
    fireEvent.change(slider, { target: { value: '9' } });
    await waitFor(() => expect(pageImgs()[0]).toHaveAttribute('src', 'file:///p/9'));
  });

  it('the chapter buttons go to the neighbouring chapters', async () => {
    setup();
    await showControls();
    expect(screen.getByRole('link', { name: 'Next chapter' })).toHaveAttribute('href', '/manga/1/read/3');
    expect(screen.getByRole('link', { name: 'Previous chapter' })).toHaveAttribute('href', '/manga/1/read/1');
  });

  it('the page number shows small while the controls are hidden, and the setting hides it', async () => {
    const a = setup();
    expect(await screen.findByText('1 / 10')).toBeInTheDocument();
    a.unmount();
    setup({ defaults: { showPageNumber: false } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    expect(screen.queryByText('1 / 10')).toBeNull();
  });

  it('a picked mode becomes the default for every series (see reading-mode.test.tsx for the real-core cases)', async () => {
    const a = setup();
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Reader' });
    expect(within(dialog).getByRole('button', { name: 'Left to right' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Right to left' }));
    await waitFor(() => expect(a.settings.set).toHaveBeenCalledWith('readerDefaults', { ...DEFAULTS, mode: 'paged-rtl' }));
    expect(a.mangaSvc.setReadingMode).not.toHaveBeenCalled(); // this series had no override of its own to clear
    expect(within(dialog).getByRole('button', { name: 'Right to left' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('with Use for all series off, the pick is only this series\' own mode, restored on the next open', async () => {
    const a = setup();
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Reader' });
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Use for all series' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Right to left' }));
    await waitFor(() => expect(a.mangaSvc.setReadingMode).toHaveBeenCalledWith(1, 'paged-rtl'));
    expect(a.settings.set).not.toHaveBeenCalled();
    a.unmount();
    setup({ readingMode: 'webtoon' });
    await waitFor(() => expect(document.querySelector('[data-mode="webtoon"]')).not.toBeNull());
  });

  it('display toggles persist into the reader defaults', async () => {
    const { settings, platform } = setup();
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Reader' });
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Show page number' }));
    await waitFor(() => expect(settings.set).toHaveBeenLastCalledWith('readerDefaults', { ...DEFAULTS, showPageNumber: false }));
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Keep screen on' }));
    await waitFor(() => expect(settings.set).toHaveBeenLastCalledWith('readerDefaults', { ...DEFAULTS, showPageNumber: false, keepAwake: true }));
    await waitFor(() => expect(platform.keepAwake).toHaveBeenLastCalledWith(true));
    await userEvent.click(within(dialog).getByRole('switch', { name: /Crop borders/ }));
    await waitFor(() => expect(settings.set).toHaveBeenLastCalledWith('readerDefaults', { ...DEFAULTS, showPageNumber: false, keepAwake: true, cropBorders: true }));
  });

  it('keeps the screen on when the setting is on and lets go on close', async () => {
    const { platform, unmount } = setup({ defaults: { keepAwake: true } });
    await waitFor(() => expect(platform.keepAwake).toHaveBeenCalledWith(true));
    unmount();
    expect(platform.keepAwake).toHaveBeenLastCalledWith(false);
  });
});

describe('Reader: webtoon', () => {
  const PAGE_H = 390 * 1.5;
  const scrollTo = (el: HTMLElement, top: number) => {
    Object.defineProperty(el, 'scrollTop', { value: top, configurable: true });
    fireEvent.scroll(el);
  };

  it('keeps at most five page images mounted after scrolling 50 pages, and none pile up when scrolling on', async () => {
    setup({ defaults: { mode: 'webtoon' }, pageCount: 200 });
    await waitFor(() => expect(pageImgs().length).toBeGreaterThan(0));
    const scroller = await webtoonRoot();
    for (const page of [10, 30, 50, 120, 199, 50, 0]) {
      scrollTo(scroller, page * PAGE_H);
      await waitFor(() => expect(screen.getByText(`${page + 1} / 200`)).toBeInTheDocument());
      await waitFor(() => expect(pageImgs().length).toBeGreaterThan(0));
      expect(pageImgs().length).toBeLessThanOrEqual(5);
    }
  });

  it('shows the end card after the last page', async () => {
    setup({ defaults: { mode: 'webtoon' }, pageCount: 3 });
    const card = await screen.findByRole('region', { name: 'End of chapter' });
    expect(within(card).getByRole('link', { name: /Next.*Chapter 3/ })).toBeInTheDocument();
  });

  it('a tap toggles the controls', async () => {
    setup({ defaults: { mode: 'webtoon' } });
    const scroller = await webtoonRoot();
    await userEvent.click(scroller);
    expect(screen.getByRole('toolbar', { name: 'Reader controls' })).toBeInTheDocument();
  });

  it('reaching the bottom counts as the last page', async () => {
    const { chaptersSvc } = setup({ defaults: { mode: 'webtoon' }, pageCount: 5 });
    const scroller = await webtoonRoot();
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true });
    scrollTo(scroller, 4200);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(chaptersSvc.saveProgress).toHaveBeenCalledWith(2, 4, 5);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
});

describe('Reader: states', () => {
  it('a chapter that cannot be loaded shows a retryable error', async () => {
    setup({ pagesError: true });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to series' })).toHaveAttribute('href', '/manga/1');
  });

  it('a novel chapter is not opened here', async () => {
    setup({ contentType: 'novel' });
    expect(await screen.findByText('Novels open in the novel reader')).toBeInTheDocument();
  });

  it('has no axe violations with the controls, the settings and the end card', async () => {
    const { container } = setup({ pageCount: 2, startPage: 0 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await showControls();
    expect(await run(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    expect(await run(document.body)).toEqual([]);
    await userEvent.keyboard('{Escape}');
    await showControls();
    await userEvent.click(zone('right'));
    await userEvent.click(zone('right'));
    await screen.findByRole('region', { name: 'End of chapter' });
    expect(await run(container)).toEqual([]);
  });
});

/** A page whose blank margins are 10 % left and right and 5 % top and bottom (white around dark), at any size. */
function borderedSample(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = x >= Math.round(w * 0.1) && x < Math.round(w * 0.9) && y >= Math.round(h * 0.05) && y < Math.round(h * 0.95);
      data.set(dark ? [20, 20, 20, 255] : [255, 255, 255, 255], (y * w + x) * 4);
    }
  }
  return data;
}

/** Makes `canvas.getContext('2d')` hand out pixels made by `make` for the size the code asks for (jsdom has no canvas). */
function fakeCanvas(make: ((w: number, h: number) => Uint8ClampedArray) | null) {
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
    make ? { drawImage: vi.fn(), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: make(w, h) }) } : null) as never);
}

/** jsdom never decodes images: give the element a natural size and fire its load event. */
const loadImage = (img: Element, w = 1000, h = 1500) => {
  Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true });
  fireEvent.load(img);
};

describe('Reader: crop borders', () => {
  it('with the setting off the page is shown untouched and the canvas is never used', async () => {
    const canvas = fakeCanvas(borderedSample);
    setup({ defaults: { cropBorders: false } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    loadImage(pageImgs()[0]!);
    expect(document.querySelector('[data-cropped]')).toBeNull();
    expect(pageImgs()[0]).not.toHaveAttribute('style');
    expect(canvas).not.toHaveBeenCalled();
    canvas.mockRestore();
  });

  it('with the setting on, a bordered page is cut to its content: the image is enlarged and offset inside a clipping box', async () => {
    const canvas = fakeCanvas(borderedSample);
    setup({ defaults: { cropBorders: true } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    loadImage(pageImgs()[0]!);
    await waitFor(() => expect(document.querySelector('.reader__crop--all')).not.toBeNull());
    const img = pageImgs()[0] as HTMLImageElement;
    // 10 % left and right: the image is drawn 1 / 0.8 = 125 % wide and pulled left by 0.1 / 0.8 = 12.5 %; 5 % top and bottom: 111.11 % high, up 5.56 %
    // (the scan works on a ~128 px copy, so the margins are found to about a pixel of that: allow a little slack)
    const within = (value: string, expected: number, slack: number) => expect(Math.abs(parseFloat(value) - expected)).toBeLessThan(slack);
    within(img.style.width, 125, 3);
    within(img.style.left, -12.5, 1.5);
    within(img.style.height, 100 / 0.9, 3);
    within(img.style.top, (-0.05 / 0.9) * 100, 1.5);
    const box = document.querySelector('.reader__crop--all') as HTMLElement;
    expect(Math.abs(parseFloat(box.style.getPropertyValue('--crop-ar')) - (1000 * 0.8) / (1500 * 0.9))).toBeLessThan(0.05); // the cropped page's width over height
    expect((img as HTMLImageElement).alt).toBe('Page 1'); // still the same labelled image
    canvas.mockRestore();
  });

  it('turning the setting off puts the page back without reloading it', async () => {
    const canvas = fakeCanvas(borderedSample);
    const view = setup({ defaults: { cropBorders: true } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    loadImage(pageImgs()[0]!);
    await waitFor(() => expect(document.querySelector('[data-cropped="true"]')).not.toBeNull());
    const before = pageImgs()[0];
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    await userEvent.click(screen.getByRole('switch', { name: 'Crop borders' }));
    await waitFor(() => expect(document.querySelector('[data-cropped="true"]')).toBeNull());
    expect(pageImgs()[0]).toBe(before); // the same element: no flash, no second load
    expect(view.settings.set).toHaveBeenCalledWith('readerDefaults', expect.objectContaining({ cropBorders: false }));
    canvas.mockRestore();
  });

  it('a page with no margins, or an image the canvas cannot read, is left as it is', async () => {
    const canvas = fakeCanvas((w, h) => new Uint8ClampedArray(w * h * 4).fill(30));
    setup({ defaults: { cropBorders: true } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    loadImage(pageImgs()[0]!);
    expect(document.querySelector('[data-cropped]')).toBeNull();
    canvas.mockRestore();
    document.body.innerHTML = '';
    const none = fakeCanvas(null);
    setup({ defaults: { cropBorders: true } });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    loadImage(pageImgs()[0]!);
    expect(document.querySelector('[data-cropped]')).toBeNull();
    none.mockRestore();
  });

  it('webtoon crops the sides only and reports the cropped ratio, so the slot keeps the page proportions', async () => {
    const canvas = fakeCanvas(borderedSample);
    setup({ defaults: { cropBorders: true, mode: 'webtoon' }, readingMode: 'webtoon', pageCount: 3 });
    await webtoonRoot();
    await waitFor(() => expect(pageImgs().length).toBeGreaterThan(0));
    loadImage(pageImgs()[0]!);
    await waitFor(() => expect(document.querySelector('.reader__crop--sides')).not.toBeNull());
    const img = pageImgs()[0] as HTMLElement;
    expect(Math.abs(parseFloat(img.style.width) - 125)).toBeLessThan(3);
    expect(Math.abs(parseFloat(img.style.marginLeft) + 12.5)).toBeLessThan(1.5);
    expect(img.style.height).toBe(''); // top and bottom are not cut in webtoon
    expect(img.style.top).toBe('');
    // 1000 x 1500 page, about 10 % cut from each side: the slot's height-to-width ratio is about 1500 / 800 = 1.875 (not the 1.5 of the whole page)
    const slot = document.querySelector('.reader__slot[data-page="0"]') as HTMLElement;
    await waitFor(() => expect(Math.abs(parseFloat(slot.style.aspectRatio.split('/')[1] ?? '0') - 1.875)).toBeLessThan(0.1));
    canvas.mockRestore();
  });

  it('the hint that cropping has no effect is gone from the settings sheet', async () => {
    setup();
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    expect(screen.queryByText(/no effect yet/i)).toBeNull();
    expect(screen.getByText('Cuts blank margins off each page')).toBeInTheDocument();
  });
});

describe('Reader: zoom with double tap', () => {
  const counter = () => screen.queryByText(/^\d+ \/ \d+$/);
  const page = () => document.querySelector('.reader__page') as HTMLElement;
  const paged = () => document.querySelector('.reader__paged') as HTMLElement;
  const tap = (z: 'left' | 'center' | 'right', at = { x: 200, y: 300 }, detail = 1) => fireEvent.click(zone(z), { detail, clientX: at.x, clientY: at.y });
  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const currentPage = () => Number(/^(\d+)/.exec(document.querySelector('.reader__counter')?.textContent ?? '')?.[1] ?? 0);

  /** Loads a paged reader, waits for page 1, then switches to fake time so taps and their waits are exact. */
  async function ready(doubleTapZoom: boolean) {
    const view = setup({ defaults: { doubleTapZoom }, pageCount: 6, startPage: 0 });
    await waitFor(() => expect(pageImgs()).toHaveLength(1));
    await waitFor(() => expect(currentPage()).toBe(1));
    vi.useFakeTimers();
    return view;
  }
  const done = () => vi.useRealTimers();

  it('with the setting off a single tap turns the page at once, with no waiting', async () => {
    await ready(false);
    tap('right');
    expect(currentPage()).toBe(2); // no timer needed
    done();
  });

  it('with the setting on a single tap waits one double-tap window, then acts', async () => {
    await ready(true);
    tap('right');
    expect(currentPage()).toBe(1);
    advance(DOUBLE_TAP_MS - 1);
    expect(currentPage()).toBe(1);
    advance(2);
    expect(currentPage()).toBe(2);
    done();
  });

  it('two quick taps in one place zoom the page in around the tap, and turn nothing', async () => {
    await ready(true);
    tap('right', { x: 300, y: 200 });
    advance(100);
    tap('right', { x: 304, y: 203 });
    advance(1000);
    expect(paged()).toHaveAttribute('data-zoomed', 'true');
    expect(page().style.transform).toMatch(/scale\(2\.5\)/);
    expect(currentPage()).toBe(1);
    done();
  });

  it('a second double tap zooms back out', async () => {
    await ready(true);
    tap('center');
    advance(50);
    tap('center');
    expect(paged()).toHaveAttribute('data-zoomed', 'true');
    advance(500);
    tap('left');
    advance(50);
    tap('left');
    expect(paged()).not.toHaveAttribute('data-zoomed');
    expect(page().style.transform).toBe('');
    advance(1000);
    expect(currentPage()).toBe(1);
    done();
  });

  it('a slow second tap is two single taps, not a double tap', async () => {
    await ready(true);
    tap('right');
    advance(DOUBLE_TAP_MS + 20);
    expect(currentPage()).toBe(2);
    tap('right');
    advance(DOUBLE_TAP_MS + 20);
    expect(currentPage()).toBe(3);
    expect(paged()).not.toHaveAttribute('data-zoomed');
    done();
  });

  it('two taps far apart are not a double tap', async () => {
    await ready(true);
    tap('right', { x: 350, y: 100 });
    advance(100);
    tap('right', { x: 350, y: 400 });
    advance(DOUBLE_TAP_MS + 20);
    expect(paged()).not.toHaveAttribute('data-zoomed');
    expect(currentPage()).toBe(2); // the second tap's action ran once; the first was replaced by it
    done();
  });

  it('while zoomed a single tap does nothing, and neither does a swipe', async () => {
    await ready(true);
    tap('center');
    advance(50);
    tap('center');
    advance(500);
    tap('right');
    advance(1000);
    expect(currentPage()).toBe(1);
    fireEvent.pointerDown(paged(), { clientX: 300, clientY: 300 });
    fireEvent.pointerUp(paged(), { clientX: 100, clientY: 300 });
    expect(currentPage()).toBe(1);
    done();
  });

  it('dragging a zoomed page pans it, never past the edges', async () => {
    await ready(true);
    tap('center', { x: 195, y: 350 });
    advance(50);
    tap('center', { x: 195, y: 350 });
    const before = page().style.transform;
    fireEvent.pointerDown(paged(), { clientX: 200, clientY: 300 });
    fireEvent.pointerMove(paged(), { clientX: 170, clientY: 300 });
    fireEvent.pointerMove(paged(), { clientX: 140, clientY: 300 });
    fireEvent.pointerUp(paged(), { clientX: 140, clientY: 300 });
    expect(page().style.transform).not.toBe(before);
    // a huge drag is held at the edge: the translation cannot exceed (zoom - 1) / 2 of the screen (390 px wide in jsdom)
    fireEvent.pointerDown(paged(), { clientX: 200, clientY: 300 });
    fireEvent.pointerMove(paged(), { clientX: 5000, clientY: 300 });
    fireEvent.pointerUp(paged(), { clientX: 5000, clientY: 300 });
    const x = parseFloat(/translate\((-?[\d.]+)px/.exec(page().style.transform)?.[1] ?? '0');
    expect(x).toBeCloseTo(((2.5 - 1) * 390) / 2, 0);
    // the click that ends a drag is not a tap
    tap('right');
    advance(1000);
    expect(currentPage()).toBe(1);
    done();
  });

  it('turning the page by keyboard resets the zoom', async () => {
    await ready(true);
    tap('center');
    advance(50);
    tap('center');
    expect(paged()).toHaveAttribute('data-zoomed', 'true');
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(currentPage()).toBe(2);
    expect(paged()).not.toHaveAttribute('data-zoomed');
    done();
  });

  it('a click from a keyboard or a screen reader (detail 0) acts at once even with the setting on', async () => {
    await ready(true);
    tap('right', { x: 0, y: 0 }, 0);
    expect(currentPage()).toBe(2);
    done();
  });

  it('the centre tap that shows the controls also waits when the setting is on', async () => {
    await ready(true);
    tap('center');
    expect(counter()).not.toBeNull(); // the page counter is still showing: controls are not up yet
    advance(DOUBLE_TAP_MS + 10);
    expect(screen.getByRole('button', { name: 'Reader settings' })).toBeInTheDocument();
    done();
  });

  it('turning the setting off while zoomed puts the page back', async () => {
    const view = await ready(true);
    tap('center');
    advance(50);
    tap('center');
    expect(paged()).toHaveAttribute('data-zoomed', 'true');
    done();
    // open settings (centre tap, real time) and switch the toggle off
    fireEvent.click(zone('center'), { detail: 0 });
    await userEvent.click(await screen.findByRole('button', { name: 'Reader settings' }));
    await userEvent.click(screen.getByRole('switch', { name: 'Zoom with double tap' }));
    await waitFor(() => expect(paged()).not.toHaveAttribute('data-zoomed'));
    expect(view.settings.set).toHaveBeenCalledWith('readerDefaults', expect.objectContaining({ doubleTapZoom: false }));
  });

  it('webtoon has no double-tap zoom: taps toggle the controls at once', async () => {
    setup({ defaults: { mode: 'webtoon', doubleTapZoom: true }, readingMode: 'webtoon', pageCount: 3 });
    const root = await webtoonRoot();
    fireEvent.click(root, { detail: 1 });
    expect(await screen.findByRole('button', { name: 'Reader settings' })).toBeInTheDocument();
  });

  it('the settings sheet has the toggle, off by default for the reader tests, and saves a change', async () => {
    const view = setup({ defaults: { doubleTapZoom: false } });
    await showControls();
    await userEvent.click(screen.getByRole('button', { name: 'Reader settings' }));
    const sw = screen.getByRole('switch', { name: 'Zoom with double tap' });
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(view.settings.set).toHaveBeenCalledWith('readerDefaults', expect.objectContaining({ doubleTapZoom: true }));
  });
});
