import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The cause of "the rest of a tall page is skipped": a slot was a centring grid whose height came from a guessed ratio; an image
// taller than the slot overflowed it on both sides (centred), the next slot painted over the part below, and the part above could
// not be scrolled to. These rules keep every page inside its own slot.
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../theme/reader.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');

describe('the webtoon slot', () => {
  it('is a plain block, not a grid that centres its content', () => {
    const r = rule('.reader__slot');
    expect(r).not.toMatch(/display:\s*grid/);
    expect(r).not.toMatch(/place-items/);
    expect(r).toMatch(/display:\s*block/);
  });
  it('clips what overflows it, so nothing paints over a neighbour', () => {
    expect(rule('.reader__slot')).toMatch(/overflow:\s*hidden/);
  });
  it('the image fills the width and takes the height of its own proportions', () => {
    const r = rule('.reader__scroll .reader__img');
    expect(r).toMatch(/width:\s*100%/);
    expect(r).toMatch(/height:\s*auto/);
    expect(r).toMatch(/max-height:\s*none/);
  });
  it('the browser does not anchor the scroll position by itself: the view keeps the place when a page above changes height', () => {
    expect(rule('.reader__scroll')).toMatch(/overflow-anchor:\s*none/);
  });
  it('a page that is still loading centres its spinner in its own box', () => {
    expect(rule('.reader__wait')).toMatch(/display:\s*grid/);
    expect(rule('.reader__wait')).toMatch(/place-items:\s*center/);
  });
});
