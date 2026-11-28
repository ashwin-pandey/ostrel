import { describe, expect, it } from 'vitest';
import { FilterDefSchema, FilterValuesSchema, MANGA_STATUSES, MangaStatusSchema, PageSchema, SChapterSchema, SMangaSchema, SettingDefSchema } from './source-types';

const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];

describe('statuses (Komikku also has licensed and publishing finished)', () => {
  it('knows every status a source can report', () => {
    expect([...MANGA_STATUSES]).toEqual(['unknown', 'ongoing', 'completed', 'hiatus', 'cancelled', 'licensed', 'publishingFinished']);
    expect(MangaStatusSchema.safeParse('licensed').success).toBe(true);
    expect(MangaStatusSchema.safeParse('publishingFinished').success).toBe(true);
    expect(MangaStatusSchema.safeParse('onHiatus').success).toBe(false);
  });
});

describe('updateStrategy and memo', () => {
  it('series accept an update strategy of always or once and nothing else', () => {
    expect(SMangaSchema.parse({ key: 'k', title: 't', updateStrategy: 'once' }).updateStrategy).toBe('once');
    expect(SMangaSchema.parse({ key: 'k', title: 't', updateStrategy: 'always' }).updateStrategy).toBe('always');
    expect(SMangaSchema.safeParse({ key: 'k', title: 't', updateStrategy: 'never' }).success).toBe(false);
  });
  it('series and chapters accept a small flat memo and reject big or nested ones', () => {
    expect(SMangaSchema.parse({ key: 'k', title: 't', memo: { a: 'x', n: 1, b: true } }).memo).toEqual({ a: 'x', n: 1, b: true });
    expect(SChapterSchema.parse({ key: 'c', name: 'n', memo: { token: 'abc' } }).memo).toEqual({ token: 'abc' });
    const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v']));
    expect(SMangaSchema.safeParse({ key: 'k', title: 't', memo: tooMany }).success).toBe(false);
    expect(SMangaSchema.safeParse({ key: 'k', title: 't', memo: { nested: { a: 1 } } }).success).toBe(false);
    expect(SChapterSchema.safeParse({ key: 'c', name: 'n', memo: { long: 'x'.repeat(501) } }).success).toBe(false);
  });
});

describe('two-step pages', () => {
  it('a page may carry the final image url separately from its page url, both https', () => {
    expect(PageSchema.parse({ url: 'https://x.example.invalid/p/1', imageUrl: 'https://x.example.invalid/i/1.jpg' }).imageUrl).toBe('https://x.example.invalid/i/1.jpg');
    expect(PageSchema.safeParse({ url: 'https://x.example.invalid/p/1', imageUrl: 'http://x.example.invalid/i/1.jpg' }).success).toBe(false);
  });
});

describe('filters Komikku has and we lacked', () => {
  it('parses tristate (include/exclude), sort, header and separator definitions', () => {
    for (const f of [
      { type: 'tristate', key: 'genres', label: 'Genres', options },
      { type: 'sort', key: 'sort', label: 'Sort by', options, default: { value: 'a', ascending: false } },
      { type: 'header', label: 'Advanced' },
      { type: 'separator' },
    ]) expect(FilterDefSchema.safeParse(f).success, f.type).toBe(true);
  });
  it('rejects a tristate without options and a sort default that names no boolean direction', () => {
    expect(FilterDefSchema.safeParse({ type: 'tristate', key: 'g', label: 'G', options: [] }).success).toBe(false);
    expect(FilterDefSchema.safeParse({ type: 'sort', key: 's', label: 'S', options, default: { value: 'a', ascending: 'yes' } }).success).toBe(false);
  });
  it('filter values can carry include/exclude lists and a sort selection', () => {
    expect(FilterValuesSchema.safeParse({ genres: { include: ['a'], exclude: ['b'] } }).success).toBe(true);
    expect(FilterValuesSchema.safeParse({ sort: { value: 'a', ascending: true } }).success).toBe(true);
    expect(FilterValuesSchema.safeParse({ sort: { value: 'a', ascending: 'up' } }).success).toBe(false);
    expect(FilterValuesSchema.safeParse({ genres: { include: [1] } }).success).toBe(false);
  });
});

describe('multi-select source settings', () => {
  it('parses a multi setting with a list default', () => {
    expect(SettingDefSchema.safeParse({ type: 'multi', key: 'langs', label: 'Languages', options, default: ['a'] }).success).toBe(true);
    expect(SettingDefSchema.safeParse({ type: 'multi', key: 'langs', label: 'Languages', options: [] }).success).toBe(false);
  });
});
