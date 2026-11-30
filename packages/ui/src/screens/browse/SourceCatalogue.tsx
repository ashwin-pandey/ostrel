import { Loading } from '../../components/Loading';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Compass, Search, Settings, ShieldAlert } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import type { FilterValues } from '@ostrel/shared';
import { Link, useParams, useSearchParams } from 'react-router';
import { Loader } from '../../brand/Loader';
import type { CoverItem } from '../../components/Cover';
import { CoverGrid } from '../../components/CoverGrid';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { InlineError } from '../../components/InlineError';
import { SearchField } from '../../components/SearchField';
import { PullToRefresh } from '../../components/PullToRefresh';
import { ScreenBar } from '../../components/ScreenBar';
import { useNearEnd } from '../../lib/use-near-end';
import { useVerifying, VerifyingNote } from '../../lib/use-verifying';
import { browseRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { describeError } from './errors';
import { usePkgRows, useSourceEntries } from './queries';
import { SourceFilters } from './SourceFilters';

type Tab = 'popular' | 'latest';

/** One source's catalogue (mocks 14 and 15): Popular, Latest and Filter, with search and infinite scroll. */
export function SourceCatalogue() {
  const core = useCore();
  const sourceId = Number(useParams().sourceId);
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'latest' ? 'latest' : 'popular';
  const [searchOpen, setSearchOpen] = useState(false);
  const [text, setText] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [filters, setFilters] = useState<FilterValues>({});
  const [filtersOpen, setFiltersOpen] = useState(false);

  const verifying = useVerifying(sourceId);
  const entries = useSourceEntries();
  const pkgs = usePkgRows();
  const name = entries.data?.find((s) => s.id === sourceId)?.name ?? 'Source';
  const pkgRowId = entries.data?.find((s) => s.id === sourceId)?.pkgRowId;
  const keyRepoId = pkgs.data?.find((p) => p.id === pkgRowId)?.repoId ?? null;
  const searching = submitted !== '' || Object.keys(filters).length > 0;

  const defs = useQuery({ queryKey: ['filters', sourceId], queryFn: () => core.browse.filters(sourceId), enabled: filtersOpen, staleTime: Infinity });
  const list = useInfiniteQuery({
    queryKey: ['catalogue', sourceId, searching ? ['search', submitted, filters] : tab],
    initialPageParam: 1,
    // Pages are real requests to a source: coming back to the screen shortly after must not ask again (pull to refresh or Retry does).
    staleTime: 5 * 60_000,
    queryFn: ({ pageParam }) => (searching ? core.browse.search(sourceId, pageParam, submitted, filters) : tab === 'latest' ? core.browse.latest(sourceId, pageParam) : core.browse.popular(sourceId, pageParam)),
    getNextPageParam: (last, pages) => (last.hasNext ? pages.length + 1 : undefined),
  });

  const busy = useRef(false);
  const loadMore = () => {
    if (!list.hasNextPage || busy.current) return;
    busy.current = true;
    void list.fetchNextPage().finally(() => {
      busy.current = false;
    });
  };
  const sentinel = useNearEnd(loadMore, list.hasNextPage === true, list.data?.pages.length);

  const seen = new Set<number>();
  const items: CoverItem[] = [];
  for (const p of list.data?.pages ?? [])
    for (const m of p.items)
      if (!seen.has(m.id)) {
        seen.add(m.id);
        items.push({ id: m.id, sourceId: m.sourceId, title: m.title, coverUrl: m.coverUrl, inLibrary: m.inLibrary, lang: undefined });
      }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(text.trim());
  };

  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => list.refetch()}>
      <ScreenBar
        title={name}
        back={{ to: browseRoutes.sources, label: 'Browse' }}
        actions={
          <>
            <Link to={browseRoutes.sourceSettings(sourceId)} className="icon-btn" aria-label="Source settings">
              <Settings size={22} strokeWidth={1.5} aria-hidden="true" />
            </Link>
            <button type="button" className="icon-btn" aria-label="Search this source" aria-expanded={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
              <Search size={22} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </>
        }
      />
      {searchOpen ? (
        <form onSubmit={submit}>
          <SearchField label="Search this source" autoFocus value={text} onChange={setText} />
        </form>
      ) : null}
      <div className="seg" role="tablist" aria-label="Catalogue">
        {(['popular', 'latest'] as Tab[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'on' : undefined} onClick={() => setParams({ tab: t })}>
            {t === 'popular' ? 'Popular' : 'Latest'}
          </button>
        ))}
        <button type="button" role="tab" aria-selected="false" onClick={() => setFiltersOpen(true)}>
          Filter
        </button>
      </div>

      {verifying ? <VerifyingNote /> : null}
      {list.isError && list.error instanceof Error && list.error.name === 'RepoKeyChangedError' ? (
        <div role="alert">
          <EmptyState Icon={ShieldAlert} title="Signing key changed" text={describeError(list.error)}>
            {keyRepoId !== null ? (
              <Link to={browseRoutes.repo(keyRepoId)} className="btn btn--block">
                Review repository
              </Link>
            ) : null}
          </EmptyState>
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} sourceId={sourceId} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading series" />
      ) : items.length === 0 ? (
        <EmptyState Icon={Compass} title="Nothing here" text={searching ? 'No series match this search.' : 'This source returned no series.'} />
      ) : (
        <>
          <CoverGrid items={items} dimInLibrary />
          {list.hasNextPage ? (
            <div ref={sentinel.ref} data-testid="end-sentinel" className="load-more">
              {sentinel.supported ? list.isFetchingNextPage ? <Loader size={28} /> : null : (
                <button type="button" className="btn" onClick={loadMore}>
                  Load more
                </button>
              )}
            </div>
          ) : null}
        </>
      )}

      {filtersOpen && defs.isPending ? <Loading label="Loading filters" /> : null}
      {filtersOpen && defs.isError ? <InlineError message={describeError(defs.error)} /> : null}
      {filtersOpen && defs.data && defs.data.length === 0 ? (
        <div className="note note--info" role="status">
          <span>This source does not offer any filters.</span>
        </div>
      ) : null}
      {filtersOpen && defs.data && defs.data.length > 0 ? (
        <SourceFilters
          defs={defs.data}
          values={filters}
          onClose={() => setFiltersOpen(false)}
          onReset={() => {
            setFilters({});
            setFiltersOpen(false);
          }}
          onApply={(values) => {
            setFilters(values);
            setFiltersOpen(false);
          }}
        />
      ) : null}
    </PullToRefresh>
    </main>
  );
}
