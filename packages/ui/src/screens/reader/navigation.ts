import type { MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { mangaRoutes } from '../../routes';

/** Link state that says the reader was opened from the series page, so Back from the reader pops that entry. */
export const FROM_SERIES = { fromSeries: true } as const;

/**
 * "Back to series" from the reader. When the reader was opened from the series page, going back pops the reader (a
 * Link would push the series again and Back would return to the reader). When it was not (a link into the app), the
 * reader is replaced by the series so it does not stay in the history.
 */
export function useBackToSeries(mangaId: number) {
  const navigate = useNavigate();
  const location = useLocation();
  const fromSeries = (location.state as { fromSeries?: boolean } | null)?.fromSeries === true;
  return {
    href: mangaRoutes.detail(mangaId),
    onClick(e: MouseEvent) {
      e.preventDefault();
      if (fromSeries) navigate(-1);
      else navigate(mangaRoutes.detail(mangaId), { replace: true });
    },
  };
}

/** Next and previous chapter replace the reader entry and keep what the entry knew about where it came from. */
export function useChapterLinkState() {
  return useLocation().state as { fromSeries?: boolean } | null;
}
