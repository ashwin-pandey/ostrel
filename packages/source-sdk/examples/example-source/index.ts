import type { FilterDef, FilterValues, MangaPage, MangaSource, Page, SChapter, SManga, SettingDef } from '../../src/index';

// A self-contained example source: it returns fixed data for example.invalid so
// the SDK, the manifest schema and the host can be tested without any network.
// A real source would fetch and parse pages through the host API (`http`, `html`).

const BASE = 'https://example.invalid';
const PAGE_SIZE = 2;

const CATALOGUE: SManga[] = [
  { key: '/series/one', title: 'Series One', coverUrl: `${BASE}/covers/one.jpg`, author: 'Author A', status: 'ongoing', genres: ['action'] },
  { key: '/series/two', title: 'Series Two', coverUrl: `${BASE}/covers/two.jpg`, author: 'Author B', status: 'completed', genres: ['drama'] },
];

function paged(items: SManga[], page: number): MangaPage {
  const start = (page - 1) * PAGE_SIZE;
  return { items: items.slice(start, start + PAGE_SIZE), hasNext: start + PAGE_SIZE < items.length };
}

const source: MangaSource = {
  async getPopular(page: number): Promise<MangaPage> {
    return paged(CATALOGUE, page);
  },

  async getLatest(page: number): Promise<MangaPage> {
    return paged([...CATALOGUE].reverse(), page);
  },

  async search(page: number, query: string, filters: FilterValues): Promise<MangaPage> {
    const q = query.trim().toLowerCase();
    const status = typeof filters.status === 'string' ? filters.status : '';
    const items = CATALOGUE.filter((m) => m.title.toLowerCase().includes(q) && (status === '' || m.status === status));
    return paged(items, page);
  },

  getFilters(): FilterDef[] {
    return [
      {
        type: 'select',
        key: 'status',
        label: 'Status',
        options: [
          { value: '', label: 'Any' },
          { value: 'ongoing', label: 'Ongoing' },
          { value: 'completed', label: 'Completed' },
        ],
        default: '',
      },
    ];
  },

  async getMangaDetails(manga: SManga): Promise<SManga> {
    const found = CATALOGUE.find((m) => m.key === manga.key);
    return { ...manga, ...found, description: `Example description for ${manga.title}.` };
  },

  async getChapters(manga: SManga): Promise<SChapter[]> {
    return [
      { key: `${manga.key}/ch-2`, name: 'Chapter 2', number: 2, uploadedAt: 1_700_100_000_000 },
      { key: `${manga.key}/ch-1`, name: 'Chapter 1', number: 1, uploadedAt: 1_700_000_000_000 },
    ];
  },

  async getPages(chapter: SChapter): Promise<Page[]> {
    return [1, 2, 3].map((n) => ({ url: `${BASE}/pages${chapter.key}/${n}.jpg`, headers: { Referer: `${BASE}/` } }));
  },

  getMangaUrl(manga: SManga): string {
    return `${BASE}${manga.key}`;
  },

  getChapterUrl(chapter: SChapter): string {
    return `${BASE}${chapter.key}`;
  },

  settings(): SettingDef[] {
    return [{ type: 'toggle', key: 'dataSaver', label: 'Data saver', default: false }];
  },
};

export default source;
