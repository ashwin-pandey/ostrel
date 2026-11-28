import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ManifestSchema, MangaPageSchema, PageSchema, SChapterSchema, SMangaSchema } from '@ostrel/shared';
import example from '../examples/example-source/index';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(pkgDir, 'examples/example-source/manifest.json'), 'utf8')) as unknown;

describe('example source', () => {
  it('manifest passes ManifestSchema with domains example.invalid', () => {
    const m = ManifestSchema.parse(manifest);
    expect(m.domains).toEqual(['example.invalid']);
  });

  it('type-checks against Source (tsc --noEmit over src and examples, not the temporary scaffold check folder)', () => {
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    expect(() => execFileSync(process.execPath, [tsc, '-p', resolve(pkgDir, 'tsconfig.examples.json'), '--noEmit'], { stdio: 'pipe' })).not.toThrow();
  });

  it('every method returns data that validates against the shared schemas', async () => {
    const popular = MangaPageSchema.parse(await example.getPopular(1));
    const latest = MangaPageSchema.parse(await example.getLatest!(1));
    const found = MangaPageSchema.parse(await example.search(1, 'one', {}));
    expect(popular.items.length).toBeGreaterThan(0);
    expect(latest.items.length).toBeGreaterThan(0);
    expect(found.items.every((m) => m.title.toLowerCase().includes('one'))).toBe(true);
    const first = popular.items[0]!;
    expect(SMangaSchema.parse(await example.getMangaDetails(first)).key).toBe(first.key);
    const chapters = await example.getChapters(first);
    expect(chapters.length).toBeGreaterThan(0);
    chapters.forEach((c) => SChapterSchema.parse(c));
    const pages = await example.getPages(chapters[0]!);
    expect(pages.length).toBeGreaterThan(0);
    pages.forEach((p) => PageSchema.parse(p));
  });

  it('paginates: page 2 has no next', async () => {
    expect((await example.getPopular(2)).hasNext).toBe(false);
  });

  it('only references example.invalid', () => {
    const text = JSON.stringify(manifest) + readFileSync(resolve(pkgDir, 'examples/example-source/index.ts'), 'utf8');
    const hosts = [...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.every((h) => h === 'example.invalid')).toBe(true);
  });
});
