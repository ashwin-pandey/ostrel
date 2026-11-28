import { describe, expect, it } from 'vitest';
import { bytesToBase64, fingerprint } from './fingerprint';
import { ManifestSchema } from './manifest';
import { parseRepoIndex, RepoIndexError } from './repo-index';
import {
  CONTENT_TYPES,
  ContentTypeSchema,
  isSupportedContentType,
  NovelChapterContentSchema,
  SUPPORTED_CONTENT_TYPES,
} from './source-types';

const manifest = {
  id: 'com.example.s',
  name: 'S',
  version: 1,
  sdk: 1,
  contentWarning: 'safe',
  domains: ['example.invalid'],
  permissions: ['net'],
  sources: [{ key: 'en', name: 'S', lang: 'en' }],
};

describe('content types', () => {
  it('knows manga, novel and anime, and supports only manga and novel today', () => {
    expect([...CONTENT_TYPES]).toEqual(['manga', 'novel', 'anime']);
    expect([...SUPPORTED_CONTENT_TYPES]).toEqual(['manga', 'novel']);
    expect(isSupportedContentType('novel')).toBe(true);
    expect(isSupportedContentType('anime')).toBe(false);
  });
  it('rejects an unknown content type', () => {
    expect(ContentTypeSchema.safeParse('video').success).toBe(false);
  });
});

describe('manifest contentType', () => {
  it('defaults to manga when omitted', () => {
    expect(ManifestSchema.parse(manifest).contentType).toBe('manga');
  });
  it('accepts novel, and accepts anime at schema level (the installer rejects it)', () => {
    expect(ManifestSchema.parse({ ...manifest, contentType: 'novel' }).contentType).toBe('novel');
    expect(ManifestSchema.parse({ ...manifest, contentType: 'anime' }).contentType).toBe('anime');
  });
  it('rejects an unknown content type', () => {
    expect(ManifestSchema.safeParse({ ...manifest, contentType: 'video' }).success).toBe(false);
  });
});

describe('index source contentType', () => {
  const key = new Uint8Array(32).fill(7);
  const index = (contentType?: string) => {
    const source: Record<string, unknown> = {
      id: 'com.example.s', name: 'S', version: 1, sdk: 1, package: 'p.zip', sha256: 'a'.repeat(64), domains: ['example.invalid'],
      contentWarning: 'safe', signature: bytesToBase64(new Uint8Array(64).fill(1)), sources: [{ key: 'en', name: 'S', lang: 'en' }],
    };
    if (contentType !== undefined) source.contentType = contentType;
    return new TextEncoder().encode(JSON.stringify({ schema: 1, name: 'R', publicKey: bytesToBase64(key), signingKey: fingerprint(key), sources: [source] }));
  };
  it('defaults to manga, accepts novel, rejects unknown', () => {
    expect(parseRepoIndex(index()).sources[0]?.contentType).toBe('manga');
    expect(parseRepoIndex(index('novel')).sources[0]?.contentType).toBe('novel');
    expect(() => parseRepoIndex(index('video'))).toThrow(RepoIndexError);
  });
});

describe('NovelChapterContentSchema', () => {
  const span = (text: string, extra: object = {}) => ({ text, ...extra });
  it('parses headings, paragraphs, quotes, images and rules with inline styling', () => {
    const c = NovelChapterContentSchema.parse({
      title: 'Chapter 1',
      blocks: [
        { type: 'h', level: 2, spans: [span('A start')] },
        { type: 'p', spans: [span('Plain '), span('bold', { bold: true }), span(' and '), span('italic', { italic: true })] },
        { type: 'quote', spans: [span('Said someone.')] },
        { type: 'img', url: 'https://x.example.invalid/a.jpg', alt: 'map' },
        { type: 'hr' },
      ],
    });
    expect(c.blocks).toHaveLength(5);
  });
  it('rejects an unknown block type, a bad heading level and an empty paragraph', () => {
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'script', spans: [span('x')] }] }).success).toBe(false);
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'h', level: 4, spans: [span('x')] }] }).success).toBe(false);
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'p', spans: [] }] }).success).toBe(false);
  });
  it('rejects an image that is not https', () => {
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'img', url: 'http://x.example.invalid/a.jpg' }] }).success).toBe(false);
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'img', url: 'javascript:alert(1)' }] }).success).toBe(false);
  });
  it('caps the number of blocks and the text length, and strips unknown fields', () => {
    const many = Array.from({ length: 5001 }, () => ({ type: 'hr' }));
    expect(NovelChapterContentSchema.safeParse({ blocks: many }).success).toBe(false);
    expect(NovelChapterContentSchema.safeParse({ blocks: [{ type: 'p', spans: [span('x'.repeat(20001))] }] }).success).toBe(false);
    const stripped = NovelChapterContentSchema.parse({ blocks: [{ type: 'hr', onclick: 'x' }], extra: 1 });
    expect(stripped).toEqual({ blocks: [{ type: 'hr' }] });
  });
  it('renders no HTML: markup in text is kept as plain characters', () => {
    const c = NovelChapterContentSchema.parse({ blocks: [{ type: 'p', spans: [span('<script>alert(1)</script>')] }] });
    expect(c.blocks[0]).toEqual({ type: 'p', spans: [{ text: '<script>alert(1)</script>' }] });
  });
});
