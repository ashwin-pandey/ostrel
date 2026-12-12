import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { UpdateItem, UpdateStatus } from '../../offline/types';
import { useOffline } from '../../offline/types';

export const FEED_PAGE = 50;
const IDLE: UpdateStatus = { running: false, total: 0, done: 0, failed: 0 };

/** The progress of the library update; the feed is read again when a run ends. */
export function useUpdateStatus(): UpdateStatus {
  const core = useOffline();
  const client = useQueryClient();
  const [status, setStatus] = useState<UpdateStatus>(() => {
    try {
      return core.updates.status();
    } catch {
      return IDLE; // a Core whose updates are not built yet
    }
  });
  const running = useRef(status.running);
  useEffect(() => {
    try {
      return core.updates.subscribe((s) => {
        setStatus(s);
        if (running.current && !s.running) void client.invalidateQueries({ queryKey: ['updates', 'feed'] });
        running.current = s.running;
      });
    } catch {
      return;
    }
  }, [core, client]);
  return status;
}

/** New chapters of library series, newest first, a page at a time (the cursor is the `foundAt` of the last row). */
export function useFeed() {
  const core = useOffline();
  return useInfiniteQuery({
    queryKey: ['updates', 'feed'],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => core.updates.feed(pageParam === undefined ? { limit: FEED_PAGE, unreadOnly: true } : { before: pageParam, limit: FEED_PAGE, unreadOnly: true }),
    getNextPageParam: (last: UpdateItem[]) => (last.length >= FEED_PAGE ? last[last.length - 1]!.foundAt : undefined),
  });
}
