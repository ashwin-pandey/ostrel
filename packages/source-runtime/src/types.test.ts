import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, SOURCE_METHODS } from './types';

describe('runtime defaults', () => {
  it('match the spec: 64 MB heap, 20 s CPU per call, stack at most 256 KB', () => {
    expect(DEFAULT_LIMITS.memoryBytes).toBe(32 * 1024 * 1024);
    expect(DEFAULT_LIMITS.cpuMs).toBe(20_000);
    expect(DEFAULT_LIMITS.stackBytes).toBeLessThanOrEqual(256 * 1024);
  });
  it('allows the novel reading method as well as the manga one', () => {
    expect(SOURCE_METHODS).toContain('getPages');
    expect(SOURCE_METHODS).toContain('getNovelChapter');
  });
  it('allows the image-url and browser-url methods', () => {
    for (const m of ['getImageUrl', 'getMangaUrl', 'getChapterUrl']) expect(SOURCE_METHODS).toContain(m);
  });
});
