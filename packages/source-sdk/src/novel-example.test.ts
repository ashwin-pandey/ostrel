import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ManifestSchema, MangaPageSchema, NovelChapterContentSchema, SChapterSchema, SMangaSchema } from '@ostrel/shared';
import novel from '../examples/example-novel-source/index';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(pkgDir, 'examples/example-novel-source/manifest.json'), 'utf8')) as unknown;

describe('example novel source', () => {
  it('manifest is a novel source on example.invalid only', () => {
    const m = ManifestSchema.parse(manifest);
    expect(m.contentType).toBe('novel');
    expect(m.domains).toEqual(['example.invalid']);
  });

  it('browsing methods return valid data and there is no getPages', async () => {
    const popular = MangaPageSchema.parse(await novel.getPopular(1));
    expect(popular.items.length).toBeGreaterThan(0);
    expect(novel.getPages).toBeUndefined();
    const first = SMangaSchema.parse(popular.items[0]);
    SMangaSchema.parse(await novel.getMangaDetails(first));
    const chapters = (await novel.getChapters(first)).map((c) => SChapterSchema.parse(c));
    expect(chapters.length).toBeGreaterThan(0);
  });

  it('getNovelChapter returns content that validates and carries no markup', async () => {
    const first = SMangaSchema.parse((await novel.getPopular(1)).items[0]);
    const chapter = SChapterSchema.parse((await novel.getChapters(first))[0]);
    const content = NovelChapterContentSchema.parse(await novel.getNovelChapter!(chapter));
    expect(content.blocks.length).toBeGreaterThan(1);
    expect(JSON.stringify(content)).not.toMatch(/<\w+[^>]*>/);
  });
});
