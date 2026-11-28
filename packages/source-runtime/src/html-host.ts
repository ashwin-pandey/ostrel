import { load, type CheerioAPI } from 'cheerio/slim';
import type { HostApi, HostCallContext } from './types';

/** Largest HTML document a source may parse (UTF-16 code units). */
export const MAX_HTML_CHARS = 5 * 1024 * 1024;
/** Most nodes one `select` may return, and most handles one call may hold. */
export const MAX_SELECT_RESULTS = 10_000;
export const MAX_HANDLES_PER_CALL = 50_000;

/**
 * Deepest element nesting a source may parse (browsers cap theirs at 512 too). Parsing deeply nested markup is
 * quadratic and `text()` overflows the stack, so the depth is checked with a linear scan before parsing starts.
 */
export const MAX_HTML_DEPTH = 512;

/** Elements that never take children, and elements whose end tag is optional (so repeats do not nest in HTML). */
const NO_NESTING = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'option', 'optgroup', 'rt', 'rp', 'colgroup']);

function tooDeep(doc: string): boolean {
  let depth = 0;
  for (const m of doc.matchAll(/<(!--[\s\S]*?--|\/?)([a-zA-Z][^\s/>]*)?/g)) {
    if (m[1] !== '' && m[1] !== '/') continue; // a comment
    const name = m[2]?.toLowerCase();
    if (!name) continue;
    if (m[1] === '/') depth = Math.max(0, depth - 1);
    else if (!NO_NESTING.has(name) && ++depth > MAX_HTML_DEPTH) return true;
  }
  return false;
}

/** What cheerio accepts as an element (its node type comes from a transitive package, so it is derived here). */
type CheerioNode = Exclude<Parameters<CheerioAPI>[0], string | null | undefined>;
type Entry = { $: CheerioAPI; node: CheerioNode | null };

/**
 * The `html` namespace as worker-local host functions backed by cheerio (slim, parse5): parsing and selecting run in
 * the worker, so they never block the UI thread and need no round trip to the main thread. Returns a factory because
 * each call needs its own handle table: a handle is only valid in the call that made it and is dropped when the call's
 * signal aborts (the worker aborts it when the call ends). The guest sees handles only through the frozen wrapper from
 * html-prelude.ts; it never receives a parsed object.
 */
export function createHtmlHost(): () => HostApi {
  return () => {
    const nonce = Math.random().toString(36).slice(2, 10);
    const table = new Map<string, Entry>();
    let counter = 0;
    let watching = false;

    const live = (ctx: HostCallContext) => {
      if (ctx.signal.aborted) {
        table.clear();
        throw new Error('invalid html handle: the call has ended');
      }
      if (!watching) {
        watching = true;
        ctx.signal.addEventListener('abort', () => table.clear());
      }
    };
    const issue = (entry: Entry): string => {
      if (table.size >= MAX_HANDLES_PER_CALL) throw new Error('too many html nodes in one call');
      const handle = `h${nonce}:${++counter}`;
      table.set(handle, entry);
      return handle;
    };
    const get = (handle: unknown): Entry => {
      const entry = typeof handle === 'string' ? table.get(handle) : undefined;
      if (!entry) throw new Error('invalid html handle');
      return entry;
    };
    const target = ({ $, node }: Entry) => (node === null ? $.root() : $(node));

    return {
      html: {
        parse: (ctx, doc: unknown) => {
          live(ctx);
          if (typeof doc !== 'string') throw new Error('html.parse needs a string');
          if (doc.length > MAX_HTML_CHARS) throw new Error('html document is too large (limit 5 MB)');
          if (tooDeep(doc)) throw new Error(`html document is nested too deeply (limit ${MAX_HTML_DEPTH} levels)`);
          return issue({ $: load(doc), node: null });
        },
        select: (ctx, handle: unknown, css: unknown) => {
          live(ctx);
          const entry = get(handle);
          if (typeof css !== 'string') throw new Error('invalid selector');
          let found: CheerioNode[];
          try {
            found = target(entry).find(css).toArray() as CheerioNode[];
          } catch (e) {
            throw new Error(`invalid selector "${css.slice(0, 80)}": ${e instanceof Error ? e.message.slice(0, 120) : 'not understood'}`, { cause: e });
          }
          if (found.length > MAX_SELECT_RESULTS) throw new Error(`too many matches (${found.length}); narrow the selector`);
          return found.map((node) => issue({ $: entry.$, node }));
        },
        text: (ctx, handle: unknown) => {
          live(ctx);
          return target(get(handle)).text();
        },
        attr: (ctx, handle: unknown, name: unknown) => {
          live(ctx);
          const entry = get(handle);
          if (typeof name !== 'string') throw new Error('attribute name must be a string');
          return entry.node === null ? null : (entry.$(entry.node).attr(name) ?? null);
        },
        html: (ctx, handle: unknown) => {
          live(ctx);
          return target(get(handle)).html() ?? '';
        },
      },
    };
  };
}
