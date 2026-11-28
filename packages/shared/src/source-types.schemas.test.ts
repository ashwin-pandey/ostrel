import { describe, expect, it } from 'vitest';
import {
  FilterDefSchema,
  FilterValuesSchema,
  MangaPageSchema,
  PageSchema,
  SChapterSchema,
  SMangaSchema,
  SettingDefSchema,
} from './source-types';

const manga = { key: '/m/1', title: 'Title' };

describe('SMangaSchema', () => {
  it('accepts the minimal shape and the full shape', () => {
    expect(SMangaSchema.parse(manga)).toEqual(manga);
    const full = {
      ...manga,
      coverUrl: 'https://example.invalid/c.jpg',
      author: 'A',
      artist: 'B',
      description: 'D',
      status: 'ongoing',
      genres: ['x', 'y'],
    };
    expect(SMangaSchema.parse(full)).toEqual(full);
  });
  it('rejects a missing key or title and an unknown status', () => {
    expect(SMangaSchema.safeParse({ title: 'T' }).success).toBe(false);
    expect(SMangaSchema.safeParse({ key: 'k' }).success).toBe(false);
    expect(SMangaSchema.safeParse({ ...manga, status: 'weird' }).success).toBe(false);
  });
  it('rejects a non-https cover and oversized strings', () => {
    expect(SMangaSchema.safeParse({ ...manga, coverUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(SMangaSchema.safeParse({ ...manga, coverUrl: 'http://example.invalid/c.jpg' }).success).toBe(false);
    expect(SMangaSchema.safeParse({ ...manga, title: 'x'.repeat(1000) }).success).toBe(false);
    expect(SMangaSchema.safeParse({ ...manga, genres: Array.from({ length: 500 }, () => 'g') }).success).toBe(false);
  });
});

describe('SChapterSchema', () => {
  it('accepts minimal and full', () => {
    expect(SChapterSchema.parse({ key: 'c1', name: 'Ch 1' })).toEqual({ key: 'c1', name: 'Ch 1' });
    const full = { key: 'c1', name: 'Ch 1', number: 1.5, scanlator: 'S', uploadedAt: 1700000000000 };
    expect(SChapterSchema.parse(full)).toEqual(full);
  });
  it('rejects NaN, Infinity and negative timestamps', () => {
    expect(SChapterSchema.safeParse({ key: 'c', name: 'n', number: Number.NaN }).success).toBe(false);
    expect(SChapterSchema.safeParse({ key: 'c', name: 'n', number: Infinity }).success).toBe(false);
    expect(SChapterSchema.safeParse({ key: 'c', name: 'n', uploadedAt: -1 }).success).toBe(false);
  });
});

describe('PageSchema', () => {
  it('requires an https url and string headers', () => {
    expect(PageSchema.parse({ url: 'https://example.invalid/1.jpg', headers: { Referer: 'https://example.invalid/' } })).toBeTruthy();
    expect(PageSchema.safeParse({ url: 'http://example.invalid/1.jpg' }).success).toBe(false);
    expect(PageSchema.safeParse({ url: 'https://example.invalid/1.jpg', headers: { A: 1 } }).success).toBe(false);
  });
});

describe('MangaPageSchema', () => {
  it('parses items and hasNext', () => {
    expect(MangaPageSchema.parse({ items: [manga], hasNext: false }).items).toHaveLength(1);
  });
  it('rejects a missing hasNext and a bad item', () => {
    expect(MangaPageSchema.safeParse({ items: [manga] }).success).toBe(false);
    expect(MangaPageSchema.safeParse({ items: [{ key: 'k' }], hasNext: true }).success).toBe(false);
  });
});

describe('FilterDefSchema and FilterValuesSchema', () => {
  const options = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ];
  it('parses select, multi, toggle and text', () => {
    for (const def of [
      { type: 'select', key: 'sort', label: 'Sort', options, default: 'a' },
      { type: 'multi', key: 'genre', label: 'Genre', options, default: ['a'] },
      { type: 'toggle', key: 'done', label: 'Done', default: false },
      { type: 'text', key: 'author', label: 'Author' },
    ]) {
      expect(FilterDefSchema.parse(def)).toEqual(def);
    }
  });
  it('rejects an unknown type and a select without options', () => {
    expect(FilterDefSchema.safeParse({ type: 'slider', key: 'k', label: 'L' }).success).toBe(false);
    expect(FilterDefSchema.safeParse({ type: 'select', key: 'k', label: 'L', options: [] }).success).toBe(false);
  });
  it('values are string, string[] or boolean by key', () => {
    expect(FilterValuesSchema.parse({ sort: 'a', genre: ['a', 'b'], done: true })).toBeTruthy();
    expect(FilterValuesSchema.safeParse({ sort: 5 }).success).toBe(false);
    expect(FilterValuesSchema.safeParse({ sort: { nested: 1 } }).success).toBe(false);
  });
});

describe('SettingDefSchema', () => {
  it('parses toggle, text and select', () => {
    for (const def of [
      { type: 'toggle', key: 't', label: 'T', default: true },
      { type: 'text', key: 'x', label: 'X', default: '' },
      { type: 'select', key: 's', label: 'S', options: [{ value: 'a', label: 'A' }], default: 'a' },
    ]) {
      expect(SettingDefSchema.parse(def)).toEqual(def);
    }
  });
  it('rejects an unknown type', () => {
    expect(SettingDefSchema.safeParse({ type: 'color', key: 'k', label: 'L' }).success).toBe(false);
  });
});
