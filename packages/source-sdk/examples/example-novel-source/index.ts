import type { FilterDef, MangaPage, NovelChapterContent, NovelSource, SChapter, SManga } from '../../src/index';

// A self-contained example novel source. It returns fixed data for example.invalid so the SDK, the manifest schema
// and the host can be tested without any network. A real source would fetch a chapter page through the host `http`
// API, parse it with the host `html` API and build these blocks from the paragraphs it finds.

const BASE = 'https://example.invalid';

const CATALOGUE: SManga[] = [
  { key: '/novel/one', title: 'Novel One', coverUrl: `${BASE}/covers/novel-one.jpg`, author: 'Author A', status: 'ongoing', genres: ['fantasy'] },
  { key: '/novel/two', title: 'Novel Two', coverUrl: `${BASE}/covers/novel-two.jpg`, author: 'Author B', status: 'completed', genres: ['drama'] },
];

const source: NovelSource = {
  async getPopular(): Promise<MangaPage> {
    return { items: CATALOGUE, hasNext: false };
  },

  async getLatest(): Promise<MangaPage> {
    return { items: [...CATALOGUE].reverse(), hasNext: false };
  },

  async search(_page: number, query: string): Promise<MangaPage> {
    const q = query.trim().toLowerCase();
    return { items: CATALOGUE.filter((n) => n.title.toLowerCase().includes(q)), hasNext: false };
  },

  getFilters(): FilterDef[] {
    return [];
  },

  async getMangaDetails(manga: SManga): Promise<SManga> {
    return { ...manga, description: `An example novel called ${manga.title}.` };
  },

  async getChapters(manga: SManga): Promise<SChapter[]> {
    return [2, 1].map((n) => ({ key: `${manga.key}/chapter-${n}`, name: `Chapter ${n}`, number: n, uploadedAt: 1700000000000 + n * 86_400_000 }));
  },

  async getNovelChapter(chapter: SChapter): Promise<NovelChapterContent> {
    return {
      title: chapter.name,
      blocks: [
        { type: 'h', level: 2, spans: [{ text: chapter.name }] },
        { type: 'p', spans: [{ text: 'The road ran on ahead, ' }, { text: 'long and quiet', italic: true }, { text: '.' }] },
        { type: 'quote', spans: [{ text: 'Keep walking,' }, { text: ' she said.', bold: true }] },
        { type: 'hr' },
        { type: 'p', spans: [{ text: 'Nobody looked back.' }] },
      ],
    };
  },
};

export default source;
