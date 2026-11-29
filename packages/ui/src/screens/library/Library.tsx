import { BookOpen, ListFilter, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import type { LibraryItem, LibraryQuery } from '@ostrel/core';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { Loading } from '../../components/Loading';
import type { CoverItem } from '../../components/Cover';
import { CoverGrid } from '../../components/CoverGrid';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { browseRoutes, moreRoutes } from '../../routes';
import { describeError } from '../browse/errors';
import { SearchField } from '../../components/SearchField';
import { useHideNsfw, usePkgRows, useSourceEntries } from '../browse/queries';
import { EmptyLibrary } from './EmptyLibrary';
import { LibraryFilterSheet } from './LibraryFilterSheet';
import { useCategories, useGridColumns, useLibrary } from './queries';

const toCover = (m: LibraryItem): CoverItem => ({ id: m.id, sourceId: m.sourceId, title: m.title, coverUrl: m.coverUrl, unread: m.unreadCount, downloaded: m.downloadedCount > 0 });

/** The Library (mocks 10 and 11): category tabs, the cover grid, and the filter, sort and display sheet. */
export function Library() {
  const [categoryId, setCategoryId] = useState<number | undefined>(undefined);
  const [filters, setFilters] = useState<LibraryQuery['filters']>({});
  const [sort, setSort] = useState<LibraryQuery['sort']>('lastRead');
  const [direction, setDirection] = useState<LibraryQuery['direction']>('desc');
  const [languages, setLanguages] = useState<string[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

  const hideNsfw = useHideNsfw();
  const columns = useGridColumns();
  const categories = useCategories();
  const pkgs = usePkgRows();
  const entries = useSourceEntries();
  // The languages the user can pick from are the ones of the installed sources.
  const installedLanguages = [...new Set((entries.data ?? []).map((s) => s.lang))].sort();

  const query: LibraryQuery = {
    filters,
    sort,
    direction,
    hideNsfw: hideNsfw.value ?? true,
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(languages.length > 0 ? { languages } : {}),
    ...(search.trim() !== '' ? { search: search.trim() } : {}),
  };
  const library = useLibrary(query, hideNsfw.settled && !pkgs.isPending);

  const narrowed = Object.keys(filters).length > 0 || languages.length > 0 || search.trim() !== '' || categoryId !== undefined;
  const reset = () => {
    setFilters({});
    setLanguages([]);
    setSearch('');
    setSearchOpen(false);
    setCategoryId(undefined);
  };

  // With no installed source the library cannot hold anything, whatever the library query says: this is the first run.
  if (!pkgs.isPending && pkgs.data?.length === 0) return <EmptyLibrary />;
  if (pkgs.isPending) return <main className="screen"><Loading label="Loading library" /></main>;

  const items = library.data;

  const visibleCategories = (categories.data ?? []).filter((c) => !c.hidden).sort((a, b) => a.sort - b.sort);
  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => library.refetch()}>
      <div className="large-row">
        <h1 className="large-title">Library</h1>
        <div className="large-row__actions">
          <button type="button" className="icon-btn" aria-label="Search library" aria-expanded={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
            <Search size={22} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button type="button" className="icon-btn" aria-label="Filter and sort" onClick={() => setSheetOpen(true)}>
            <ListFilter size={22} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>
      {searchOpen ? <SearchField label="Search library" autoFocus value={search} onChange={setSearch} /> : null}

      <div className="chips chips--scroll">
        <div role="group" aria-label="Categories" className="chips__group">
          <button type="button" className="chip-btn" aria-pressed={categoryId === undefined} onClick={() => setCategoryId(undefined)}>
            All{categoryId === undefined && items ? ` ${items.length}` : ''}
          </button>
          {visibleCategories.map((c) => (
            <button key={c.id} type="button" className="chip-btn" aria-pressed={categoryId === c.id} onClick={() => setCategoryId(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
        <Link to={moreRoutes.categories} className="chip-btn" aria-label="Edit categories">
          <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
        </Link>
      </div>

      {library.isError ? (
        <InlineError message={describeError(library.error)} onRetry={() => void library.refetch()} />
      ) : !items ? (
        <Loader />
      ) : items.length === 0 ? (
        narrowed ? (
          <EmptyState Icon={BookOpen} title="No series match" text="Nothing in your library fits these filters.">
            <button type="button" className="btn btn--block" onClick={reset}>
              Reset filters
            </button>
          </EmptyState>
        ) : (
          <EmptyState Icon={BookOpen} title="Your library is empty" text="Add series from a source you installed.">
            <Link to={browseRoutes.sources} className="btn btn--primary btn--block">
              Browse sources
            </Link>
          </EmptyState>
        )
      ) : (
        <CoverGrid items={items.map(toCover)} columns={columns.value} />
      )}

      {sheetOpen ? (
        <LibraryFilterSheet
          filters={filters}
          sort={sort}
          direction={direction}
          columns={columns.value}
          onFilters={setFilters}
          languages={installedLanguages}
          selectedLanguages={languages}
          onLanguages={setLanguages}
          onSort={setSort}
          onDirection={setDirection}
          onColumns={columns.set}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}
    </PullToRefresh>
    </main>
  );
}
