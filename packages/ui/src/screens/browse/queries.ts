import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InstallPlan, UpdatePlan } from '@ostrel/core';
import type { RepoKind } from '@ostrel/shared';
import { useCore } from '../../shell/CoreProvider';

/** All query keys in one place so mutations can invalidate precisely. */
export const keys = {
  repos: ['repos'] as const,
  available: (repoId: number) => ['available', repoId] as const,
  allAvailable: ['available'] as const,
  pkgRows: ['sources', 'pkgs'] as const,
  entries: ['sources', 'entries'] as const,
  languages: ['sources', 'languages'] as const,
  updates: ['sources', 'updates'] as const,
  installPlan: (repoId: number, pkgId: string) => ['plan', 'install', repoId, pkgId] as const,
  updatePlan: (pkgRowId: number) => ['plan', 'update', pkgRowId] as const,
  hideNsfw: ['settings', 'hideNsfw'] as const,
};

export function useRepos() {
  const core = useCore();
  return useQuery({ queryKey: keys.repos, queryFn: () => core.repos.list() });
}

export function useAvailable(repoId: number, enabled = true) {
  const core = useCore();
  return useQuery({ queryKey: keys.available(repoId), queryFn: () => core.sources.available(repoId), enabled });
}

export function usePkgRows() {
  const core = useCore();
  return useQuery({ queryKey: keys.pkgRows, queryFn: () => core.sources.list() });
}

export function useSourceEntries() {
  const core = useCore();
  return useQuery({ queryKey: keys.entries, queryFn: () => core.sources.listSources() });
}

/** Core throttles this to once a day; a failure must never hide the list, so callers ignore its error. */
export function useSourceUpdates() {
  const core = useCore();
  return useQuery({ queryKey: keys.updates, queryFn: () => core.sources.checkUpdates() });
}

export function useHideNsfw() {
  const core = useCore();
  const client = useQueryClient();
  const query = useQuery({ queryKey: keys.hideNsfw, queryFn: () => core.settings.get('hideNsfw') });
  const set = useMutation({
    mutationFn: (value: boolean) => core.settings.set('hideNsfw', value),
    onSuccess: (_d, value) => {
      client.setQueryData(keys.hideNsfw, value);
      // Lists that were fetched under the old value: catalogues do not hold the setting in their key.
      void client.invalidateQueries({ queryKey: ['catalogue'] });
      void client.invalidateQueries({ queryKey: ['library'] });
    },
  });
  return { value: query.data, ready: query.isSuccess, settled: query.isSuccess || query.isError, set: set.mutate };
}

/** The languages shown on the Sources tab (null: all of them), remembered between launches. */
export function useSourceLanguages() {
  const core = useCore();
  const client = useQueryClient();
  const query = useQuery({ queryKey: keys.languages, queryFn: () => core.settings.get('sourceLanguages') });
  const set = useMutation({
    mutationFn: (value: string[] | null) => core.settings.set('sourceLanguages', value),
    onSuccess: (_d, value) => client.setQueryData(keys.languages, value),
  });
  return { value: query.data, ready: query.isSuccess, set: set.mutate };
}

/** Core downloads and verifies the package here; the plan is dropped from the cache as soon as it is unused. */
export function useInstallPlan(repoId: number, pkgId: string | null) {
  const core = useCore();
  return useQuery<InstallPlan>({
    queryKey: keys.installPlan(repoId, pkgId ?? ''),
    queryFn: () => core.sources.planInstall(repoId, pkgId as string),
    enabled: pkgId !== null,
    staleTime: Infinity,
    gcTime: 0,
  });
}

export function useUpdatePlan(pkgRowId: number | null) {
  const core = useCore();
  return useQuery<UpdatePlan>({
    queryKey: keys.updatePlan(pkgRowId ?? -1),
    queryFn: () => core.sources.planUpdate(pkgRowId as number),
    enabled: pkgRowId !== null,
    staleTime: Infinity,
    gcTime: 0,
  });
}

/** A signed catalog is previewed with the address alone; an Android extension repository also names its kind. */
export function usePreviewRepo() {
  const core = useCore();
  return useMutation({ mutationFn: ({ url, kind }: { url: string; kind: RepoKind }) => (kind === 'apk' ? core.repos.preview(url, { kind: 'apk' }) : core.repos.preview(url)) });
}

export function useAddRepo() {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    // The second acknowledgement is only sent for an Android extension repository, and only the preview screen can reach this after both ticks.
    mutationFn: ({ url, kind }: { url: string; kind: RepoKind }) => (kind === 'apk' ? core.repos.add(url, { understood: true, understoodUnsandboxed: true }, { kind: 'apk' }) : core.repos.add(url, { understood: true })),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.repos }),
  });
}

export function useRemoveRepo() {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => core.repos.remove(id),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: keys.repos }), client.invalidateQueries({ queryKey: keys.allAvailable }), client.invalidateQueries({ queryKey: keys.entries }), client.invalidateQueries({ queryKey: keys.pkgRows })]),
  });
}

/**
 * Removes an installed package. Core refuses (UninstallBlockedError) while series of it are in the library; the downloaded
 * chapters and the reading history of series that are not in the library are kept.
 */
export function useUninstallSource() {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (pkgRowId: number) => core.sources.uninstall(pkgRowId),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.entries }),
        client.invalidateQueries({ queryKey: keys.pkgRows }),
        client.invalidateQueries({ queryKey: keys.updates }),
        client.invalidateQueries({ queryKey: keys.allAvailable }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ]),
  });
}

/** Takes every series of an installed package out of the library (so that the package can be removed). */
export function useRemoveSourceSeries() {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (pkgRowId: number) => core.library.removeAllFromSource(pkgRowId),
    onSuccess: () => client.invalidateQueries({ queryKey: ['library'] }),
  });
}

export function useRefreshRepos() {
  const core = useCore();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids: number[]) => {
      const results: ('ok' | 'key-changed')[] = [];
      for (const id of ids) results.push(await core.repos.refresh(id));
      return results;
    },
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: keys.repos }), client.invalidateQueries({ queryKey: keys.allAvailable })]),
  });
}

function useAfterSourceChange() {
  const client = useQueryClient();
  return () => Promise.all([client.invalidateQueries({ queryKey: keys.allAvailable }), client.invalidateQueries({ queryKey: keys.entries }), client.invalidateQueries({ queryKey: keys.pkgRows }), client.invalidateQueries({ queryKey: keys.updates })]);
}

export function useInstall() {
  const core = useCore();
  const after = useAfterSourceChange();
  return useMutation({ mutationFn: (plan: InstallPlan) => core.sources.install(plan, true), onSuccess: after });
}

export function useApplyUpdate() {
  const core = useCore();
  const after = useAfterSourceChange();
  // `approveWidening` is true only for a plan that widens what the source may do, and only reaches here after the user
  // has seen the added domains and permissions and ticked that they approve them (UpdateApproval).
  return useMutation({ mutationFn: (plan: UpdatePlan) => core.sources.applyUpdate(plan, true, { approveWidening: plan.requiresReapproval }), onSuccess: after });
}

/** A source's own settings (for an Android extension, its preference screen) with their current values. */
export function useSourcePreferences(sourceId: number, enabled = true) {
  const core = useCore();
  return useQuery({ queryKey: ['source-preferences', sourceId] as const, queryFn: () => core.sources.preferences(sourceId), enabled });
}
