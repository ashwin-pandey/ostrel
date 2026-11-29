import { useRef } from 'react';
import { tapAction, type ReaderState } from '@ostrel/core';
import type { PageRef } from '../../offline/types';
import { PageImage, type CropMode } from './PageImage';

const SWIPE_PX = 50;

/**
 * One page at a time (paged left to right, right to left, vertical). Three buttons cover the screen: the sides turn
 * the page (swapped for right to left) and the middle toggles the controls, so touch, keyboard and screen readers
 * share one path. A horizontal swipe also turns the page.
 */
export function PagedView({ state, request, onAction, crop = false }: { state: ReaderState; request: (index: number) => PageRef; onAction: (a: 'next' | 'prev' | 'toggle') => void; crop?: CropMode }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const zones = (['left', 'center', 'right'] as const).map((zone) => ({ zone, action: tapAction(state.mode, zone, 'edges') }));
  const vertical = state.mode === 'vertical';
  return (
    <div
      className="reader__paged"
      data-mode={state.mode}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const from = start.current;
        start.current = null;
        if (!from) return;
        const d = vertical ? e.clientY - from.y : e.clientX - from.x;
        if (Math.abs(d) < SWIPE_PX) return;
        // dragging toward the left (or up) moves forward, except right to left where it is the other way round
        const forward = state.mode === 'paged-rtl' ? d > 0 : d < 0;
        onAction(forward ? 'next' : 'prev');
      }}
    >
      <div className="reader__page">
        <PageImage key={state.index} req={request(state.index)} label={`Page ${state.index + 1}`} crop={crop} />
      </div>
      {zones.map(({ zone, action }) => (
        <button key={zone} type="button" className={`reader__zone reader__zone--${zone}`} data-zone={zone} aria-label={action === 'next' ? 'Next page' : action === 'prev' ? 'Previous page' : 'Show or hide controls'} onClick={() => onAction(action)} />
      ))}
    </div>
  );
}
