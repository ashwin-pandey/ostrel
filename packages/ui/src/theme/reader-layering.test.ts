import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// In the paged reader three full-height tap buttons (left, centre, right) lie over the page. A page that failed to load shows
// its message and a Retry button in the middle of the page, directly under the centre button, so every tap on Retry only showed
// or hid the controls and Retry never worked. jsdom has no layout, so this pins the layering in the stylesheet.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'reader.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) => {
  const m = css.match(new RegExp(`(^|\\})\\s*${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`, 'm'));
  return m?.[2] ?? '';
};
const z = (body: string) => Number(body.match(/z-index:\s*(-?\d+)/)?.[1] ?? 0);

describe('the reader layers the failure message above the tap zones', () => {
  it('the failure block is positioned and above the tap zones, so its Retry button receives the tap', () => {
    const fail = rule('.reader__fail');
    expect(fail).toMatch(/position:\s*relative/);
    expect(z(fail)).toBeGreaterThan(z(rule('.reader__zone')));
    expect(z(fail)).toBeGreaterThan(0);
  });
  it('the tap zones themselves keep working over the page', () => {
    expect(rule('.reader__zone')).toMatch(/position:\s*absolute/);
    expect(rule('.reader__zone')).not.toMatch(/pointer-events:\s*none/);
  });
});
