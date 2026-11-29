import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// White text on every rust or red fill, and readable text everywhere else. The cascade is resolved here, with
// specificity and order, over the real stylesheets in the order the app loads them: a later, more specific rule such as
// `a.btn { color: inherit }` once took the white text off every button that is a link.
const dir = dirname(fileURLToPath(import.meta.url));
const src = resolve(dir, '..');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = strip(readFileSync(join(dir, 'tokens.css'), 'utf8'));
const SHEETS = ['shell.css', 'components.css', 'detail.css', 'reader.css'].map((f) => strip(readFileSync(join(dir, f), 'utf8')));

type Rule = { selector: string; decls: Map<string, string>; specificity: [number, number, number]; order: number };
const rules: Rule[] = [];
let order = 0;
for (const css of SHEETS) {
  for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>();
    for (const d of m[2]!.split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
    for (const sel of m[1]!.split(',').map((s) => s.trim()).filter(Boolean)) rules.push({ selector: sel, decls, specificity: specificityOf(sel), order: order++ });
  }
}

function specificityOf(sel: string): [number, number, number] {
  const tag = /^[a-z][a-z0-9]*/i.test(sel) ? 1 : 0;
  const classes = (sel.match(/\.[A-Za-z0-9_-]+/g) ?? []).length + (sel.match(/\[[^\]]+\]/g) ?? []).length + (sel.match(/:(?!not\()[a-z-]+/g) ?? []).length;
  return [0, classes, tag];
}

/** Does a simple compound selector (tag, classes, `:not(.x)`) match this element? State pseudo-classes never match. */
function matches(sel: string, tag: string, classes: string[]): boolean {
  if (/[ >+~]/.test(sel.replace(/:not\([^)]*\)/g, ''))) return false; // descendant selectors are not about the element itself
  if (/\[|::|:(?!not\()/.test(sel)) return false; // states and attributes
  const t = /^[a-z][a-z0-9]*/i.exec(sel)?.[0];
  if (t && t !== tag) return false;
  for (const c of sel.replace(/:not\([^)]*\)/g, '').match(/\.[A-Za-z0-9_-]+/g) ?? []) if (!classes.includes(c.slice(1))) return false;
  for (const n of sel.matchAll(/:not\(\.([A-Za-z0-9_-]+)\)/g)) if (classes.includes(n[1]!)) return false;
  return true;
}

function resolveProp(prop: string, tag: string, classes: string[]): string | undefined {
  const hits = rules.filter((r) => r.decls.has(prop) && matches(r.selector, tag, classes));
  hits.sort((a, b) => a.specificity[1] - b.specificity[1] || a.specificity[2] - b.specificity[2] || a.order - b.order);
  return hits.at(-1)?.decls.get(prop);
}

const WHITE = new Set(['#fff', '#ffffff', 'white', 'var(--fg-on-brand)', 'var(--fg-on-danger)']);
const FILLS = /var\(--(?:brand-fill(?:-strong|-pressed)?|danger-fill|rust-(?:500|600|700))\)|#(?:d9522b|b23f1e|c4471f|e8764f)/i;

function declared(name: string): string {
  let v = new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim() ?? '';
  for (let i = 0; i < 5 && v.startsWith('var('); i++) v = new RegExp(`${v.slice(4, -1)}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim() ?? '';
  return v;
}
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex: string) => [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16))).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe('filled buttons have white labels, whatever element they are', () => {
  // Every class list the app gives to something that uses a filled button style, found in the source.
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
  const used = new Set<string>();
  for (const f of files(src).filter((x) => /\.tsx$/.test(x) && !/\.test\.tsx$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/className="([^"]*\bbtn--(?:primary|danger)\b[^"]*)"/g)) used.add(m[1]!);
    for (const m of text.matchAll(/className=\{`([^`]*)`\}/g)) {
      const base = m[1]!.replace(/\$\{[^}]*\}/g, '').trim();
      if (/^btn\b/.test(base)) {
        used.add(`${base} btn--primary`.replace(/\s+/g, ' '));
        used.add(`${base} btn--danger`.replace(/\s+/g, ' '));
      }
    }
  }
  used.add('btn btn--primary');
  used.add('btn btn--primary btn--sm');
  used.add('btn btn--danger');

  it('the app uses a spread of filled button class lists (the scan is not empty)', () => {
    expect(used.size).toBeGreaterThanOrEqual(6);
  });

  it.each([...used].sort())('"%s" has white text on a rust or red fill, as a link and as a button', (cls) => {
    const classes = cls.split(/\s+/);
    for (const tag of ['a', 'button']) {
      const bg = resolveProp('background', tag, classes);
      const color = resolveProp('color', tag, classes);
      if (!classes.some((c) => c === 'btn--primary' || c === 'btn--danger')) continue;
      expect(bg, `${tag}.${cls} background`).toMatch(FILLS);
      expect(WHITE.has(color ?? ''), `${tag}.${cls} text colour is ${color}`).toBe(true);
    }
  });

  it('a secondary button keeps dark text on its light fill, as a link too', () => {
    for (const tag of ['a', 'button']) {
      expect(resolveProp('color', tag, ['btn']), tag).toBe('var(--fg-1)');
      expect(resolveProp('color', tag, ['btn', 'btn--sm', 'btn--touch']), tag).toBe('var(--fg-1)');
    }
  });
});

describe('every rule that paints a rust or red fill sets white text, or is a fill with no text', () => {
  // Fills that carry no label: the colour of a switch, a bar or a tile (a tile's letter takes its colour from `.cv`).
  const NO_TEXT = new Set(['.switch:checked', '.usage__seg--downloads', '.progress__fill', '.cv', '.cv--c2', '.btn--primary:active:not(:disabled)']);
  it('finds the filled rules and checks each one', () => {
    const filled = rules.filter((r) => FILLS.test(r.decls.get('background') ?? ''));
    expect(filled.length).toBeGreaterThan(5);
    const offenders = filled.filter((r) => !NO_TEXT.has(r.selector) && !WHITE.has(r.decls.get('color') ?? '')).map((r) => `${r.selector} (color: ${r.decls.get('color') ?? 'none'})`);
    expect(offenders).toEqual([]);
  });
});

describe('contrast of the labels', () => {
  const ratio = (a: string, b: string) => Math.round(contrast(a, b) * 100) / 100;
  it('white on the danger fill is at least 4.5:1', () => {
    expect(ratio('#ffffff', declared('--danger-fill'))).toBeGreaterThanOrEqual(4.5);
  });
  it('a disabled button is still readable: its label on its fill is at least 4.5:1', () => {
    const rule = rules.filter((r) => r.selector === '.btn:disabled').map((r) => r.decls);
    const color = rule.map((d) => d.get('color')).find(Boolean)!;
    const bg = rule.map((d) => d.get('background')).find(Boolean)!;
    expect(ratio(declared(color.slice(4, -1)), declared(bg.slice(4, -1)))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('tap targets of selectable buttons', () => {
  it('the reader mode buttons are at least 44 px tall', () => {
    const reader = rules.filter((r) => r.selector === '.seg__btn').map((r) => r.decls.get('min-height')).find(Boolean);
    expect(reader).toBe('44px');
  });
});
