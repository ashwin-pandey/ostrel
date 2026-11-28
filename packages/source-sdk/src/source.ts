import type { FilterDef, FilterValues, MangaPage, NovelChapterContent, Page, SChapter, SManga, SettingDef } from '@ostrel/shared';

/**
 * What a source package's `index.js` exports (default export). Mirrors the
 * catalogue source of the benchmark app. `getMangaUpdate` is composed by the
 * host (T1.7) and is not part of this interface.
 *
 * Which reading method a source implements depends on its manifest `contentType`:
 * a manga source implements `getPages`, a novel source implements `getNovelChapter`.
 * Everything else (browsing, details, chapters) is shared.
 *
 * Everything a source returns is untrusted and validated by the host with the
 * zod schemas in `@ostrel/shared` before use.
 */
export interface Source {
  getPopular(page: number): Promise<MangaPage>;
  getLatest?(page: number): Promise<MangaPage>;
  search(page: number, query: string, filters: FilterValues): Promise<MangaPage>;
  getFilters?(): FilterDef[];
  getMangaDetails(manga: SManga): Promise<SManga>;
  getChapters(manga: SManga): Promise<SChapter[]>;
  /** Manga sources: image URLs plus optional headers. */
  getPages?(chapter: SChapter): Promise<Page[]>;
  /** Two-step sources: turns a page URL into the final image URL (used when a Page has no imageUrl). */
  getImageUrl?(page: Page): Promise<string>;
  /** Where to open a series / chapter in a browser (the globe button, sharing). */
  getMangaUrl?(manga: SManga): string;
  getChapterUrl?(chapter: SChapter): string;
  /** Novel sources: the chapter text as structured blocks (never HTML). */
  getNovelChapter?(chapter: SChapter): Promise<NovelChapterContent>;
  settings?(): SettingDef[];
}

/** A source whose manifest says `contentType: "manga"`. */
export type MangaSource = Source & Required<Pick<Source, 'getPages'>>;
/** A source whose manifest says `contentType: "novel"`. */
export type NovelSource = Source & Required<Pick<Source, 'getNovelChapter'>>;
