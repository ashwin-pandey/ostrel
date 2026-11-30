import { useEffect, useRef } from 'react';

/** How long a success notice stays on screen. */
export const NOTICE_MS = 3_000;

/**
 * Calls `dismiss` about three seconds after `active` turns true (a success notice appeared). The timer is dropped when the notice
 * goes away first (a new action started) and when the screen closes, so a late timer never hides a newer notice.
 */
export function useAutoDismiss(active: boolean, dismiss: () => void, ms = NOTICE_MS): void {
  const latest = useRef(dismiss);
  latest.current = dismiss;
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => latest.current(), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
}
