import { BusyButton } from '../../components/BusyButton';
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { History as HistoryIcon, Play, Search, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HistoryItem } from '@ostrel/core';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { Sheet } from '../../components/Sheet';
import { formatDate } from '../../lib/format';
import { mangaRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { describeError } from '../browse/errors';

const PAGE = 50;
const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function dayLabel(ms: number, now: number): string {
  if (dayKey(ms) === dayKey(now)) return 'Today';
  if (dayKey(ms) === dayKey(now - 86_400_000)) return 'Yesterday';
  return formatDate(ms);
}

type Cache = InfiniteData<HistoryItem[], number | undefined>;

/** Reading history by day with resume (mock 24). Clearing and incognito live behind the trash button and in Settings. */
export function History() {
  const core = useCore();
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);

  const key = ['history', search] as const;
  const list = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as number | undefined,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => core.history.list({ limit: PAGE, ...(search ? { search } : {}), ...(pageParam !== undefined ? { before: pageParam } : {}) }),
    getNextPageParam: (last) => (last.length < PAGE ? undefined : last[last.length - 1]!.readAt),
  });

  const edit = (fn: (items: HistoryItem[]) => HistoryItem[]) => client.setQueriesData<Cache>({ queryKey: ['history'] }, (old) => (old ? { ...old, pages: old.pages.map(fn) } : old));
  const remove = useMutation({ mutationFn: (id: number) => core.history.remove(id), onSuccess: (_d, id) => edit((items) => items.filter((i) => i.id !== id)) });
  const clear = useMutation({
    mutationFn: () => core.history.clear(),
    onSuccess: () => {
      edit(() => []);
      setConfirmClear(false);
    },
  });

  const items = list.data?.pages.flat();
  const now = Date.now();
  const groups: { label: string; items: HistoryItem[] }[] = [];
  for (const item of items ?? []) {
    const label = dayLabel(item.readAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }

  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => list.refetch()}>
      <div className="large-row">
        <h1 className="large-title">History</h1>
        <div className="large-row__actions">
          <button type="button" className="icon-btn" aria-label="Clear history" onClick={() => setConfirmClear(true)}>
            <Trash2 size={22} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>
      <input type="search" className="search" aria-label="Search history" placeholder="Search history" value={text} onChange={(e) => setText(e.target.value)} />

      {list.isError && !items ? (
        <InlineError message={describeError(list.error)} onRetry={() => void list.refetch()} />
      ) : !items ? (
        <Loader />
      ) : items.length === 0 ? (
        search ? <EmptyState Icon={Search} title="No matches" text="Nothing in your history has that title." /> : <EmptyState Icon={HistoryIcon} title="Nothing read yet" text="Chapters you read will show up here." />
      ) : (
        <>
          {remove.isError ? <InlineError message="Could not remove that entry. Try again." /> : null}
          {groups.map((g) => (
            <section key={g.label}>
              <h2 className="sh">{g.label}</h2>
              <ul className="history-list" aria-label={g.label}>
                {g.items.map((i) => (
                  <li key={i.id} className="crow">
                    <div className={`cv cv--sm cv--c${i.mangaId % 6}`} aria-hidden="true">
                      <span className="cv__letter">{(i.mangaTitle.trim()[0] ?? '?').toUpperCase()}</span>
                    </div>
                    <div className="crow__text">
                      <Link to={mangaRoutes.detail(i.mangaId)} className="t">
                        {i.mangaTitle}
                      </Link>
                      <span className="s">
                        {i.chapterName} · {timeOf(i.readAt)}
                      </span>
                    </div>
                    <Link to={mangaRoutes.read(i.mangaId, i.chapterId)} className="icon-btn" aria-label={`Resume ${i.mangaTitle}, ${i.chapterName}`}>
                      <Play size={20} strokeWidth={1.5} aria-hidden="true" />
                    </Link>
                    <button type="button" className="icon-btn" aria-label={`Remove ${i.mangaTitle} from history`} disabled={remove.isPending} onClick={() => remove.mutate(i.id)}>
                      <X size={18} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {list.hasNextPage ? (
            <button type="button" className="btn btn--block" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              Load more
            </button>
          ) : null}
        </>
      )}

      {confirmClear ? (
        <Sheet title="Clear all history?" subtitle="This removes every entry. Your library and reading progress stay." onClose={clear.isPending ? undefined : () => setConfirmClear(false)}>
          {clear.isError ? <InlineError message="Could not clear history. Try again." /> : null}
          <div className="btns">
            <button type="button" className="btn" disabled={clear.isPending} onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
            <BusyButton pending={clear.isPending} className="btn btn--danger" onClick={() => clear.mutate()}>
              Clear
            </BusyButton>
          </div>
        </Sheet>
      ) : null}
    </PullToRefresh>
    </main>
  );
}
