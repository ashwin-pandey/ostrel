import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'shell.css'), 'utf8');
const block = (selector: string) => css.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

// On a real iPhone the safe-area inset already contains the home indicator, so the bar must sit just above it:
// adding a fixed gap on top of the inset (as the mock frame did) floats the bar about 60px above the screen edge.
describe('floating tab bar position', () => {
  it('defines one bottom offset derived from the safe-area inset, with a floor for phones without one', () => {
    expect(css).toMatch(/--tabbar-bottom:\s*max\(\s*\d+px\s*,\s*calc\(env\(safe-area-inset-bottom\)\s*-\s*\d+px\)\s*\)/);
  });
  it('the bar uses that offset and not a fixed gap added to the inset', () => {
    expect(block('.tabbar')).toMatch(/bottom:\s*var\(--tabbar-bottom\)/);
    expect(css).not.toMatch(/\+\s*env\(safe-area-inset-bottom\)/);
  });
  it('the scrolling body leaves room for the bar using the same offset', () => {
    expect(block('.app-shell__body')).toMatch(/padding-bottom:\s*calc\([^)]*var\(--tabbar-bottom\)/);
  });
  it('the resulting gap above the screen edge is small on a phone with a 34px inset (iPhone 15)', () => {
    const m = css.match(/--tabbar-bottom:\s*max\(\s*(\d+)px\s*,\s*calc\(env\(safe-area-inset-bottom\)\s*-\s*(\d+)px\)\s*\)/);
    const gap = Math.max(Number(m?.[1]), 34 - Number(m?.[2]));
    expect(gap).toBeLessThanOrEqual(22);
    expect(gap).toBeGreaterThanOrEqual(10);
  });
});
