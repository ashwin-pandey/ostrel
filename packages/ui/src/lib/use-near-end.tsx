import { useEffect, useRef } from 'react';

/**
 * Calls `onNearEnd` whenever the returned element scrolls into view. Without IntersectionObserver (old webviews,
 * tests) it returns `supported: false` so the screen can offer a "Load more" button instead.
 */
export function useNearEnd(onNearEnd: () => void, enabled: boolean, rearmKey: unknown = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onNearEnd);
  latest.current = onNearEnd;
  const supported = typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || !supported) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) latest.current();
    });
    observer.observe(el);
    return () => observer.disconnect();
    // `rearmKey` (for example the number of pages loaded) makes a new observer after each load: an observer only reports
    // changes, so a sentinel that is still on screen after a short page would otherwise never load the next one.
  }, [enabled, supported, rearmKey]);
  return { ref, supported };
}
