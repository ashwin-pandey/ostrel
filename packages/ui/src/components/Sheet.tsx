import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** How far the handle has to be dragged down to close a sheet. */
const DRAG_CLOSE_PX = 90;

/**
 * A bottom sheet. Escape, a tap on the backdrop and dragging the handle (the grab bar and the title) down call `onClose`; pass
 * no `onClose` while work is in flight so the sheet cannot be dismissed half-way. It is rendered at the document root, outside the app shell
 * and the reader, and ordered by the `--z-sheet` token, so no scroller or stacking context of a screen can put the
 * floating tab bar over its buttons.
 */
export function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose?: () => void; children: ReactNode }) {
  const titleId = useId();
  // Dragging the handle down moves the sheet with the finger; past DRAG_CLOSE_PX it closes, otherwise it springs back.
  const [dy, setDy] = useState(0);
  const from = useRef<number | null>(null);
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()} style={dy > 0 ? { transform: `translateY(${dy}px)`, transition: 'none' } : undefined}>
        <div
          className="sheet__head"
          onPointerDown={(e) => {
            if (!onClose) return;
            from.current = e.clientY;
            try {
              e.currentTarget.setPointerCapture?.(e.pointerId);
            } catch {
              // a web view without pointer capture still gets the moves of a drag that stays on the handle
            }
          }}
          onPointerMove={(e) => {
            if (from.current === null) return;
            setDy(Math.max(0, e.clientY - from.current));
          }}
          onPointerUp={(e) => {
            if (from.current === null) return;
            const moved = e.clientY - from.current;
            from.current = null;
            setDy(0);
            if (moved >= DRAG_CLOSE_PX) onClose?.();
          }}
          onPointerCancel={() => {
            from.current = null;
            setDy(0);
          }}
        >
          <div className="sheet__grab" aria-hidden="true" />
          <h2 id={titleId}>{title}</h2>
        </div>
        {subtitle ? <div className="sheet__sub">{subtitle}</div> : null}
        {children}
      </div>
    </div>,
    document.body,
  );
}
