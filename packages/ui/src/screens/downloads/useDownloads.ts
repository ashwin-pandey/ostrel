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
    // The services can throw at once (a Core whose queue is not built yet): that is an empty queue, never a crash.
    const status = (): QueueStatus => {
      try {
        return core.downloads.status();
      } catch {
        return EMPTY;
      }
    };
    const load = () => {
      timer.current = null;
      Promise.resolve()
        .then(() => core.downloads.list())
        .then(
          (items) => alive && setState({ items, status: status(), ready: true }),
          () => alive && setState((s) => ({ ...s, status: status(), ready: true })),
        );
    };
    load();
    let off = () => {};
    try {
      off = core.downloads.subscribe(() => {
        if (!timer.current) timer.current = setTimeout(load, COALESCE_MS);
      });
    } catch {
      /* no events from this Core */
    }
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
    try {
      return core.downloads.subscribe((e) => {
        if (e.type === 'done') void client.invalidateQueries({ queryKey: mangaKey(mangaId) });
      });
    } catch {
      return; // no events from this Core
    }
  }, [core, client, mangaId, mangaKey]);
}
