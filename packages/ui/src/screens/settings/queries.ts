import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePlatform } from '../../platform/Platform';
import { useCore } from '../../shell/CoreProvider';

export const settingsKeys = {
  installStatus: ['platform', 'installStatus'] as const,
  ownerToggle: ['settings', 'installStatusVisible'] as const,
};

/** The install expiry; `null` data means "no install profile". A failure counts as "nothing to show". */
export function useInstallStatus() {
  const platform = usePlatform();
  return useQuery({
    queryKey: settingsKeys.installStatus,
    queryFn: async () => {
      try {
        return await platform.installStatus();
      } catch {
        return null;
      }
    },
    refetchInterval: 60_000,
  });
}

export function useOwnerToggle() {
  const core = useCore();
  const client = useQueryClient();
  const query = useQuery({ queryKey: settingsKeys.ownerToggle, queryFn: () => core.settings.get('installStatusVisible') });
  const set = useMutation({
    mutationFn: (value: boolean) => core.settings.set('installStatusVisible', value),
    onSuccess: (_d, value) => client.setQueryData(settingsKeys.ownerToggle, value),
  });
  return { value: query.data, loaded: query.isSuccess, set: set.mutate };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Exports the backup through core and hands it to the share sheet. */
export function useCreateBackup() {
  const core = useCore();
  const platform = usePlatform();
  return useMutation({
    mutationFn: async () => {
      const bytes = await core.backup.export();
      const d = new Date();
      await platform.shareFile({ name: `ostrel-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`, mime: 'application/json', bytes });
    },
  });
}
