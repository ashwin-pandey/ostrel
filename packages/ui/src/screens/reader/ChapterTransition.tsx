import { Link } from 'react-router';
import type { Chapter } from '@ostrel/core';
import { Chip } from '../../components/Chip';
import { mangaRoutes } from '../../routes';
import { useBackToSeries, useChapterLinkState } from './navigation';

/** The card at the end of a chapter (mock 20): what you finished, and the next chapter if there is one. */
export function ChapterTransition({ mangaId, current, next, onBack }: { mangaId: number; current: Chapter; next: Chapter | null; onBack?: () => void }) {
  const back = useBackToSeries(mangaId);
  const keep = useChapterLinkState();
  return (
    <section className="reader__end" role="region" aria-label="End of chapter">
      <div className="reader__end-done">Finished</div>
      <div className="reader__end-name">{current.name}</div>
      {next ? (
        <Link to={mangaRoutes.read(mangaId, next.id)} replace state={keep} className="reader__end-next">
          <span>
            <span className="reader__end-label">Next</span>
            <span className="reader__end-name">{next.name}</span>
          </span>
          {next.downloaded ? <Chip tone="leaf">Downloaded</Chip> : null}
        </Link>
      ) : (
        <>
          <p className="reader__end-none">No next chapter</p>
          <Link to={back.href} onClick={back.onClick} className="btn">
            Back to series
          </Link>
        </>
      )}
      {onBack ? (
        <button type="button" className="btn btn--sm" onClick={onBack}>
          Back to the last page
        </button>
      ) : null}
    </section>
  );
}
