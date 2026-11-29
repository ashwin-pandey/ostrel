import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, X } from 'lucide-react';
import { Download } from 'lucide-react';
import type { DownloadItem, BlockedBy } from '../../offline/types';
import { OFFLINE_DEFAULTS, useOffline } from '../../offline/types';
import { EmptyState } from '../../components/EmptyState';
import { PullToRefresh } from '../../components/PullToRefresh';
import { ScreenBar } from '../../components/ScreenBar';
import { formatBytes } from '../../lib/format';
import { useScrollVirtualizer } from '../../lib/use-scroll-virtualizer';
import { moreRoutes } from '../../routes';
import { useDownloads } from './useDownloads';

const ROW_HEIGHT = 64;

/** Exact copy of the block reasons (plan T4.6). */
const BLOCK_COPY: Record<Exclude<BlockedBy, null>, string> = {
  WIFI_ONLY: 'Waiting for Wi-Fi',
  OFFLINE: 'You are offline',
  STORAGE_FULL: 'Storage almost full. Free some space, then resume.',
  CAP_REACHED: 'Download cap reached. Raise the cap or delete downloads.',
  PAUSED: 'Paused',
};
/** The user has to act for these two; the others clear themselves. */
const NEEDS_RESUME = new Set<BlockedBy>(['STORAGE_FULL', 'CAP_REACHED']);

const percent = (i: DownloadItem) => (i.pageCount ? Math.min(100, Math.round((i.pagesDone / i.pageCount) * 100)) : null);

function useSetting<K extends 'downloadWifiOnly' | 'downloadCapBytes'>(key: K) {
  const core = useOffline();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['settings', key], queryFn: async () => ((await (core.settings.get as (k: string) => Promise<unknown>)(key)) ?? OFFLINE_DEFAULTS[key]) as (typeof OFFLINE_DEFAULTS)[K] });
  const set = (value: (typeof OFFLINE_DEFAULTS)[K]) => {
    client.setQueryData(['settings', key], value);
    void (core.settings.set as (k: string, v: unknown) => Promise<void>)(key, value).catch(() => client.invalidateQueries({ queryKey: ['settings', key] }));
  };
  return { value: query.data, set };
}

/** Downloads (mock 25): the queue with progress, Retry for failures, pause, the Wi-Fi rule and why it might be stopped. */
export function DownloadQueue() {
  const core = useOffline();
  const { items, status, ready } = useDownloads();
  const wifi = useSetting('downloadWifiOnly');
  const cap = useSetting('downloadCapBytes');
  const usage = useQuery({ queryKey: ['storage', 'usage'], queryFn: () => core.storage.usage() });

  const queue = items.filter((i) => i.state !== 'done');
  const done = items.length - queue.length;
  const { ref, scrollMargin, virtual } = useScrollVirtualizer(queue.length, ROW_HEIGHT);
  const waiting = status.running + status.queued;
  const totalBytes = items.reduce((n, i) => n + i.bytes, 0);
  const paused = status.blockedBy === 'PAUSED';

  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => Promise.all([usage.refetch()])}>
        <ScreenBar title="Downloads" back={{ to: moreRoutes.root, label: 'More' }} />
        <ul className="list">
          <li className="row">
            <label className="grow t" htmlFor="wifi-only">
              Wi-Fi only
            </label>
            <input id="wifi-only" type="checkbox" role="switch" className="switch" checked={wifi.value ?? true} onChange={(e) => wifi.set(e.target.checked)} aria-label="Wi-Fi only" />
          </li>
        </ul>

        {status.blockedBy ? (
          <div className="note note--info" role="status" aria-label="Queue status">
            <span>{BLOCK_COPY[status.blockedBy]}</span>
            {NEEDS_RESUME.has(status.blockedBy) ? (
              <button type="button" className="link-btn" onClick={() => core.downloads.resume()}>
                Resume
              </button>
            ) : null}
          </div>
        ) : null}

        {queue.length > 0 ? (
          <div className="dq-head">
            <span className="s">{`${waiting} queued${status.failed > 0 ? ` · ${status.failed} failed` : ''} · ${formatBytes(totalBytes)}`}</span>
            <button type="button" className="btn btn--sm btn--touch" onClick={() => (paused ? core.downloads.resume() : core.downloads.pause())}>
              {paused ? <Play size={16} strokeWidth={1.5} aria-hidden="true" /> : <Pause size={16} strokeWidth={1.5} aria-hidden="true" />}
              {paused ? 'Resume' : 'Pause'}
            </button>
          </div>
        ) : null}

        {ready && queue.length === 0 ? (
          <EmptyState Icon={Download} title="Nothing is downloading" text="Pick chapters on a series page and choose Download." />
        ) : (
          <ul ref={ref} className="dq-list" style={{ height: virtual.getTotalSize() }}>
            {virtual.getVirtualItems().map((row) => {
              const i = queue[row.index]!;
              const title = `${i.mangaTitle} · ${i.chapterName}`;
              const p = percent(i);
              return (
                <li key={row.key} data-index={row.index} ref={virtual.measureElement} className="dq-row" style={{ transform: `translateY(${row.start - scrollMargin}px)` }}>
                  <span className="grow">
                    <span className="t">{title}</span>
                    <span className="s">{i.sourceName}</span>
                    {i.state === 'failed' ? <span className="dq-reason">{`Failed: ${(i.error ?? 'unknown error').slice(0, 120)}`}</span> : null}
                  </span>
                  <span className="dq-actions">
                    {i.state === 'running' ? <span className="dq-state">{p === null ? 'Starting…' : `${p}%`}</span> : null}
                    {i.state === 'queued' ? <span className="dq-state">Queued</span> : null}
                    {i.state === 'failed' ? (
                      <button type="button" className="btn btn--sm btn--touch" aria-label={`Retry ${title}`} onClick={() => void core.downloads.retry([i.chapterId])}>
                        Retry
                      </button>
                    ) : null}
                    {i.state !== 'running' ? (
                      <button type="button" className="icon-btn" aria-label={`Cancel ${title}`} onClick={() => void core.downloads.cancel([i.chapterId])}>
                        <X size={18} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {done > 0 ? <p className="help">{`${done} chapter${done === 1 ? '' : 's'} downloaded`}</p> : null}
        {usage.data ? <p className="help">{`${formatBytes(usage.data.free)} free. Downloads stop at your storage cap (${formatBytes(cap.value ?? OFFLINE_DEFAULTS.downloadCapBytes)}).`}</p> : null}
      </PullToRefresh>
    </main>
  );
}
