import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PackageIdSchema } from '@ostrel/shared';
import { CliError } from './errors';

export type NewSourceOptions = {
  /** Where the scaffold imports the SDK types from. Defaults to the package name. */
  sdkImport?: string;
};

const BASE = 'https://example.invalid';

const scaffoldIndex = (sdkImport: string): string => `import type { MangaPage, MangaSource, Page, SChapter, SManga } from '${sdkImport}';

// A starter source. It talks to the made-up site ${BASE} through the host \`http\` global; \`ostrel-source test\`
// answers those requests from the recordings in fixtures/http.json, so it never touches a real site.
declare const http: {
  request(req: { url: string; method?: 'GET' | 'POST' | 'HEAD'; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }>;
};

const BASE = '${BASE}';

async function getJson<T>(path: string): Promise<T> {
  const res = await http.request({ url: BASE + path });
  if (res.status !== 200) throw new Error('unexpected status ' + res.status + ' for ' + path);
  return JSON.parse(res.body) as T;
}

type ApiItem = { id: string; title: string; cover?: string };
type ApiList = { items: ApiItem[]; next: boolean };

const toManga = (i: ApiItem): SManga => ({ key: '/series/' + i.id, title: i.title, coverUrl: i.cover });
const toPage = (l: ApiList): MangaPage => ({ items: l.items.map(toManga), hasNext: l.next });

const source: MangaSource = {
  async getPopular(page: number) {
    return toPage(await getJson<ApiList>('/api/popular?page=' + page));
  },

  async search(page: number, query: string) {
    return toPage(await getJson<ApiList>('/api/search?q=' + encodeURIComponent(query) + '&page=' + page));
  },

  async getMangaDetails(manga: SManga) {
    const d = await getJson<{ id: string; title: string; author?: string; description?: string }>('/api' + manga.key);
    return { ...manga, title: d.title, author: d.author, description: d.description };
  },

  async getChapters(manga: SManga) {
    const d = await getJson<{ chapters: { id: string; name: string; number?: number }[] }>('/api' + manga.key);
    return d.chapters.map((c): SChapter => ({ key: '/chapter/' + c.id, name: c.name, number: c.number }));
  },

  async getPages(chapter: SChapter) {
    const d = await getJson<{ pages: string[] }>('/api' + chapter.key + '/pages');
    return d.pages.map((url): Page => ({ url }));
  },
};

export default source;
`;

const fixtures = [
  { url: `${BASE}/api/popular?page=1`, status: 200, json: { items: [{ id: 'one', title: 'Series One', cover: `${BASE}/covers/one.jpg` }], next: false } },
  { url: `${BASE}/api/search?q=&page=1`, status: 200, json: { items: [{ id: 'one', title: 'Series One' }], next: false } },
  {
    url: `${BASE}/api/series/one`,
    status: 200,
    json: { id: 'one', title: 'Series One', author: 'Author A', description: 'A made-up series.', chapters: [{ id: 'one-2', name: 'Chapter 2', number: 2 }, { id: 'one-1', name: 'Chapter 1', number: 1 }] },
  },
  { url: `${BASE}/api/chapter/one-2/pages`, status: 200, json: { pages: [`${BASE}/pages/one-2/1.jpg`, `${BASE}/pages/one-2/2.jpg`] } },
];

/** Creates a starter source directory: manifest.json, index.ts and recorded fixtures. Never overwrites. */
export function newSource(dir: string, id: string, opts: NewSourceOptions = {}): void {
  const parsed = PackageIdSchema.safeParse(id);
  if (!parsed.success) throw new CliError(`"${id}" is not a valid package id (lower-case words joined by dots, for example com.example.mysource)`);
  if (existsSync(dir)) throw new CliError(`${dir} already exists`);

  mkdirSync(join(dir, 'fixtures'), { recursive: true });
  const manifest = {
    id,
    name: id.split('.').at(-1) ?? id,
    version: 1,
    sdk: 1,
    contentWarning: 'safe',
    domains: ['example.invalid'],
    permissions: ['net'],
    sources: [{ key: 'en', name: id.split('.').at(-1) ?? id, lang: 'en', homeUrl: `${BASE}/` }],
  };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, 'index.ts'), scaffoldIndex(opts.sdkImport ?? '@ostrel/source-sdk'));
  writeFileSync(join(dir, 'fixtures', 'http.json'), `${JSON.stringify(fixtures, null, 2)}\n`);
}
