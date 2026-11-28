import type { FilterDef, FilterValues, MangaPage, SManga } from '@ostrel/shared';
import type { BrowsePage, BrowseService, GlobalSearchEvent, LibraryService, SettingsService, SourceMethod, SourceService } from '../core-api';
import type { Ports } from '../ports';
import { SourceNotFoundError, SourceResultError } from '../sources/errors';

export type BrowseDeps = {
  /** Only `invoke` and `listSources` are used, so tests can script a source without a sandbox. */
  sources: Pick<SourceService, 'invoke' | 'listSources'>;
  library: Pick<LibraryService, 'upsertFromSource'>;
  /** When given, `hideNsfw` (default on) keeps mixed and nsfw sources out of browsing and global search, as in `library.list`. */
  settings?: Pick<SettingsService, 'get'>;
};

const EMPTY_PAGE: BrowsePage = { items: [], hasNext: false };

const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 8;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createBrowseService(ports: Pick<Ports, 'db'>, deps: BrowseDeps): BrowseService {
  const { db } = ports;
  const { sources, library, settings } = deps;
  const hidingNsfw = async (): Promise<boolean> => (settings ? await settings.get('hideNsfw') : false);
  // Filter definitions per source, tagged with the package version they came from (a new version may change them).
  const filterCache = new Map<number, { version: number; defs: Promise<FilterDef[]> }>();

  /** Stores what a source returned (it was already validated by the invoker) and flags what is in the library. */
  async function store(sourceId: number, items: SManga[]): Promise<BrowsePage['items']> {
    const out: BrowsePage['items'] = [];
    for (const item of items) out.push(await library.upsertFromSource(sourceId, item));
    return out;
  }

  /** A partial result keeps its valid items stored: they are real sightings even though the call failed. */
  async function listFrom(sourceId: number, method: SourceMethod, args: unknown[]): Promise<BrowsePage> {
    // A hidden source shows no titles and is not contacted at all.
    if ((await hidingNsfw()) && (await packageInfo(sourceId)).warning !== 'safe') return EMPTY_PAGE;
    let result: MangaPage;
    try {
      result = await sources.invoke<MangaPage>(sourceId, method, args);
    } catch (e) {
      if (e instanceof SourceResultError && e.partial.length > 0) await store(sourceId, e.partial as SManga[]);
      throw e;
    }
    return { items: await store(sourceId, result.items), hasNext: result.hasNext };
  }

  const popular = (sourceId: number, page: number) => listFrom(sourceId, 'getPopular', [page]);

  async function packageInfo(sourceId: number): Promise<{ version: number; warning: string }> {
    const [row] = await db.query<{ version: number; warning: string }>(
      'SELECT p.version AS version, p.content_warning AS warning FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id WHERE s.id = ?',
      [sourceId],
    );
    if (!row) throw new SourceNotFoundError(sourceId);
    return row;
  }

  /** One source's search, as the events it contributes to a global search. */
  async function searchEvents(sourceId: number, query: string): Promise<GlobalSearchEvent[]> {
    try {
      const result = await sources.invoke<MangaPage>(sourceId, 'search', [1, query, {}]);
      return [{ sourceId, status: 'ok', items: await store(sourceId, result.items) }];
    } catch (e) {
      const events: GlobalSearchEvent[] = [];
      if (e instanceof SourceResultError && e.partial.length > 0) {
        try {
          events.push({ sourceId, status: 'ok', items: await store(sourceId, e.partial as SManga[]) });
        } catch {
          /* the error event below still tells the user */
        }
      }
      events.push({ sourceId, status: 'error', message: messageOf(e) });
      return events;
    }
  }

  return {
    popular,

    latest: (sourceId, page) => listFrom(sourceId, 'getLatest', [page]),

    search(sourceId, page, query, filters: FilterValues) {
      if (query.trim() === '' && Object.keys(filters).length === 0) return popular(sourceId, page);
      return listFrom(sourceId, 'search', [page, query, filters]);
    },

    async filters(sourceId) {
      const { version } = await packageInfo(sourceId);
      const cached = filterCache.get(sourceId);
      if (cached && cached.version === version) return cached.defs;
      const defs = sources.invoke<FilterDef[]>(sourceId, 'getFilters', []);
      const entry = { version, defs };
      filterCache.set(sourceId, entry);
      // A failure is not remembered: the next request asks the source again.
      defs.catch(() => {
        if (filterCache.get(sourceId) === entry) filterCache.delete(sourceId);
      });
      return defs;
    },

    async *globalSearch(query, opts = {}) {
      const q = query.trim();
      if (q === '') return;
      const hide = await hidingNsfw();
      const targets = (await sources.listSources()).filter((s) => s.enabled && (!opts.pinnedOnly || s.pinned) && (!hide || s.contentWarning === 'safe'));
      const limit = Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(opts.concurrency ?? DEFAULT_CONCURRENCY)));

      const queue: GlobalSearchEvent[] = [];
      let wake: (() => void) | null = null;
      let stopped = false;
      let next = 0;
      let running = Math.min(limit, targets.length);
      const notify = () => {
        const w = wake;
        wake = null;
        w?.();
      };

      // Each worker takes the next source until none is left or the consumer has gone. A call that is already
      // running cannot be cancelled; its result is simply dropped.
      const worker = async () => {
        while (!stopped && next < targets.length) {
          const source = targets[next++]!;
          const events = await searchEvents(source.id, q);
          if (stopped) break;
          queue.push(...events);
          notify();
        }
        running--;
        notify();
      };
      for (let i = 0; i < running; i++) void worker();

      try {
        for (;;) {
          const event = queue.shift();
          if (event) {
            yield event;
            continue;
          }
          if (running === 0) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        stopped = true;
      }
    },
  };
}
