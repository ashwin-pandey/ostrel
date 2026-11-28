import type { Page, ReadingMode } from '@ostrel/shared';
import { describe, expect, it, vi } from 'vitest';
import { createReaderStore, tapAction } from './reader-store';

const pages = (n: number): Page[] => Array.from({ length: n }, (_, i) => ({ url: `https://img.example.invalid/${i}.jpg` }));

function make(over: { n?: number; startIndex?: number; mode?: ReadingMode; windowSize?: number } = {}) {
  return createReaderStore({
    pages: pages(over.n ?? 10),
    chapterId: 7,
    startIndex: over.startIndex ?? 0,
    mode: over.mode ?? 'paged-ltr',
    windowSize: over.windowSize,
  });
}

describe('ReaderStore navigation', () => {
  it('starts at the given index with controls hidden', () => {
    const s = make({ startIndex: 3 });
    expect(s.getState()).toMatchObject({ chapterId: 7, index: 3, mode: 'paged-ltr', controlsVisible: false });
  });

  it('next at the last page returns chapter-end and does not move', () => {
    const s = make({ n: 3, startIndex: 2 });
    expect(s.next()).toBe('chapter-end');
    expect(s.getState().index).toBe(2);
  });

  it('next moves forward and reports moved', () => {
    const s = make({ n: 3 });
    expect(s.next()).toBe('moved');
    expect(s.getState().index).toBe(1);
  });

  it('prev at index 0 returns chapter-start', () => {
    const s = make();
    expect(s.prev()).toBe('chapter-start');
    expect(s.getState().index).toBe(0);
  });

  it('prev moves back and reports moved', () => {
    const s = make({ startIndex: 4 });
    expect(s.prev()).toBe('moved');
    expect(s.getState().index).toBe(3);
  });

  it('goto clamps out-of-range indices', () => {
    const s = make({ n: 5 });
    s.goto(99);
    expect(s.getState().index).toBe(4);
    s.goto(-3);
    expect(s.getState().index).toBe(0);
  });

  it('clamps an out-of-range start index', () => {
    expect(make({ n: 5, startIndex: 50 }).getState().index).toBe(4);
    expect(make({ n: 5, startIndex: -1 }).getState().index).toBe(0);
  });

  it('an empty chapter has index 0, an empty window and both ends reported', () => {
    const s = make({ n: 0 });
    expect(s.getState()).toMatchObject({ index: 0, decodedIndices: [] });
    expect(s.next()).toBe('chapter-end');
    expect(s.prev()).toBe('chapter-start');
  });
});

describe('ReaderStore window', () => {
  it('holds at most windowSize indices centered on index', () => {
    const s = make({ n: 50, startIndex: 20 });
    expect(s.getState().decodedIndices).toEqual([18, 19, 20, 21, 22]);
  });

  it('defaults to 5 and honors a custom windowSize', () => {
    expect(make({ n: 50, startIndex: 20 }).getState().decodedIndices).toHaveLength(5);
    expect(make({ n: 50, startIndex: 20, windowSize: 3 }).getState().decodedIndices).toEqual([19, 20, 21]);
  });

  it('clamps at the ends instead of going out of range', () => {
    expect(make({ n: 50, startIndex: 0 }).getState().decodedIndices).toEqual([0, 1, 2]);
    expect(make({ n: 50, startIndex: 49 }).getState().decodedIndices).toEqual([47, 48, 49]);
    expect(make({ n: 2, startIndex: 0 }).getState().decodedIndices).toEqual([0, 1]);
  });

  it('moving by 1 changes the window by at most one added and one removed index', () => {
    const s = make({ n: 30, startIndex: 0 });
    for (let i = 0; i < 29; i++) {
      const before = new Set(s.getState().decodedIndices);
      s.next();
      const after = new Set(s.getState().decodedIndices);
      const added = [...after].filter((x) => !before.has(x));
      const removed = [...before].filter((x) => !after.has(x));
      expect(added.length).toBeLessThanOrEqual(1);
      expect(removed.length).toBeLessThanOrEqual(1);
      expect(after.size).toBeLessThanOrEqual(5);
    }
    for (let i = 0; i < 29; i++) {
      const before = new Set(s.getState().decodedIndices);
      s.prev();
      const after = new Set(s.getState().decodedIndices);
      expect([...after].filter((x) => !before.has(x)).length).toBeLessThanOrEqual(1);
      expect([...before].filter((x) => !after.has(x)).length).toBeLessThanOrEqual(1);
    }
  });

  it('never holds more than windowSize indices on a 200 page chapter jumped around', () => {
    const s = make({ n: 200 });
    for (const i of [0, 199, 100, 3, 150, 199, 0]) {
      s.goto(i);
      expect(s.getState().decodedIndices.length).toBeLessThanOrEqual(5);
      expect(s.getState().decodedIndices).toContain(i);
    }
  });
});

