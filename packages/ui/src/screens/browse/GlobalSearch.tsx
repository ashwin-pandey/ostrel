import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { GlobalSearchEvent } from '@ostrel/core';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { Cover } from '../../components/Cover';
import { ScreenBar } from '../../components/ScreenBar';
import { useOnline } from '../../lib/connectivity';
import { browseRoutes, mangaRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { useSourceEntries } from './queries';

const MAX_PER_SOURCE = 20;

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
  const [events, setEvents] = useState<GlobalSearchEvent[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const iterator = useRef<AsyncIterator<GlobalSearchEvent> | null>(null);

  useEffect(() => {
    if (query === null) return;
    let cancelled = false;
    setEvents([]);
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
          setEvents((all) => [...all.filter((e) => e.sourceId !== event.sourceId), event]);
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
        <input type="search" className="search" aria-label="Search all sources" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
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
      {events.map((event) => {
        const name = nameOf(event.sourceId);
        return (
          <section key={event.sourceId} aria-label={name}>
            <h2 className="sh">
              {name}
              {event.status === 'ok' && event.items.length > 0 ? <span className="sh__count">{event.items.length === 1 ? '1 result' : `${event.items.length} results`}</span> : null}
            </h2>
            {event.status === 'error' ? (
              <div className="note note--err" role="alert">
                <span>{online ? 'This source could not be searched.' : "You're offline."}</span>
              </div>
            ) : event.items.length === 0 ? (
              <p className="screen__hint">No results</p>
            ) : (
              <div className="hs">
                {event.items.slice(0, MAX_PER_SOURCE).map((m) => (
                  <Link key={m.id} to={mangaRoutes.detail(m.id)} className="cover-link hs__item">
                    <Cover item={{ id: m.id, sourceId: m.sourceId, title: m.title, coverUrl: m.coverUrl }} />
                  </Link>
                ))}
              </div>
            )}
          </section>
        );
      })}
      {searching ? <Loader size={28} label="Searching" /> : null}
    </main>
  );
}
