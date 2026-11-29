import type { MangaService } from '../core-api';

/**
 * Wraps a MangaService so the library update can see which series the user (or anything else) is refreshing right now
 * and leave those alone. Every call still goes to the wrapped service unchanged.
 */
export function trackRefreshes(manga: MangaService): { manga: MangaService; isRefreshing(mangaId: number): boolean } {
  const active = new Map<number, number>();
  return {
    isRefreshing: (id) => (active.get(id) ?? 0) > 0,
    manga: {
      ...manga,
      async refresh(mangaId, opts) {
        active.set(mangaId, (active.get(mangaId) ?? 0) + 1);
        try {
          return await manga.refresh(mangaId, opts);
        } finally {
          const left = (active.get(mangaId) ?? 1) - 1;
          if (left <= 0) active.delete(mangaId);
          else active.set(mangaId, left);
        }
      },
    },
  };
}
