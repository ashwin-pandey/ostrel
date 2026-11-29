import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * A text cut off after a few lines, with a button after it (never inside it: a clamped box would cut the button off with the
 * hidden text) that shows the whole text in place and hides it again. The button appears only when the text is really cut
 * off, measured after layout and measured again when the width or the fonts change. Line breaks are kept, a link stays plain
 * text, and nothing animates, so there is nothing to switch off for reduced motion.
 */
export function ExpandableText({
  text,
  lines = 3,
  className = '',
  moreLabel = 'Read more',
  lessLabel = 'Show less',
  defaultExpanded = false,
}: {
  text: string;
  lines?: number;
  className?: string;
  moreLabel?: string;
  lessLabel?: string;
  defaultExpanded?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [overflowing, setOverflowing] = useState(false);
  const expandedNow = useRef(expanded);
  expandedNow.current = expanded;

  // Only the clamped text can be measured: while it is expanded the last answer stands.
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el || expandedNow.current) return;
    setOverflowing(el.scrollHeight > el.clientHeight + 1);
  }, []);

  useLayoutEffect(measure, [measure, text, lines, expanded]);

  useEffect(() => {
    window.addEventListener('resize', measure);
    const fonts = (document as { fonts?: EventTarget }).fonts;
    fonts?.addEventListener('loadingdone', measure);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && ref.current) {
      observer = new ResizeObserver(measure);
      observer.observe(ref.current);
    }
    return () => {
      window.removeEventListener('resize', measure);
      fonts?.removeEventListener('loadingdone', measure);
      observer?.disconnect();
    };
  }, [measure]);

  return (
    <div className="expandable">
      <p ref={ref} id={id} className={`${className} expandable__text${expanded ? '' : ' expandable__text--clamped'}`.trim()} style={{ '--expandable-lines': lines } as CSSProperties}>
        {text}
      </p>
      {overflowing || expanded ? (
        <button type="button" className="link-btn expandable__toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          {expanded ? lessLabel : moreLabel}
        </button>
      ) : null}
    </div>
  );
}
