import { useEffect, useRef } from 'react';

/**
 * Calls `onNearEnd` whenever the returned element scrolls into view. Without IntersectionObserver (old webviews,
 * tests) it returns `supported: false` so the screen can offer a "Load more" button instead.
 */
export function useNearEnd(onNearEnd: () => void, enabled: boolean) {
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
  }, [enabled, supported]);
  return { ref, supported };
}
