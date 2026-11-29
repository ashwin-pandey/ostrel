import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { tapAction, type ReaderState } from '@ostrel/core';
import type { PageRef } from '../../offline/types';
import { PageImage, type CropMode } from './PageImage';

const SWIPE_PX = 50;
/** A second tap this soon after the first, and this close to it, is a double tap. */
export const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_PX = 24;
export const ZOOM = 2.5;
/** Movement beyond this is a drag, not a tap. */
const DRAG_PX = 10;
const FALLBACK = { w: 390, h: 700 };

type Pan = { x: number; y: number };

/**
 * One page at a time (paged left to right, right to left, vertical). Three buttons cover the screen: the sides turn
 * the page (swapped for right to left) and the middle toggles the controls, so touch, keyboard and screen readers
 * share one path. A horizontal swipe also turns the page.
 *
 * With `zoom` on, a double tap zooms the page in around the tap (and a second one zooms out); while zoomed, dragging
 * pans it and neither swipes nor taps turn the page. Telling a double tap from a single one means a single tap waits
 * `DOUBLE_TAP_MS` before it acts, which is why the setting is off unless the reader turns it on. A click from a keyboard
 * or a screen reader (no pointer: `detail` 0) never waits.
 */
export function PagedView({ state, request, onAction, crop = false, zoom = false }: { state: ReaderState; request: (index: number) => PageRef; onAction: (a: 'next' | 'prev' | 'toggle') => void; crop?: CropMode; zoom?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<{ x: number; y: number; from: Pan; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const [zoomed, setZoomed] = useState<Pan | null>(null);

  const cancelPending = () => {
    if (pending.current !== undefined) clearTimeout(pending.current);
    pending.current = undefined;
  };
  // A new page, or the setting turned off, starts from an unzoomed page with no tap waiting.
  useEffect(() => {
    cancelPending();
    lastTap.current = null;
    setZoomed(null);
  }, [state.index, zoom]);
  useEffect(() => cancelPending, []);

  const size = () => ({ w: root.current?.clientWidth || FALLBACK.w, h: root.current?.clientHeight || FALLBACK.h });
  /** The page may be pulled until its edge meets the screen edge, no further. */
  const clamp = (p: Pan): Pan => {
    const { w, h } = size();
    const mx = ((ZOOM - 1) * w) / 2;
    const my = ((ZOOM - 1) * h) / 2;
    return { x: Math.min(Math.max(p.x, -mx), mx), y: Math.min(Math.max(p.y, -my), my) };
  };

  const tap = (action: 'next' | 'prev' | 'toggle', e: MouseEvent) => {
    if (swallowClick.current) {
      swallowClick.current = false; // the click that ends a drag is not a tap
      return;
    }
    if (!zoom || e.detail === 0) return onAction(action);
    const now = Date.now();
    const prev = lastTap.current;
    const double = prev !== null && now - prev.t <= DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= DOUBLE_TAP_PX;
    if (double) {
      cancelPending();
      lastTap.current = null;
      if (zoomed) return setZoomed(null);
      const rect = root.current?.getBoundingClientRect();
      const { w, h } = size();
      const px = e.clientX - (rect?.left ?? 0) - w / 2;
      const py = e.clientY - (rect?.top ?? 0) - h / 2;
      return setZoomed(clamp({ x: (1 - ZOOM) * px, y: (1 - ZOOM) * py })); // the tapped point stays where the finger is
    }
    lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    if (zoomed) return; // a single tap on a zoomed page does nothing
    cancelPending();
    pending.current = setTimeout(() => {
      pending.current = undefined;
      lastTap.current = null;
      onAction(action);
    }, DOUBLE_TAP_MS);
  };

  const zones = (['left', 'center', 'right'] as const).map((zone) => ({ zone, action: tapAction(state.mode, zone, 'edges') }));
  const vertical = state.mode === 'vertical';
  return (
    <div
      ref={root}
      className="reader__paged"
      data-mode={state.mode}
      data-zoomed={zoomed ? 'true' : undefined}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY };
        if (zoomed) drag.current = { x: e.clientX, y: e.clientY, from: zoomed, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !zoomed) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < DRAG_PX) return;
        d.moved = true;
        setZoomed(clamp({ x: d.from.x + dx, y: d.from.y + dy }));
      }}
      onPointerUp={(e) => {
        const from = start.current;
        start.current = null;
        const d = drag.current;
        drag.current = null;
        if (zoomed) {
          if (d?.moved) swallowClick.current = true;
          return; // no swipe turns the page while zoomed
        }
        if (!from) return;
        const delta = vertical ? e.clientY - from.y : e.clientX - from.x;
        if (Math.abs(delta) < SWIPE_PX) return;
        // dragging toward the left (or up) moves forward, except right to left where it is the other way round
        const forward = state.mode === 'paged-rtl' ? delta > 0 : delta < 0;
        onAction(forward ? 'next' : 'prev');
      }}
    >
      <div className="reader__page" style={zoomed ? { transform: `translate(${zoomed.x}px, ${zoomed.y}px) scale(${ZOOM})` } : undefined}>
        <PageImage key={state.index} req={request(state.index)} label={`Page ${state.index + 1}`} crop={crop} />
      </div>
      {zones.map(({ zone, action }) => (
        <button key={zone} type="button" className={`reader__zone reader__zone--${zone}`} data-zone={zone} aria-label={action === 'next' ? 'Next page' : action === 'prev' ? 'Previous page' : 'Show or hide controls'} onClick={(e) => tap(action, e)} />
      ))}
    </div>
  );
}
