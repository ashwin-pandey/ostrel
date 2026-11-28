import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

/** The 46 px top bar of a pushed screen: a back control on the left, the title in the middle. */
export function ScreenBar({ title, back, actions }: { title: string; back?: { to: string; label: string } | { onClick: () => void; label: string }; actions?: ReactNode }) {
  return (
    <header className="bar">
      {back ? (
        'to' in back ? (
          <Link to={back.to} className="bar__back">
            <ChevronLeft size={22} strokeWidth={1.5} aria-hidden="true" />
            {back.label}
          </Link>
        ) : (
          <button type="button" className="bar__back" onClick={back.onClick}>
            <ChevronLeft size={22} strokeWidth={1.5} aria-hidden="true" />
            {back.label}
          </button>
        )
      ) : (
        <span />
      )}
      <h1 className="bar__title">{title}</h1>
      <span className="bar__actions">{actions}</span>
    </header>
  );
}
