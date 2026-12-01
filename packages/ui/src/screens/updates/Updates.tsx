import { useMutation } from '@tanstack/react-query';
import { BellOff, CircleCheck, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import type { UpdateItem } from '../../offline/types';
import { useOffline } from '../../offline/types';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { Loading } from '../../components/Loading';
import { formatDate } from '../../lib/format';
import { mangaRoutes } from '../../routes';
import { describeError } from '../browse/errors';
import { UpdatesBanner } from './UpdatesBanner';
import { useFeed, useUpdateStatus } from './useUpdates';

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
function dayLabel(ms: number, now: number): string {
  if (dayKey(ms) === dayKey(now)) return 'Today';
  if (dayKey(ms) === dayKey(now - 86_400_000)) return 'Yesterday';
  return formatDate(ms);
}

type Row = { mangaId: number; title: string; sourceName: string; items: UpdateItem[] };
type Day = { key: string; label: string; rows: Row[] };

/** One row per series per day (mock 23: "Ch. 12, Ch. 11 · Sample Reader"), days newest first. */
function group(items: UpdateItem[], now: number): Day[] {
  const days: Day[] = [];
  for (const item of items) {
    const key = dayKey(item.foundAt);
    let day = days.find((d) => d.key === key);
    if (!day) days.push((day = { key, label: dayLabel(item.foundAt, now), rows: [] }));
    const row = day.rows.find((r) => r.mangaId === item.mangaId);
    if (row) row.items.push(item);
    else day.rows.push({ mangaId: item.mangaId, title: item.mangaTitle, sourceName: item.sourceName, items: [item] });
  }
  return days;
}

/** The chapter a row opens: the oldest unread one of that day, else the oldest. */
function target(row: Row): UpdateItem {
  const oldestFirst = [...row.items].sort((a, b) => a.foundAt - b.foundAt);
  return oldestFirst.find((i) => !i.read) ?? oldestFirst[0]!;
}

/** The Updates tab (mock 23): new chapters of library series grouped by day, with the progress of the library update. */
export function Updates() {
  const core = useOffline();
  const status = useUpdateStatus();
  const feed = useFeed();
  const run = useMutation({ mutationFn: () => core.updates.run({ trigger: 'manual' }), onSuccess: () => void feed.refetch() });

  // Only unread chapters: core is asked for those, and one that was read since the list was fetched is left out too.
  const items = (feed.data?.pages ?? []).flat().filter((i) => !i.read);
  const days = group(items, Date.now());
  const busy = run.isPending || status.running;
  const result = run.data;

  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => run.mutateAsync().catch(() => undefined)}>
        <div className="large-row">
          <h1 className="large-title">Updates</h1>
          <div className="large-row__actions">
            <button type="button" className="icon-btn" aria-label="Update library" disabled={busy} onClick={() => run.mutate()}>
              <RefreshCw size={22} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
        <UpdatesBanner status={status} />

        {run.isError ? <InlineError message={describeError(run.error)} /> : null}
        {result?.stoppedBy === 'offline' ? (
          <div className="note note--info" role="status">
            <span>You're offline. Showing the last updates.</span>
          </div>
        ) : result && !status.running ? (
          <p className="detail__status" role="status">
            {result.newChapters === 0 ? 'Library is up to date' : `${result.newChapters} new chapter${result.newChapters === 1 ? '' : 's'}`}
          </p>
        ) : null}

        {feed.isError && items.length === 0 ? <InlineError message={describeError(feed.error)} onRetry={() => void feed.refetch()} /> : null}
        {feed.isPending ? <Loading label="Loading updates" /> : null}
        {feed.isSuccess && items.length === 0 ? <EmptyState Icon={BellOff} title="No new chapters yet" text="New chapters of the series in your library show up here after the library updates." /> : null}

        {days.map((day) => (
          <section key={day.key} aria-label={day.label}>
            <h2 className="sh">{day.label}</h2>
            <ul className="list">
              {day.rows.map((row) => {
                const t = target(row);
                const allRead = row.items.every((i) => i.read);
                const allDownloaded = row.items.every((i) => i.downloaded);
                return (
                  <li key={row.mangaId} className={`urow${allRead ? ' urow--read' : ''}`}>
                    <Link to={mangaRoutes.read(row.mangaId, t.chapterId)} className="row">
                      <span className="tile" aria-hidden="true">
                        {(row.title.trim()[0] ?? '?').toUpperCase()}
                      </span>
                      <span className="grow">
                        <span className="t">{row.title}</span>
                        <span className="s">{`${row.items.map((i) => i.chapterName).join(', ')} · ${row.sourceName}`}</span>
                      </span>
                      {allDownloaded ? <CircleCheck size={20} strokeWidth={1.5} role="img" aria-label="Downloaded" style={{ color: 'var(--leaf-500)' }} /> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

        {feed.hasNextPage ? (
          <div className="load-more">
            <button type="button" className="btn" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
              Load more
            </button>
          </div>
        ) : null}
      </PullToRefresh>
    </main>
  );
}
