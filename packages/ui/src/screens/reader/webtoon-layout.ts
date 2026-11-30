// The layout rules of the webtoon reader, as plain functions of real measurements (no DOM, no guessing). A page can be ten screens
// tall, so which page the top of the screen is in, which pages must stay decoded, and how to keep the place when a page above
// changes height all have to come from the real sizes of the slots, never from a default.

/** The top of each slot, from the heights (all pages are stacked, nothing between them). */
export function offsetsOf(heights: readonly number[]): number[] {
  const out: number[] = [];
  let sum = 0;
  for (const h of heights) {
    out.push(sum);
    sum += h;
  }
  return out;
}

/** The page whose slot holds `scrollTop`: the last slot that starts at or above it (binary search). */
export function indexAtOffset(tops: readonly number[], heights: readonly number[], scrollTop: number): number {
  if (tops.length === 0 || heights.length === 0) return 0;
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid]! <= scrollTop) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** First and last page that intersect the screen widened by `margin` on both sides; `[0, -1]` when there are no pages. */
export function visibleRange(tops: readonly number[], heights: readonly number[], scrollTop: number, viewport: number, margin: number): [number, number] {
  if (tops.length === 0) return [0, -1];
  const from = scrollTop - margin;
  const to = scrollTop + viewport + margin;
  let first = -1;
  let last = -1;
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]!;
    if (top + heights[i]! > from && top < to) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first < 0 ? [indexAtOffset(tops, heights, scrollTop), indexAtOffset(tops, heights, scrollTop)] : [first, last];
}

/** The pages that hold a decoded image: the store's window and every page that touches the screen (a visible page is never dropped). */
export function mountedPages(window: readonly number[], visible: readonly [number, number]): Set<number> {
  const out = new Set(window);
  for (let i = visible[0]; i <= visible[1]; i++) out.add(i);
  return out;
}

/**
 * How far to move `scrollTop` when a slot changes height: by the full change when the slot lies entirely above the top of the
 * screen (what is on screen then stays where it is), and not at all otherwise (a slot below, or the one the top of the screen is
 * in, grows downwards).
 */
export function scrollCompensation(c: { slotTop: number; oldHeight: number; newHeight: number; scrollTop: number }): number {
  const delta = c.newHeight - c.oldHeight;
  if (!Number.isFinite(delta) || delta === 0) return 0;
  return c.slotTop + c.oldHeight <= c.scrollTop ? delta : 0;
}

export type RatioCache = { for(chapterKey: string): Map<number, number> };

/** The learned height-to-width ratios, per chapter, for the last `limit` chapters: a reader that is closed and opened again keeps them. */
export function createRatioCache(limit: number): RatioCache {
  const chapters = new Map<string, Map<number, number>>();
  return {
    for(key) {
      const known = chapters.get(key);
      chapters.delete(key); // re-inserted below: the most recently used goes last
      const ratios = known ?? new Map<number, number>();
      chapters.set(key, ratios);
      while (chapters.size > limit) chapters.delete(chapters.keys().next().value as string);
      return ratios;
    },
  };
}

/** The app-wide cache of the webtoon reader. */
export const ratioCache = createRatioCache(6);
