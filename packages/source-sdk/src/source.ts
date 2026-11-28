import type { FilterDef, FilterValues, MangaPage, Page, SChapter, SManga, SettingDef } from '@ostrel/shared';

/**
 * What a source package's `index.js` exports (default export). Mirrors the
 * catalogue source of the benchmark app. `getMangaUpdate` is composed by the
 * host (T1.7) and is not part of this interface.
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
  /** Image URLs plus optional headers. */
  getPages(chapter: SChapter): Promise<Page[]>;
  settings?(): SettingDef[];
}
