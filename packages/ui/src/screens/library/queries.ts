import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LibraryQuery } from '@ostrel/core';
import { useCore } from '../../shell/CoreProvider';

export const libraryKeys = {
  list: (q: LibraryQuery) => ['library', q] as const,
  all: ['library'] as const,
  categories: ['categories'] as const,
  columns: ['settings', 'libraryGridColumns'] as const,
};

export function useLibrary(query: LibraryQuery, enabled: boolean) {
  const core = useCore();
  return useQuery({ queryKey: libraryKeys.list(query), queryFn: () => core.library.list(query), enabled });
}

export function useCategories() {
  const core = useCore();
  return useQuery({ queryKey: libraryKeys.categories, queryFn: () => core.categories.list() });
}

const DEFAULT_COLUMNS = 3;

export function useGridColumns() {
  const core = useCore();
  const client = useQueryClient();
  const query = useQuery({ queryKey: libraryKeys.columns, queryFn: () => core.settings.get('libraryGridColumns') });
  const set = useMutation({
    mutationFn: (n: number) => core.settings.set('libraryGridColumns', n),
    onSuccess: (_d, n) => client.setQueryData(libraryKeys.columns, n),
  });
  return { value: query.data ?? DEFAULT_COLUMNS, set: set.mutate };
}

/** Category changes also change what the Library shows. */
export function useCategoryActions() {
  const core = useCore();
  const client = useQueryClient();
  const done = () => Promise.all([client.invalidateQueries({ queryKey: libraryKeys.categories }), client.invalidateQueries({ queryKey: libraryKeys.all })]);
  return {
    create: useMutation({ mutationFn: (name: string) => core.categories.create(name), onSuccess: done }),
    rename: useMutation({ mutationFn: (a: { id: number; name: string }) => core.categories.rename(a.id, a.name), onSuccess: done }),
    reorder: useMutation({ mutationFn: (ids: number[]) => core.categories.reorder(ids), onSuccess: done }),
    setHidden: useMutation({ mutationFn: (a: { id: number; hidden: boolean }) => core.categories.setHidden(a.id, a.hidden), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => core.categories.remove(id), onSuccess: done }),
  };
}
