// The website the network example source scrapes, as a pure request handler (Node side; never bundled into a package).
// It serves list pages, a series page, a chapter list, a page list, tiny images that insist on a Referer, and a slow
// series, and it records when each request started and finished so tests can prove two calls overlapped.

export const FIXTURE_HOST = 'fixture.example.invalid';
const SITE = `https://${FIXTURE_HOST}`;

export type SiteRequest = { method: string; pathAndQuery: string; headers: Record<string, string> };
export type SiteReply = { status: number; headers: Record<string, string[]>; body: Uint8Array };
export type SiteLogEntry = { path: string; start: number; end: number };

type Series = { slug: string; title: string; author: string; status: 'Ongoing' | 'Completed'; genres: string[]; chapters: number; slow?: boolean };

export const SERIES: Series[] = [
  { slug: 'one', title: 'Series One', author: 'Author A', status: 'Ongoing', genres: ['Action', 'Drama'], chapters: 3 },
  { slug: 'two', title: 'Series Two', author: 'Author B', status: 'Completed', genres: ['Comedy'], chapters: 2 },
  { slug: 'three', title: 'Series Three', author: 'Author C', status: 'Ongoing', genres: ['Fantasy'], chapters: 4 },
  { slug: 'four', title: 'Series Four', author: 'Author D', status: 'Completed', genres: ['Mystery'], chapters: 1 },
  { slug: 'five', title: 'Series Five', author: 'Author E', status: 'Ongoing', genres: ['Sport'], chapters: 5 },
  { slug: 'slow', title: 'Slow Series', author: 'Author S', status: 'Ongoing', genres: ['Slice of life'], chapters: 2, slow: true },
];

export const SLOW_MS = 250;
export const PAGE_SIZE = 2;
/** A 1x1 transparent PNG. */
export const TINY_PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));

const enc = new TextEncoder();
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const page = (body: string) => `<!doctype html><html><head><title>Fixture</title><script>globalThis.pwned = 1</script></head><body>${body}</body></html>`;
const reply = (status: number, body: string | Uint8Array, type = 'text/html; charset=utf-8'): SiteReply => ({
  status,
  headers: { 'content-type': [type] },
  body: typeof body === 'string' ? enc.encode(body) : body,
});

function list(items: Series[], pageNo: number, base: string): string {
  const start = (pageNo - 1) * PAGE_SIZE;
  const shown = items.slice(start, start + PAGE_SIZE);
  const rows = shown.map((s) => `<li><a class="title" href="/series/${s.slug}">${esc(s.title)}</a><img class="cover" src="/covers/${s.slug}.png"></li>`).join('');
  const next = start + PAGE_SIZE < items.length ? `<a class="next" href="${base}page=${pageNo + 1}">Next</a>` : '';
  return page(`<ul class="series">${rows}</ul>${next}`);
}

export function createFixtureSite(opts: { requireReferer?: boolean } = {}) {
  const log: SiteLogEntry[] = [];
  const requireReferer = opts.requireReferer ?? true;

  async function handle(req: SiteRequest): Promise<SiteReply> {
    const url = new URL(req.pathAndQuery, SITE);
    const path = url.pathname;
    const q = url.searchParams;
    const entry: SiteLogEntry = { path: req.pathAndQuery, start: Date.now(), end: 0 };
    log.push(entry);
    try {
      const pageNo = Math.max(1, Number(q.get('page')) || 1);
      if (path === '/popular') return reply(200, list(SERIES, pageNo, '/popular?'));
      if (path === '/latest') return reply(200, list([...SERIES].reverse(), pageNo, '/latest?'));
      if (path === '/search') {
        const needle = (q.get('q') ?? '').toLowerCase();
        const status = q.get('status');
        const found = SERIES.filter((s) => s.title.toLowerCase().includes(needle) && (!status || s.status.toLowerCase() === status));
        return reply(200, list(found, pageNo, `/search?q=${encodeURIComponent(q.get('q') ?? '')}&${status ? `status=${status}&` : ''}`));
      }
      const m = /^\/series\/([a-z]+)(?:\/(chapters|ch-(\d+)))?$/.exec(path);
      const series = m ? SERIES.find((s) => s.slug === m[1]) : undefined;
      if (m && series) {
        if (series.slow) await new Promise((r) => setTimeout(r, SLOW_MS));
        if (m[2] === undefined) {
          const genres = series.genres.map((g) => `<a class="genre">${esc(g)}</a>`).join('');
          return reply(200, page(`<h1 class="title">${esc(series.title)}</h1><p class="author">${esc(series.author)}</p><span class="status">${series.status}</span><div class="desc">About ${esc(series.title)}.</div>${genres}`));
        }
        if (m[2] === 'chapters') {
          const items = Array.from({ length: series.chapters }, (_, i) => series.chapters - i)
            .map((n) => `<li><a href="/series/${series.slug}/ch-${n}" data-number="${n}" data-date="${1_700_000_000_000 + n * 86_400_000}">Chapter ${n}</a></li>`)
            .join('');
          return reply(200, page(`<ul class="chapters">${items}</ul>`));
        }
        const imgs = [1, 2, 3].map((n) => `<img data-src="/img/${n}.png">`).join('');
        return reply(200, page(`<div class="reader">${imgs}</div>`));
      }
      const img = /^\/img\/(\d+)\.png$/.exec(path);
      if (img) {
        if (requireReferer && req.headers['referer'] !== `${SITE}/`) return reply(403, 'referer required', 'text/plain');
        return reply(200, TINY_PNG, 'image/png');
      }
      if (/^\/covers\/[a-z]+\.png$/.test(path)) return reply(200, TINY_PNG, 'image/png');
      if (path === '/slow') {
        await new Promise((r) => setTimeout(r, Number(q.get('ms')) || SLOW_MS));
        return reply(200, page('<p>slow</p>'));
      }
      return reply(404, 'not found', 'text/plain');
    } finally {
      entry.end = Date.now();
    }
  }

  return { handle, log };
}
