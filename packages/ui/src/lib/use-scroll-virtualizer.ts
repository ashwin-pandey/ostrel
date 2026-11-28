import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

const FALLBACK_WIDTH = 390;

/**
 * A vertical virtual list that scrolls with the app shell's scroll area (`[data-scroll-root]`), not in a box of
 * its own. Layout-less environments (tests, a webview that has not laid out yet) get a fallback viewport and keep
 * each row's estimated height instead of collapsing to nothing.
 */
export function useScrollVirtualizer(count: number, estimate: number): { ref: RefObject<HTMLUListElement | null>; scrollMargin: number; virtual: ReturnType<typeof useVirtualizer<HTMLElement, Element>> } {
  const ref = useRef<HTMLUListElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    const root = el?.closest<HTMLElement>('[data-scroll-root]');
    if (el && root) setScrollMargin(el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop);
  }, []);
  const virtual = useVirtualizer<HTMLElement, Element>({
    count,
    getScrollElement: () => ref.current?.closest<HTMLElement>('[data-scroll-root]') ?? ref.current,
    estimateSize: () => estimate,
    overscan: 8,
    scrollMargin,
    initialRect: { width: FALLBACK_WIDTH, height: 800 },
    observeElementRect: (instance, cb) => observeElementRect(instance, (rect) => cb(rect.height > 0 ? rect : { width: FALLBACK_WIDTH, height: 800 })),
    measureElement: (el) => {
      const h = el.getBoundingClientRect().height;
      return h > 0 ? h : estimate;
    },
  });
  return { ref, scrollMargin, virtual };
}
