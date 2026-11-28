import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { mangaRoutes } from '../routes';
import { Cover, type CoverItem } from './Cover';

const GAP = 12;
const PAD = 16;
const TITLE_HEIGHT = 36;
const FALLBACK_WIDTH = 390;

/**
 * A virtualized grid of covers: only the rows near the screen exist in the page, so a library of thousands stays
 * light. It scrolls with the screen (the app shell's scroll area), not in a box of its own.
 */
export function CoverGrid({ items, columns = 3, dimInLibrary = false }: { items: CoverItem[]; columns?: number; dimInLibrary?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const rowCount = Math.ceil(items.length / columns);
  const estimate = Math.round(((FALLBACK_WIDTH - 2 * PAD - (columns - 1) * GAP) / columns) * 1.5 + TITLE_HEIGHT + GAP);
  const scroller = () => ref.current?.closest<HTMLElement>('[data-scroll-root]') ?? ref.current;

  useLayoutEffect(() => {
    const el = ref.current;
    const root = el?.closest<HTMLElement>('[data-scroll-root]');
    if (el && root) setScrollMargin(el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop);
  }, []);

  const virtual = useVirtualizer({
    count: rowCount,
    getScrollElement: scroller,
    estimateSize: () => estimate,
    overscan: 3,
    scrollMargin,
    initialRect: { width: FALLBACK_WIDTH, height: 800 },
    // A scroll area with no layout yet (or none at all, as in tests) must not report a 0 x 0 viewport, which would render no rows.
    observeElementRect: (instance, cb) => observeElementRect(instance, (rect) => cb(rect.height > 0 ? rect : { width: FALLBACK_WIDTH, height: 800 })),
    // A row that has no layout yet (or no layout engine, as in tests) keeps its estimate instead of collapsing to 0.
    measureElement: (el) => {
      const h = el.getBoundingClientRect().height;
      return h > 0 ? h : estimate;
    },
  });

  return (
    <div ref={ref} className="cover-grid" style={{ height: virtual.getTotalSize(), ['--cols' as string]: columns }}>
      {virtual.getVirtualItems().map((row) => (
        <div key={row.key} data-index={row.index} data-row={row.index} ref={virtual.measureElement} className="cover-grid__row" style={{ transform: `translateY(${row.start - scrollMargin}px)` }}>
          {items.slice(row.index * columns, (row.index + 1) * columns).map((item) => (
            <Link key={item.id} to={mangaRoutes.detail(item.id)} className="cover-link">
              <Cover item={item} dimInLibrary={dimInLibrary} />
            </Link>
          ))}
        </div>
      ))}
    </div>
  );
}
