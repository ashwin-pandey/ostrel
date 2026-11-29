import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useOffline, type DownloadItem, type QueueStatus } from '../../offline/types';

const EMPTY: QueueStatus = { running: 0, queued: 0, failed: 0, blockedBy: null };
/** Progress events can arrive many times a second: the lists are read again at most this often. */
const COALESCE_MS = 150;

/** The queue and its status, kept current from the service's events. */
export function useDownloads(): { items: DownloadItem[]; status: QueueStatus; ready: boolean } {
  const core = useOffline();
  const [state, setState] = useState<{ items: DownloadItem[]; status: QueueStatus; ready: boolean }>({ items: [], status: EMPTY, ready: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    // A Core without the Phase 4 services (an older build, a screen test) simply has an empty queue.
    if (!core.downloads) {
      setState({ items: [], status: EMPTY, ready: true });
      return;
    }
    const load = () => {
      timer.current = null;
      core.downloads.list().then(
        (items) => alive && setState({ items, status: core.downloads.status(), ready: true }),
        () => alive && setState((s) => ({ ...s, status: core.downloads.status(), ready: true })),
      );
    };
    load();
    const off = core.downloads.subscribe(() => {
      if (!timer.current) timer.current = setTimeout(load, COALESCE_MS);
    });
    return () => {
      alive = false;
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [core]);

  return state;
}

/** Refreshes one series' chapter list when a download of it finishes, so its check mark appears. */
export function useRefreshOnDownloaded(mangaId: number, mangaKey: (id: number) => readonly unknown[]) {
  const core = useOffline();
  const client = useQueryClient();
  useEffect(() => {
    if (!core.downloads) return;
    return core.downloads.subscribe((e) => {
      if (e.type === 'done') void client.invalidateQueries({ queryKey: mangaKey(mangaId) });
    });
  }, [core, client, mangaId, mangaKey]);
}
