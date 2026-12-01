import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Chapter } from '@ostrel/core';
import { libraryKeys } from '../library/queries';
import { useCore } from '../../shell/CoreProvider';

export const mangaKeys = {
  one: (id: number) => ['manga', id] as const,
  history: ['history'] as const,
};

export function useManga(id: number) {
  const core = useCore();
  return useQuery({ queryKey: mangaKeys.one(id), queryFn: () => core.manga.get(id) });
}

/** Refreshing replaces the cached list only when the source answers; a failure leaves the old list in place. */
export function useRefreshManga(id: number) {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => core.manga.refresh(id),
    onSuccess: (data) => {
      client.setQueryData(mangaKeys.one(id), { manga: data.manga, chapters: data.chapters });
      void client.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}

/** Read state and bookmarks change what the Library and History show, so they refresh too. */
export function useChapterActions(mangaId: number) {
  const core = useCore();
  const client = useQueryClient();
  const done = () => Promise.all([client.invalidateQueries({ queryKey: mangaKeys.one(mangaId) }), client.invalidateQueries({ queryKey: libraryKeys.all }), client.invalidateQueries({ queryKey: ['updates'] })]);
  return {
    setRead: useMutation({ mutationFn: (a: { ids: number[]; read: boolean }) => core.chapters.setRead(a.ids, a.read), onSuccess: done }),
    setBookmark: useMutation({ mutationFn: (a: { ids: number[]; bookmark: boolean }) => core.chapters.setBookmark(a.ids, a.bookmark), onSuccess: done }),
  };
}

export function useSetInLibrary(mangaId: number) {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (a: { value: boolean; categoryIds?: number[] | undefined }) => core.library.setInLibrary(mangaId, a.value, a.categoryIds),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: mangaKeys.one(mangaId) }), client.invalidateQueries({ queryKey: libraryKeys.all })]),
  });
}

/** Puts a series that is already in the library into exactly these categories. */
export function useSetCategories(mangaId: number) {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) => core.library.setCategories(mangaId, ids),
    onSuccess: () => client.invalidateQueries({ queryKey: libraryKeys.all }),
  });
}

export type ResumeTarget = { chapter: Chapter; fresh: boolean };

/**
 * Where "Resume" goes: the oldest chapter with saved progress, else the oldest unread one. Chapters come newest
 * first (position 0), so reading order is the reverse. `null` when everything is read.
 */
export function resumeTarget(chapters: Chapter[]): ResumeTarget | null {
  const inOrder = [...chapters].sort((a, b) => b.position - a.position);
  const next = inOrder.find((c) => !c.read && c.lastPageRead > 0) ?? inOrder.find((c) => !c.read);
  if (!next) return null;
  return { chapter: next, fresh: !inOrder.some((c) => c.read || c.lastPageRead > 0) };
}
