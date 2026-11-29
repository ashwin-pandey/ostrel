import { describe, expect, it } from 'vitest';
import { createRatioCache, indexAtOffset, mountedPages, offsetsOf, scrollCompensation, visibleRange } from './webtoon-layout';

// Tall pages are the whole point: a 390 px wide phone shows an 800 x 12000 page 5850 px high, ten screens of one image.
const W = 390;
const heights = [W * 1.5, W * 15, W * 1.5, W * 1.5, W * 40, W * 1.5]; // normal, 5850, normal, normal, 15600, normal
const tops = offsetsOf(heights);

describe('offsets', () => {
  it('are the running sum of the real heights', () => {
    expect(tops).toEqual([0, 585, 585 + 5850, 585 + 5850 + 585, 585 + 5850 + 585 + 585, 585 + 5850 + 585 + 585 + 15600]);
    expect(offsetsOf([])).toEqual([]);
  });
});

describe('the page at a scroll position', () => {
  it('is the page whose slot holds the position, however tall it is', () => {
    expect(indexAtOffset(tops, heights, 0)).toBe(0);
    expect(indexAtOffset(tops, heights, 584)).toBe(0);
    expect(indexAtOffset(tops, heights, 585)).toBe(1);
    expect(indexAtOffset(tops, heights, 585 + 5000)).toBe(1); // deep inside the tall page: still that page
    expect(indexAtOffset(tops, heights, 585 + 5849)).toBe(1);
    expect(indexAtOffset(tops, heights, 585 + 5850)).toBe(2);
    expect(indexAtOffset(tops, heights, tops[4]! + 9000)).toBe(4);
  });

  it('is the last page at the very end and the first before the start', () => {
    expect(indexAtOffset(tops, heights, 10_000_000)).toBe(5);
    expect(indexAtOffset(tops, heights, -50)).toBe(0);
    expect(indexAtOffset([], [], 100)).toBe(0);
  });

  it('agrees with a plain scan for every position (a binary search, not a guess)', () => {
    const scan = (y: number) => {
      let found = 0;
      for (let i = 0; i < tops.length; i++) if (tops[i]! <= y) found = i;
      return found;
    };
    for (let y = 0; y < tops[5]! + heights[5]!; y += 137) expect(indexAtOffset(tops, heights, y)).toBe(scan(y));
  });

  it('never depends on guessed heights: the same position gives the same page whatever the unloaded pages would have been guessed to be', () => {
    // the old code summed 1.5 x width for every page it had not seen, which put the position of a tall page in a later one
    const guessed = Array.from({ length: 6 }, () => W * 1.5);
    expect(indexAtOffset(offsetsOf(guessed), guessed, 585 + 5000)).toBe(5);
    expect(indexAtOffset(tops, heights, 585 + 5000)).toBe(1);
  });
});

describe('the pages that touch the screen', () => {
  const screen = 800;
  it('are every page that intersects the viewport, with a margin', () => {
    expect(visibleRange(tops, heights, 585 + 3000, screen, 0)).toEqual([1, 1]);
    expect(visibleRange(tops, heights, 585 + 5500, screen, 0)).toEqual([1, 2]); // the end of the tall page and the next
    expect(visibleRange(tops, heights, 0, screen, 0)).toEqual([0, 1]);
  });
  it('a margin reaches the neighbours before they come into view', () => {
    expect(visibleRange(tops, heights, 585 + 3000, screen, 1000)).toEqual([1, 1]); // the neighbours are further than the margin
    expect(visibleRange(tops, heights, 585 + 5300, screen, 1000)).toEqual([1, 4]); // the margin reaches into the next two short pages
    expect(visibleRange(tops, heights, 585 + 100, screen, 1000)).toEqual([0, 1]);
  });
  it('is empty-safe', () => {
    expect(visibleRange([], [], 0, screen, 100)).toEqual([0, -1]);
  });
});

describe('what stays decoded', () => {
  it('is the store window plus every page that touches the screen: a visible tall page is never unmounted', () => {
    // the store thinks we are at page 0 (window 0..2) while the person is deep in page 4
    const m = mountedPages([0, 1, 2], [4, 4]);
    expect([...m].sort()).toEqual([0, 1, 2, 4]);
  });
  it('does not grow beyond that', () => {
    expect(mountedPages([3, 4, 5], [4, 5]).size).toBe(3);
    expect(mountedPages([], [0, -1]).size).toBe(0);
  });
});

describe('keeping the place when a slot above the screen changes height', () => {
  it('moves the scroll position by the change when the slot ends above it', () => {
    // page 0 (585 px) learns it is really 5850 px tall while the person looks at page 2
    expect(scrollCompensation({ slotTop: 0, oldHeight: 585, newHeight: 5850, scrollTop: 900 })).toBe(5265);
    expect(scrollCompensation({ slotTop: 0, oldHeight: 5850, newHeight: 585, scrollTop: 6000 })).toBe(-5265);
  });
  it('does nothing for a slot below the top of the screen or for the slot the top of the screen is in', () => {
    expect(scrollCompensation({ slotTop: 2000, oldHeight: 585, newHeight: 5850, scrollTop: 900 })).toBe(0);
    expect(scrollCompensation({ slotTop: 585, oldHeight: 585, newHeight: 5850, scrollTop: 700 })).toBe(0); // growing downwards: what is on screen stays
  });
  it('does nothing when the height did not change', () => {
    expect(scrollCompensation({ slotTop: 0, oldHeight: 585, newHeight: 585, scrollTop: 900 })).toBe(0);
  });
  it('ignores a change that is not a number', () => {
    expect(scrollCompensation({ slotTop: 0, oldHeight: 585, newHeight: Number.NaN, scrollTop: 900 })).toBe(0);
  });
});

describe('the ratios of a chapter', () => {
  it('are kept per chapter, so a screen that is closed and opened again does not guess again', () => {
    const cache = createRatioCache(3);
    cache.for('c1').set(1, 15);
    expect(cache.for('c1').get(1)).toBe(15);
    expect(cache.for('c2').get(1)).toBeUndefined();
  });
  it('forgets the oldest chapter beyond its limit, and a chapter read again counts as new', () => {
    const cache = createRatioCache(2);
    cache.for('a').set(0, 1);
    cache.for('b').set(0, 2);
    cache.for('a'); // touched again
    cache.for('c').set(0, 3);
    expect(cache.for('a').get(0)).toBe(1);
    expect(cache.for('b').get(0)).toBeUndefined();
  });
});
