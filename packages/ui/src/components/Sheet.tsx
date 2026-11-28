import { useEffect, useId, type ReactNode } from 'react';

/**
 * A bottom sheet. Escape and a tap on the backdrop call `onClose`; pass no `onClose` while work is
 * in flight so the sheet cannot be dismissed half-way.
 */
export function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose?: () => void; children: ReactNode }) {
  const titleId = useId();
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="sheet__grab" aria-hidden="true" />
        <h2 id={titleId}>{title}</h2>
        {subtitle ? <div className="sheet__sub">{subtitle}</div> : null}
        {children}
      </div>
    </div>
  );
}
