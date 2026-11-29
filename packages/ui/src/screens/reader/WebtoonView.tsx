import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ReaderState } from '@ostrel/core';
import type { PageRef } from '../../offline/types';
import { PageImage, type CropMode } from './PageImage';

const DEFAULT_RATIO = 1.5;
const FALLBACK_WIDTH = 390;
const BOTTOM_SLACK = 4;

/**
 * Continuous vertical scroll. Every page keeps its slot (so the scroll bar and position stay put) but only the
 * pages in the store's window hold a decoded image; the rest are empty slots sized from the ratio learned when the
 * page was last shown (a guess until then). The page at the top of the screen is reported as the current page.
 */
export function WebtoonView({ state, request, onIndex, onTap, footer, crop = false }: { state: ReaderState; request: (index: number) => PageRef; onIndex: (i: number) => void; onTap: () => void; footer: ReactNode; crop?: CropMode }) {
  const root = useRef<HTMLDivElement>(null);
  const ratios = useRef(new Map<number, number>());
  const [, bump] = useState(0);
  const mounted = new Set(state.decodedIndices);

  // Opening mid-chapter (a saved page, or a switch from paged mode) starts at that page.
  const startIndex = useRef(state.index);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || startIndex.current === 0) return;
    el.scrollTop = (el.clientWidth || FALLBACK_WIDTH) * DEFAULT_RATIO * startIndex.current;
  }, []);

  const onScroll = () => {
    const el = root.current;
    if (!el) return;
    const width = el.clientWidth || FALLBACK_WIDTH;
    const last = state.pages.length - 1;
    if (el.clientHeight > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - BOTTOM_SLACK) return onIndex(last);
    let top = 0;
    for (let i = 0; i <= last; i++) {
      top += width * (ratios.current.get(i) ?? DEFAULT_RATIO);
      if (top > el.scrollTop) return onIndex(i);
    }
    onIndex(last);
  };

  return (
    <div ref={root} className="reader__scroll" data-mode="webtoon" onScroll={onScroll} onClick={onTap}>
      {state.pages.map((_, i) => (
        <div key={i} className="reader__slot" data-page={i} style={{ aspectRatio: `1 / ${ratios.current.get(i) ?? DEFAULT_RATIO}` }}>
          {mounted.has(i) ? (
            <PageImage
              req={request(i)}
              label={`Page ${i + 1}`}
              crop={crop}
              onRatio={(r) => {
                if (ratios.current.get(i) !== r) {
                  ratios.current.set(i, r);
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
