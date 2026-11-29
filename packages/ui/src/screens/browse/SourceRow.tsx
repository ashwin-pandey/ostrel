import type { ReactNode } from 'react';
import { Link } from 'react-router';

/**
 * The letter tile, title and subtitle shared by the package and source rows. With `to`, the whole left part (tile, name,
 * subtitle, chips) is one link, so tapping anywhere on the row opens it; `action` holds separate controls beside it, never
 * inside the link. The text can shrink and the chips wrap under the name, so nothing overlaps on a narrow phone.
 */
export function SourceRow({ name, subtitle, chips, action, to }: { name: string; subtitle: ReactNode; chips?: ReactNode; action?: ReactNode; to?: string }) {
  const inner = (
    <>
      <span className="tile" aria-hidden="true">
        {(name.trim()[0] ?? '?').toUpperCase()}
      </span>
      <span className="grow">
        <span className="t">{name}</span>
        <span className="s">{subtitle}</span>
        {chips ? <span className="row__chips">{chips}</span> : null}
      </span>
    </>
  );
  return (
    <li className="row row--source">
      {to ? (
        <Link to={to} className="row__main" aria-label={`Open ${name}`}>
          {inner}
        </Link>
      ) : (
        <div className="row__main">{inner}</div>
      )}
      {action ? <span className="row__actions">{action}</span> : null}
    </li>
  );
}
