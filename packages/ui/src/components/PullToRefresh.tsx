import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Loader } from '../brand/Loader';

/** How far the finger must pull (after damping) before letting go refreshes. */
const THRESHOLD = 56;
const MAX_PULL = 96;
const DAMPING = 0.5;
const BUSY_HEIGHT = 48;

/**
 * Pull down from the top of a list to refresh it. It listens on the app shell's scroll area (`[data-scroll-root]`,
 * or on its own wrapper outside the shell), starts only when that area is scrolled to the very top, leaves
 * horizontal drags and touches inside a sheet alone, and takes over the gesture while pulling so the web view does not
 * rubber-band. `onRefresh` may be slow or fail: the indicator always goes away. Under reduced motion the indicator
 * does not slide (see `.ptr__indicator`). It does nothing for mouse or keyboard users, who have the explicit Refresh
 * actions.
 */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown> | void; children: ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const latest = useRef(onRefresh);
  latest.current = onRefresh;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const root = el.closest<HTMLElement>('[data-scroll-root]') ?? el;
    let alive = true;
    const s = { active: false, busy: false, startX: 0, startY: 0, pull: 0 };
    const show = (v: number) => {
      s.pull = v;
      if (alive) setPull(v);
    };

    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const inSheet = e.target instanceof Element && e.target.closest('.sheet-backdrop') !== null;
      if (s.busy || e.touches.length !== 1 || !t || root.scrollTop > 0 || inSheet) {
        s.active = false;
        return;
      }
      s.active = true;
      s.startX = t.clientX;
      s.startY = t.clientY;
      show(0);
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!s.active || !t) return;
      const dy = t.clientY - s.startY;
      const dx = t.clientX - s.startX;
      if (root.scrollTop > 0 || dy <= 0) {
        if (s.pull > 0) show(0);
        return;
      }
      if (s.pull === 0 && Math.abs(dx) > Math.abs(dy)) {
        s.active = false;
        return;
      }
      show(Math.min(MAX_PULL, dy * DAMPING));
      if (e.cancelable) e.preventDefault();
    };
    const onEnd = () => {
      if (!s.active) return;
      s.active = false;
      const reached = s.pull >= THRESHOLD;
      show(0);
      if (!reached) return;
      s.busy = true;
      if (alive) setBusy(true);
      let result: Promise<unknown>;
      try {
        result = Promise.resolve(latest.current());
      } catch {
        result = Promise.resolve();
      }
      void result
        .catch(() => undefined) // the screen shows its own error
        .finally(() => {
          s.busy = false;
          if (alive) setBusy(false);
        });
    };
    const onCancel = () => {
      s.active = false;
      show(0);
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd);
    root.addEventListener('touchcancel', onCancel);
    return () => {
      alive = false;
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', onCancel);
    };
  }, []);

  const height = busy ? BUSY_HEIGHT : pull;
  return (
    <div ref={wrap} className="ptr">
      <div className={`ptr__indicator${pull > 0 ? ' ptr__indicator--pulling' : ''}`} style={{ height }} aria-live="polite">
        {busy ? (
          <>
            <Loader size={24} label="Refreshing" />
            <span>Refreshing…</span>
          </>
        ) : pull > 0 ? (
          <span>{pull >= THRESHOLD ? 'Release to refresh' : 'Pull to refresh'}</span>
        ) : null}
      </div>
      {children}
    </div>
  );
}
