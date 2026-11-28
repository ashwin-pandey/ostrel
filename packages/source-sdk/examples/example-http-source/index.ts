import { defineSource } from '../../src/define-source';
import type { FilterDef, FilterValues, MangaPage, Page, SChapter, SManga, SettingDef } from '../../src/index';

// A source that works like a real one: it fetches HTML from fixture.example.invalid with `http`, parses it with
// `html` and returns plain data. Everything it returns is validated by the host again.

const BASE = 'https://fixture.example.invalid';

const STATUS: Record<string, SManga['status']> = { Ongoing: 'ongoing', Completed: 'completed' };

async function getHtml(path: string): Promise<{ doc: Awaited<ReturnType<typeof html.parse>>; url: string }> {
  const res = await http.request({ url: `${BASE}${path}`, headers: { Accept: 'text/html' } });
  if (res.status !== 200) throw new Error(`unexpected status ${res.status} for ${path}`);
  return { doc: await html.parse(res.body), url: res.url };
}

async function listPage(path: string): Promise<MangaPage> {
  const { doc } = await getHtml(path);
  const items: SManga[] = [];
  for (const li of await doc.select('ul.series > li')) {
    const a = (await li.select('a.title'))[0];
    if (!a) continue;
    const cover = (await li.select('img.cover'))[0];
    const src = cover ? await cover.attr('src') : null;
    const item: SManga = { key: (await a.attr('href')) ?? '', title: await a.text() };
    if (src) item.coverUrl = `${BASE}${src}`;
    items.push(item);
  }
  return { items, hasNext: (await doc.select('a.next')).length > 0 };
}

export default defineSource((key) => ({
  getPopular: (page: number) => listPage(`/popular?page=${page}`),
  getLatest: (page: number) => listPage(`/latest?page=${page}`),

  search(page: number, query: string, filters: FilterValues): Promise<MangaPage> {
    const status = typeof filters['status'] === 'string' ? filters['status'] : '';
    return listPage(`/search?q=${encodeURIComponent(query)}&page=${page}${status ? `&status=${encodeURIComponent(status)}` : ''}&src=${encodeURIComponent(key)}`);
  },

  getFilters(): FilterDef[] {
    return [{ type: 'select', key: 'status', label: 'Status', options: [{ value: '', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }, { value: 'completed', label: 'Completed' }], default: '' }];
  },

  async getMangaDetails(manga: SManga): Promise<SManga> {
    const { doc } = await getHtml(manga.key);
    const text = async (css: string) => (await (await doc.select(css))[0]?.text()) ?? '';
    const genres: string[] = [];
    for (const g of await doc.select('a.genre')) genres.push(await g.text());
    const status = STATUS[await text('span.status')];
    return { ...manga, title: (await text('h1.title')) || manga.title, author: await text('p.author'), description: await text('div.desc'), genres, ...(status ? { status } : {}) };
  },

  async getChapters(manga: SManga): Promise<SChapter[]> {
    const { doc } = await getHtml(`${manga.key}/chapters`);
    const chapters: SChapter[] = [];
    for (const a of await doc.select('ul.chapters a')) {
      chapters.push({ key: (await a.attr('href')) ?? '', name: await a.text(), number: Number(await a.attr('data-number')), uploadedAt: Number(await a.attr('data-date')) });
    }
    return chapters;
  },

  async getPages(chapter: SChapter): Promise<Page[]> {
    const { doc } = await getHtml(chapter.key);
    const pages: Page[] = [];
    for (const img of await doc.select('div.reader img')) {
      pages.push({ url: `${BASE}${(await img.attr('data-src')) ?? ''}`, headers: { Referer: `${BASE}/` } });
    }
    return pages;
  },

  settings(): SettingDef[] {
    return [{ type: 'toggle', key: 'dataSaver', label: 'Data saver', default: false }];
  },
}));
