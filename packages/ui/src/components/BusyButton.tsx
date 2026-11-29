import type { ButtonHTMLAttributes } from 'react';
import { Loader } from '../brand/Loader';

/**
 * A button that starts a request: while it is pending it is disabled and busy, and a small loader sits over its left
 * edge (absolutely positioned, so the button keeps its size). Its own label still names it; the loader is decorative.
 */
export function BusyButton({ pending, className = '', children, disabled, type = 'button', ...rest }: { pending: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={`${className}${pending ? ' btn--busy' : ''}`} disabled={disabled === true || pending} aria-busy={pending ? true : undefined} {...rest}>
      {pending ? (
        <span className="btn__loader" aria-hidden="true">
          <Loader size={18} decorative />
        </span>
      ) : null}
      {children}
    </button>
  );
}
