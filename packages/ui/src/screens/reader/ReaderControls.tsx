import { ChevronLeft, SkipBack, SkipForward, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router';
import type { Chapter, ReaderState } from '@ostrel/core';
import { mangaRoutes } from '../../routes';
import { useBackToSeries, useChapterLinkState } from './navigation';

/** Top and bottom chrome of the reader (mock 19): back, titles, page slider, chapter jumps and settings. */
export function ReaderControls({ mangaId, mangaTitle, chapter, prev, next, state, onGoto, onSettings }: { mangaId: number; mangaTitle: string; chapter: Chapter; prev: Chapter | null; next: Chapter | null; state: ReaderState; onGoto: (i: number) => void; onSettings: () => void }) {
  const total = state.pages.length;
  const back = useBackToSeries(mangaId);
  const keep = useChapterLinkState();
  return (
    <div role="toolbar" aria-label="Reader controls" className="reader__chrome">
      <div className="reader__top">
        <Link to={back.href} onClick={back.onClick} className="icon-btn" aria-label="Back to series">
          <ChevronLeft size={24} strokeWidth={1.5} aria-hidden="true" />
        </Link>
        <div className="reader__titles">
          <h1 className="reader__chapter">{chapter.name}</h1>
          <div className="reader__series">{mangaTitle}</div>
        </div>
      </div>
      <div className="reader__bottom">
        <div className="reader__count">{`${state.index + 1} / ${total}`}</div>
        <input type="range" aria-label="Page" min={1} max={Math.max(1, total)} value={state.index + 1} dir={state.mode === 'paged-rtl' ? 'rtl' : 'ltr'} onChange={(e) => onGoto(Number(e.target.value) - 1)} />
        <div className="reader__buttons">
          {prev ? (
            <Link to={mangaRoutes.read(mangaId, prev.id)} replace state={keep} className="icon-btn" aria-label="Previous chapter">
              <SkipBack size={22} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          ) : (
            <span className="icon-btn icon-btn--off" aria-hidden="true" />
          )}
          <button type="button" className="icon-btn" aria-label="Reader settings" onClick={onSettings}>
            <SlidersHorizontal size={22} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {next ? (
            <Link to={mangaRoutes.read(mangaId, next.id)} replace state={keep} className="icon-btn" aria-label="Next chapter">
              <SkipForward size={22} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          ) : (
            <span className="icon-btn icon-btn--off" aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  );
}
