import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BrowsePage, GlobalSearchEvent } from '@ostrel/core';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { Cover } from '../../components/Cover';
import { ScreenBar } from '../../components/ScreenBar';
import { useOnline } from '../../lib/connectivity';
import { browseRoutes, mangaRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { SearchField } from '../../components/SearchField';
import { useSourceEntries } from './queries';

const MAX_PER_SOURCE = 20;

/** One source's section. A source can report valid titles and then an error (a partial result): both are kept. */
type Row = { sourceId: number; items: BrowsePage['items'] | null; error: boolean };

function addEvent(rows: Row[], event: GlobalSearchEvent): Row[] {
  const old = rows.find((r) => r.sourceId === event.sourceId) ?? { sourceId: event.sourceId, items: null, error: false };
  const row: Row = event.status === 'ok' ? { ...old, items: event.items } : { ...old, error: true };
  return [...rows.filter((r) => r.sourceId !== event.sourceId), row];
}

/**
 * Global search (mock 16): the installed sources are searched in turn. A source that cannot be reached shows its
 * own error row and never blocks the rest; leaving the screen stops the search.
 */
export function GlobalSearch() {
  const online = useOnline();
  const core = useCore();
  const entries = useSourceEntries();
  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const iterator = useRef<AsyncIterator<GlobalSearchEvent> | null>(null);

  useEffect(() => {
    if (query === null) return;
    let cancelled = false;
    setRows([]);
    setFailed(false);
    setSearching(true);
    (async () => {
      try {
        const it = core.browse.globalSearch(query, { pinnedOnly })[Symbol.asyncIterator]();
        iterator.current = it;
        for (;;) {
          const next = await it.next();
          if (cancelled || next.done) break;
          const event = next.value;
          setRows((all) => addEvent(all, event));
        }
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setSearching(false);
      }
    })();
    return () => {
      cancelled = true;
      void iterator.current?.return?.();
      iterator.current = null;
    };
  }, [core, query, pinnedOnly]);

  const nameOf = (id: number) => entries.data?.find((s) => s.id === id)?.name ?? `Source ${id}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (trimmed !== '') setQuery(trimmed);
  };

  return (
    <main className="screen">
      <ScreenBar title="Search" back={{ to: browseRoutes.sources, label: 'Browse' }} />
      <form onSubmit={submit}>
        <SearchField label="Search all sources" autoFocus value={text} onChange={setText} />
      </form>
      <div className="chips" role="group" aria-label="Which sources">
        <button type="button" className="chip-btn" aria-pressed={!pinnedOnly} onClick={() => setPinnedOnly(false)}>
          All sources
        </button>
        <button type="button" className="chip-btn" aria-pressed={pinnedOnly} onClick={() => setPinnedOnly(true)}>
          Pinned only
        </button>
      </div>
      {failed ? (
        <div className="note note--err" role="alert">
          <span>The search could not be started. Try again.</span>
        </div>
      ) : null}
      {rows.map((row) => {
        const name = nameOf(row.sourceId);
        const items = row.items ?? [];
        return (
          <section key={row.sourceId} aria-label={name}>
            <h2 className="sh">
              {name}
              {items.length > 0 ? <span className="sh__count">{items.length === 1 ? '1 result' : `${items.length} results`}</span> : null}
            </h2>
            {items.length > 0 ? (
              <div className="hs">
                {items.slice(0, MAX_PER_SOURCE).map((m) => (
                  <Link key={m.id} to={mangaRoutes.detail(m.id)} className="cover-link hs__item">
                    <Cover item={{ id: m.id, sourceId: m.sourceId, title: m.title, coverUrl: m.coverUrl }} />
                  </Link>
                ))}
              </div>
            ) : row.error ? null : (
              <p className="screen__hint">No results</p>
            )}
            {row.error ? (
              <div className="note note--err" role="alert">
                <span>{online ? 'This source could not be searched.' : "You're offline."}</span>
              </div>
            ) : null}
          </section>
        );
      })}
      {searching ? <Loader size={28} label="Searching" /> : null}
    </main>
  );
}
