import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { MangaDetail } from '../screens/detail/MangaDetail';
import { chapter, manga, renderWithCore } from '../testing/test-utils';

// jsdom has no layout, so alignment is pinned as the rules that produce it, plus the markup they depend on.
const dir = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const detail = read('detail.css');
const reader = read('reader.css');
const rule = (css: string, selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join('');

describe('series page', () => {
  it('Start reading is pinned above the tab bar, not left in the middle of a short page', () => {
    const r = rule(detail, '.sticky-cta');
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/left:\s*16px/);
    expect(r).toMatch(/right:\s*16px/);
    expect(r).toMatch(/bottom:\s*calc\(var\(--tabbar-bottom\)\s*\+\s*66px/);
    expect(r).toMatch(/justify-content:\s*center/);
    expect(r).not.toMatch(/position:\s*sticky/);
  });

  it('the page keeps room under the last chapter so the pinned button never hides a row', () => {
    expect(rule(detail, '.detail--cta')).toMatch(/padding-bottom:\s*calc\([^)]*var\(--tabbar-bottom\)/);
  });

  it('the header lines up at the top, and the actions share the width in equal columns', () => {
    expect(rule(detail, '.detail__head')).toMatch(/align-items:\s*flex-start/);
    const a = rule(detail, '.detail__actions');
    expect(a).toMatch(/display:\s*grid/);
    expect(a).toMatch(/grid-auto-columns:\s*1fr/);
    expect(rule(detail, '.detail__act')).toMatch(/min-height:\s*44px/);
  });

  const render = () =>
    renderWithCore(
      <Routes>
        <Route path="/manga/:mangaId" element={<MangaDetail />} />
      </Routes>,
      {
        path: '/manga/1',
        overrides: {
          manga: { get: async () => ({ manga: manga({ id: 1, lastCheckedAt: 1 }), chapters: [chapter({ id: 2, position: 0 }), chapter({ id: 1, position: 1, name: 'Chapter 0' })] }), refresh: async () => undefined, url: async () => null },
          sources: { listSources: async () => [] },
          categories: { list: async () => [] },
        } as never,
      },
    );

  it('marks the page as having the pinned button while it shows, and not in selection mode', async () => {
    render();
    const cta = await screen.findByRole('link', { name: /Start reading/ });
    const main = cta.closest('main')!;
    expect(main).toHaveClass('detail--cta');
    expect(cta.parentElement).toBe(main); // a direct child of the page, so fixed positioning is relative to the viewport
    await userEvent.click(screen.getByRole('button', { name: 'Select chapters' }));
    expect(main).not.toHaveClass('detail--cta');
    expect(screen.queryByRole('link', { name: /Start reading/ })).toBeNull();
  });
});

describe('reader', () => {
  it('the title block takes the free width and a long chapter name is cut instead of pushing controls away', () => {
    expect(rule(reader, '.reader__titles')).toMatch(/flex:\s*1/);
    expect(rule(reader, '.reader__titles')).toMatch(/min-width:\s*0/);
    const c = rule(reader, '.reader__chapter');
    expect(c).toMatch(/white-space:\s*nowrap/);
    expect(c).toMatch(/text-overflow:\s*ellipsis/);
    expect(c).toMatch(/overflow:\s*hidden/);
  });

  it('the bottom buttons sit in three equal columns, so settings is centred whether or not there is a previous or next chapter', () => {
    const r = rule(reader, '.reader__buttons');
    expect(r).toMatch(/display:\s*grid/);
    expect(r).toMatch(/grid-template-columns:\s*repeat\(3,\s*1fr\)/);
    expect(r).toMatch(/justify-items:\s*center/);
  });

  it('the page indicator is centred above the safe area, not hugging a corner', () => {
    const r = rule(reader, '.reader__counter');
    expect(r).toMatch(/left:\s*50%/);
    expect(r).toMatch(/transform:\s*translateX\(-50%\)/);
    expect(r).toMatch(/bottom:\s*calc\(env\(safe-area-inset-bottom\)/);
    expect(r).not.toMatch(/right:/);
  });

  it('the count above the slider is centred and the slider has a full-width tap area', () => {
    expect(rule(reader, '.reader__count')).toMatch(/text-align:\s*center/);
    expect(rule(reader, ".reader__bottom input[type='range']")).toMatch(/width:\s*100%/);
  });
});
