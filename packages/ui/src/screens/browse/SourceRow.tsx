import type { ReactNode } from 'react';

/** The letter tile, title and subtitle shared by the package and source rows. */
export function SourceRow({ name, subtitle, chips, action }: { name: string; subtitle: ReactNode; chips?: ReactNode; action?: ReactNode }) {
  return (
    <li className="row">
      <span className="tile" aria-hidden="true">
        {(name.trim()[0] ?? '?').toUpperCase()}
      </span>
      <span className="grow">
        <span className="t">{name}</span>
        <span className="s">{subtitle}</span>
      </span>
      {chips}
      {action}
    </li>
  );
}
