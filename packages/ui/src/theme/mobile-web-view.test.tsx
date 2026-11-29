import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FilterDef } from '@ostrel/shared';
import { Sheet } from '../components/Sheet';
import { SourceFilters } from '../screens/browse/SourceFilters';

// jsdom has no layout, so a page that zooms or overflows on a phone cannot be measured here. These tests pin the rules
// that cause it: iOS zooms the page in when a form control under 16px gets focus (and leaves it zoomed), a rule that
// lets text inflate on rotation, and a bottom sheet that can grow a horizontal scroller or a visible scroll bar.
const dir = dirname(fileURLToPath(import.meta.url));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const sheets: Record<string, string> = {};
for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) sheets[f] = strip(readFileSync(resolve(dir, f), 'utf8'));
const all = Object.values(sheets).join('\n');

type Rule = { selectors: string[]; body: string };
const rules = (css: string): Rule[] => [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`))?.[1]?.trim();
/** The first pixel value in a font-size declaration, or the floor of a max(...) call. */
const minPx = (value: string) => Math.min(...[...value.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])));

describe('form controls never trigger the iOS focus zoom', () => {
  it('a base rule sets every text control to at least 16px', () => {
    const base = rules(all).filter((r) => ['input', 'select', 'textarea'].every((t) => r.selectors.includes(t)));
    expect(base.length).toBeGreaterThan(0);
    const size = decl(base[0]!.body, 'font-size');
    expect(size).toBeDefined();
    expect(minPx(size!)).toBeGreaterThanOrEqual(16);
  });

  it('no class used on a text control sets a smaller size', () => {
    for (const cls of ['.search', '.field']) {
      for (const r of rules(all).filter((x) => x.selectors.some((s) => s === cls || s.startsWith(`${cls}:`) || s.startsWith(`${cls}.`)))) {
        const size = decl(r.body, 'font-size');
        if (size) expect(minPx(size), `${r.selectors.join(', ')}`).toBeGreaterThanOrEqual(16);
      }
    }
  });

  it('every text control the filter sheet renders is covered by those rules', () => {
    const defs: FilterDef[] = [
      { type: 'text', key: 'q', label: 'Title' },
      { type: 'select', key: 's', label: 'Status', options: [{ value: 'a', label: 'A' }] },
    ] as FilterDef[];
    const { container } = render(<SourceFilters defs={defs} values={{}} onApply={() => undefined} onReset={() => undefined} onClose={() => undefined} />);
    const controls = container.ownerDocument.querySelectorAll('input:not([type=radio]):not([type=checkbox]), select, textarea');
    expect(controls.length).toBeGreaterThan(0);
    for (const el of controls) {
      const own = [...el.classList].flatMap((c) => rules(all).filter((r) => r.selectors.includes(`.${c}`)).map((r) => decl(r.body, 'font-size')).filter(Boolean));
      for (const size of own) expect(minPx(size!)).toBeGreaterThanOrEqual(16);
    }
  });

  it('the text size never inflates on its own after a rotation', () => {
    const r = rules(all).find((x) => x.selectors.includes('html'));
    const body = rules(all).filter((x) => x.selectors.includes('html')).map((x) => x.body).join(';');
    expect(r).toBeDefined();
    expect(body).toMatch(/-webkit-text-size-adjust:\s*100%/);
  });
});

describe('the bottom sheet', () => {
  const sheet = rules(all).filter((r) => r.selectors.includes('.sheet')).map((r) => r.body).join(';');
  it('never scrolls sideways and breaks long unbroken text instead of widening', () => {
    expect(sheet).toMatch(/overflow-x:\s*hidden/);
    expect(sheet).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it('scrolls only when its content is taller than the sheet, and keeps the bounce inside', () => {
    expect(sheet).toMatch(/overflow-y:\s*auto/);
    expect(sheet).toMatch(/overscroll-behavior(-y)?:\s*contain/);
  });
  it('is capped by the dynamic viewport height so the browser toolbars do not push it off screen', () => {
    expect(sheet).toMatch(/max-height:\s*88dvh/);
  });
  it('hides the touch scroll indicator', () => {
    expect(rules(all).some((r) => r.selectors.includes('.sheet::-webkit-scrollbar') && /display:\s*none/.test(r.body))).toBe(true);
    expect(sheet).toMatch(/scrollbar-width:\s*none/);
  });
  it('a chip with one very long label wraps inside the row instead of widening it', () => {
    const chip = rules(all).filter((r) => r.selectors.includes('.chip-btn')).map((r) => r.body).join(';');
    expect(chip).toMatch(/max-width:\s*100%/);
    expect(chip).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it('renders as one dialog at the document root with no inline width that could exceed the screen', () => {
    render(<Sheet title="Filters"><div>content</div></Sheet>);
    const el = document.querySelector('.sheet') as HTMLElement;
    expect(el.parentElement?.className).toBe('sheet-backdrop');
    expect(el.style.width).toBe('');
    expect(el.querySelectorAll('[style*="width"]').length).toBe(0);
  });
});
