import { describe, expect, it } from 'vitest';
import type { Page, SChapter, SManga } from '@ostrel/shared';
import example from '../examples/example-source/index';
import type { Source } from './source';

describe('browser urls', () => {
  it('the example manga source gives https example.invalid urls for a series and a chapter', () => {
    const manga: SManga = { key: '/series/one', title: 'Series One' };
    const chapter: SChapter = { key: '/series/one/chapter-1', name: 'Chapter 1' };
    expect(example.getMangaUrl?.(manga)).toBe('https://example.invalid/series/one');
    expect(example.getChapterUrl?.(chapter)).toBe('https://example.invalid/series/one/chapter-1');
  });
});

describe('two-step image urls', () => {
  it('a source may resolve a page url to the final image url', async () => {
    const twoStep: Source = {
      async getPopular() { return { items: [], hasNext: false }; },
      async search() { return { items: [], hasNext: false }; },
      async getMangaDetails(m) { return m; },
      async getChapters() { return []; },
      async getPages() { return [{ url: 'https://x.example.invalid/p/1' }]; },
      async getImageUrl(page: Page) { return page.url.replace('/p/', '/i/') + '.jpg'; },
    };
    expect(await twoStep.getImageUrl?.({ url: 'https://x.example.invalid/p/1' })).toBe('https://x.example.invalid/i/1.jpg');
  });
});