describe('ReaderStore controls and modes', () => {
  it('toggleControls flips visibility', () => {
    const s = make();
    s.toggleControls();
    expect(s.getState().controlsVisible).toBe(true);
    s.toggleControls();
    expect(s.getState().controlsVisible).toBe(false);
  });

  it('setMode keeps the current index and window', () => {
    const s = make({ n: 50, startIndex: 20 });
    s.setMode('webtoon');
    expect(s.getState()).toMatchObject({ mode: 'webtoon', index: 20, decodedIndices: [18, 19, 20, 21, 22] });
  });

  it('onScrollIndex in webtoon updates index without toggling controls', () => {
    const s = make({ n: 50, mode: 'webtoon' });
    s.onScrollIndex(12);
    expect(s.getState()).toMatchObject({ index: 12, controlsVisible: false });
    s.toggleControls();
    s.onScrollIndex(13);
    expect(s.getState()).toMatchObject({ index: 13, controlsVisible: true });
  });

  it('onScrollIndex clamps out-of-range values', () => {
    const s = make({ n: 5, mode: 'webtoon' });
    s.onScrollIndex(40);
    expect(s.getState().index).toBe(4);
  });
});

describe('ReaderStore subscriptions', () => {
  it('notifies once per change, never for a no-op, and unsubscribe works', () => {
    const s = make({ n: 5 });
    const fn = vi.fn();
    const off = s.subscribe(fn);
    s.next();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0]?.[0]).toMatchObject({ index: 1 });
    s.goto(1);
    s.setMode('paged-ltr');
    s.prev();
    s.prev(); // already at 0: no change
    expect(fn).toHaveBeenCalledTimes(2);
    s.toggleControls();
    expect(fn).toHaveBeenCalledTimes(3);
    off();
    s.next();
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('getState returns a value that does not change under the caller', () => {
    const s = make({ n: 5 });
    const before = s.getState();
    s.next();
    expect(before.index).toBe(0);
    expect(s.getState()).not.toBe(before);
  });
});

describe('tapAction', () => {
  it('center tap toggles controls in every mode', () => {
    for (const m of ['paged-ltr', 'paged-rtl', 'vertical', 'webtoon'] as const) {
      expect(tapAction(m, 'center', 'edges')).toBe('toggle');
    }
  });

  it('paged-ltr: left is previous, right is next', () => {
    expect(tapAction('paged-ltr', 'left', 'edges')).toBe('prev');
    expect(tapAction('paged-ltr', 'right', 'edges')).toBe('next');
  });

  it('paged-rtl swaps the meaning of left and right taps', () => {
    expect(tapAction('paged-rtl', 'left', 'edges')).toBe('next');
    expect(tapAction('paged-rtl', 'right', 'edges')).toBe('prev');
  });

  it('vertical and webtoon read top to bottom: left previous, right next', () => {
    for (const m of ['vertical', 'webtoon'] as const) {
      expect(tapAction(m, 'left', 'edges')).toBe('prev');
      expect(tapAction(m, 'right', 'edges')).toBe('next');
    }
  });
});
