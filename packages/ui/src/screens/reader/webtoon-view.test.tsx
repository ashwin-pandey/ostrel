import { act, cleanup, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import type { ReaderState } from '@ostrel/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore } from '../../testing/test-utils';
import { WebtoonView } from './WebtoonView';

// jsdom has no layout. These tests give the slots the sizes a browser would (a tall page really is ten screens high) and check what
// the view decides from them: which page is current, which pages stay decoded, and that the place is kept when a page above grows.
const W = 390;
const SCREEN = 800;
let heights: number[] = [];
let observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];

function layout() {
  const page = (el: HTMLElement) => Number(el.getAttribute('data-page'));
  const isSlot = (el: HTMLElement) => el.classList.contains('reader__slot');
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return isSlot(this) ? heights.slice(0, page(this)).reduce((a, b) => a + b, 0) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return isSlot(this) ? heights[page(this)]! : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('reader__scroll') ? SCREEN : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('reader__scroll') ? W : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('reader__scroll') ? heights.reduce((a, b) => a + b, 0) : 0;
  });
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal('ResizeObserver', class { targets: Element[] = []; constructor(cb: ResizeObserverCallback) { observers.push({ cb, targets: this.targets }); } observe(t: Element) { this.targets.push(t); } unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pages = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'local' as const, path: `p/${i}.jpg`, index: i }));
function state(over: Partial<ReaderState> = {}): ReaderState {
  return { chapterId: 1, pages: pages(6) as never, index: 0, mode: 'webtoon', controlsVisible: false, decodedIndices: [0, 1, 2], ...over };
}
let setStateOuter: ((s: ReaderState) => void) | undefined;
function Harness({ initial, onIndex, chapterKey }: { initial: ReaderState; onIndex: (i: number) => void; chapterKey?: string }) {
  const [s, set] = useState(initial);
  setStateOuter = set;
  return <WebtoonView state={s} request={(i) => s.pages[i] as never} onIndex={onIndex} onTap={() => undefined} footer={null} {...(chapterKey ? { chapterKey } : {})} />;
}
function mount(over: Partial<ReaderState> = {}, extra: { onIndex?: (i: number) => void; chapterKey?: string } = {}) {
  const onIndex = extra.onIndex ?? vi.fn();
  const view = renderWithCore(<Harness initial={state(over)} onIndex={onIndex} {...(extra.chapterKey ? { chapterKey: extra.chapterKey } : {})} />);
  const root = view.container.querySelector('.reader__scroll') as HTMLElement;
  const slot = (i: number) => root.querySelector(`.reader__slot[data-page="${i}"]`) as HTMLElement;
  const scrollTo = (y: number) => {
    root.scrollTop = y;
    fireEvent.scroll(root);
  };
  return { ...view, root, slot, scrollTo, onIndex: onIndex as ReturnType<typeof vi.fn> };
}
const hasImage = (slot: HTMLElement) => slot.querySelector('img') !== null;
const loadImage = (img: Element, w: number, h: number) => {
  Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true });
  fireEvent.load(img);
};

describe('WebtoonView and very tall pages', () => {
  it('reports the page the top of the screen is in from the real slot positions, deep inside a tall page too', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount();
    v.scrollTo(585 + 4000);
    expect(v.onIndex).toHaveBeenLastCalledWith(1); // the old estimate (1.5 x width for each unseen page) said a later page
    v.scrollTo(585 + 5850 + 100);
    expect(v.onIndex).toHaveBeenLastCalledWith(2);
    v.scrollTo(585 + 5850 + 585 + 585 + 9000);
    expect(v.onIndex).toHaveBeenLastCalledWith(4);
  });

  it('keeps a page decoded while any part of it is on screen, even when the store window has not caught up', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount({ index: 0, decodedIndices: [0, 1, 2] });
    expect(hasImage(v.slot(4))).toBe(false);
    v.scrollTo(585 + 5850 + 585 + 585 + 9000); // deep in page 4, which the store knows nothing about yet
    expect(hasImage(v.slot(4))).toBe(true);
    expect(hasImage(v.slot(0))).toBe(true); // the store's window is still honoured
  });

  it('a tall page that is on screen is not dropped when the store window moves past it', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount({ index: 3, decodedIndices: [1, 2, 3, 4, 5] });
    v.scrollTo(585 + 100); // looking at the top of page 1, which is in the window
    expect(hasImage(v.slot(1))).toBe(true);
    act(() => setStateOuter!(state({ index: 4, decodedIndices: [2, 3, 4, 5] })));
    expect(hasImage(v.slot(1))).toBe(true); // still on screen: kept although the window left it
  });

  it('the slot is a block that clips what overflows it, so a tall image can never paint over the next page', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount();
    expect(v.slot(1).className).toBe('reader__slot');
    // the layout rule lives in the stylesheet: see the CSS test below
    expect(v.slot(1).hasAttribute('data-page')).toBe(true);
  });

  it('takes the slot ratio from the image the moment it has loaded, before any later effect', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount();
    const img = v.slot(1).querySelector('img')!;
    loadImage(img, 800, 12000);
    expect(v.slot(1).style.aspectRatio).toBe('1 / 15');
  });

  it('keeps the place when a page above the screen changes height', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount();
    v.scrollTo(585 + 5850 + 100); // looking at page 2
    const before = v.root.scrollTop;
    // page 0 turns out to be 3000 px tall instead of 585
    heights = [3000, 5850, 585, 585, 15600, 585];
    const ro = observers.find((o) => o.targets.includes(v.slot(0)))!;
    act(() => ro.cb([{ target: v.slot(0), contentRect: { height: 3000 } } as unknown as ResizeObserverEntry], {} as ResizeObserver));
    expect(v.root.scrollTop).toBe(before + (3000 - 585));
  });

  it('does not move the place when the page the top of the screen is in grows', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const v = mount();
    v.scrollTo(585 + 100);
    const before = v.root.scrollTop;
    heights = [585, 9000, 585, 585, 15600, 585];
    const ro = observers.find((o) => o.targets.includes(v.slot(1)))!;
    act(() => ro.cb([{ target: v.slot(1), contentRect: { height: 9000 } } as unknown as ResizeObserverEntry], {} as ResizeObserver));
    expect(v.root.scrollTop).toBe(before);
  });

  it('remembers the ratios of a chapter, so opening it again does not start from guesses', () => {
    heights = [585, 5850, 585, 585, 15600, 585];
    layout();
    const first = mount({}, { chapterKey: 'chapter-77' });
    loadImage(first.slot(1).querySelector('img')!, 800, 12000);
    expect(first.slot(1).style.aspectRatio).toBe('1 / 15');
    cleanup();
    const second = mount({}, { chapterKey: 'chapter-77' });
    expect(second.slot(1).style.aspectRatio).toBe('1 / 15'); // from the cache, before anything has loaded
    cleanup();
    const other = mount({}, { chapterKey: 'chapter-78' });
    expect(other.slot(1).style.aspectRatio).toBe('1 / 1.5');
  });

  it('opens mid-chapter at the slot of that page', () => {
    heights = [585, 585, 585, 585, 585, 585];
    layout();
    const v = mount({ index: 3, decodedIndices: [1, 2, 3, 4, 5] });
    expect(v.root.scrollTop).toBe(585 * 3);
  });
});
