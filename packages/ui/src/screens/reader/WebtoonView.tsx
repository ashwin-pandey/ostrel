import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ReaderState } from '@ostrel/core';
import type { PageRef } from '../../offline/types';
import { PageImage, type CropMode } from './PageImage';
import { indexAtOffset, mountedPages, offsetsOf, ratioCache, scrollCompensation, visibleRange } from './webtoon-layout';

const DEFAULT_RATIO = 1.5;
const FALLBACK_WIDTH = 390;
const BOTTOM_SLACK = 4;

/**
 * Continuous vertical scroll. Every page keeps its slot, a plain block clipped to its own size. Which page is current, and which
 * pages hold a decoded image, come from the real positions of the slots (a page can be ten screens tall), never from guessed
 * heights: a page that touches the screen is never unmounted, and when a page above the screen changes height (its ratio is learned
 * as it loads) the scroll position moves by the same amount so what is on screen does not jump. Ratios are kept per chapter.
 */
export function WebtoonView({ state, request, onIndex, onTap, footer, crop = false, chapterKey }: { state: ReaderState; request: (index: number) => PageRef; onIndex: (i: number) => void; onTap: () => void; footer: ReactNode; crop?: CropMode; chapterKey?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const ratios = ratioCache.for(chapterKey ?? `chapter-${state.chapterId}`);
  const [, bump] = useState(0);
  const [visible, setVisible] = useState<[number, number]>(() => [state.index, state.index]);
  const mounted = mountedPages(state.decodedIndices, visible);

  /** The real top and height of every slot, as laid out now. Without layout (hidden, or no layout engine) the sizes are estimated. */
  const measure = () => {
    const el = root.current;
    const slots = Array.from(el?.querySelectorAll<HTMLElement>('.reader__slot') ?? []);
    if (slots.length > 0 && slots.every((s) => s.offsetHeight > 0)) return { tops: slots.map((s) => s.offsetTop), heights: slots.map((s) => s.offsetHeight) };
    const width = el?.clientWidth || FALLBACK_WIDTH;
    const heights = slots.map((s) => width * (ratios.get(Number(s.dataset.page)) ?? DEFAULT_RATIO));
    return { tops: offsetsOf(heights), heights };
  };

  const refreshVisible = () => {
    const el = root.current;
    if (!el) return;
    const { tops, heights } = measure();
    const range = visibleRange(tops, heights, el.scrollTop, el.clientHeight, el.clientHeight);
    setVisible((prev) => (prev[0] === range[0] && prev[1] === range[1] ? prev : range));
  };

  // Opening mid-chapter (a saved page, or a switch from paged mode) starts at the slot of that page.
  const startIndex = useRef(state.index);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    if (startIndex.current !== 0) {
      const { tops } = measure();
      el.scrollTop = tops[startIndex.current] ?? (el.clientWidth || FALLBACK_WIDTH) * DEFAULT_RATIO * startIndex.current;
    }
    refreshVisible();
  }, []);

  // A page above the screen that changes height (its real ratio is learned as it loads) moves the position by the same amount.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const last = new Map<number, number>();
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const slot = entry.target as HTMLElement;
        const i = Number(slot.dataset.page);
        const next = entry.contentRect.height;
        const before = last.get(i) ?? next;
        last.set(i, next);
        const delta = scrollCompensation({ slotTop: slot.offsetTop, oldHeight: before, newHeight: next, scrollTop: el.scrollTop });
        if (delta !== 0) el.scrollTop += delta;
      }
    });
    for (const slot of Array.from(el.querySelectorAll<HTMLElement>('.reader__slot'))) {
      last.set(Number(slot.dataset.page), slot.offsetHeight);
      observer.observe(slot);
    }
    return () => observer.disconnect();
  }, [state.pages.length]);

  const onScroll = () => {
    const el = root.current;
    if (!el) return;
    const last = state.pages.length - 1;
    refreshVisible();
    if (el.clientHeight > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - BOTTOM_SLACK) return onIndex(last);
    const { tops, heights } = measure();
    onIndex(Math.min(indexAtOffset(tops, heights, el.scrollTop), last));
  };

  return (
    <div ref={root} className="reader__scroll" data-mode="webtoon" onScroll={onScroll} onClick={onTap}>
      {state.pages.map((_, i) => (
        <div key={i} className="reader__slot" data-page={i} style={{ aspectRatio: `1 / ${ratios.get(i) ?? DEFAULT_RATIO}` }}>
          {mounted.has(i) ? (
            <PageImage
              req={request(i)}
              label={`Page ${i + 1}`}
              crop={crop}
              onRatio={(r) => {
                if (ratios.get(i) !== r) {
                  ratios.set(i, r);
                  bump((n) => n + 1);
                }
              }}
            />
          ) : null}
        </div>
      ))}
      {footer}
    </div>
  );
}
