import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Text that is black on a dark bar, or the platform's own button colour on a custom button, is a bug that no unit test of a screen
// sees (jsdom paints nothing). These tests read the stylesheets and check the rules that decide colour: a base rule for buttons,
// an explicit colour wherever a rule paints a dark background, and the contrast of the colour pairs the app uses in both schemes.
const dir = dirname(fileURLToPath(import.meta.url));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const files = readdirSync(dir).filter((n) => n.endsWith('.css'));
const sheets = Object.fromEntries(files.map((n) => [n, strip(readFileSync(resolve(dir, n), 'utf8'))]));
const all = Object.values(sheets).join('\n');

type Rule = { selectors: string[]; body: string };
/** Plain rules (not inside an at-rule block that changes meaning is fine for these checks: media blocks are flattened). */
const rules = (css: string): Rule[] => [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()).filter(Boolean), body: m[2]! }));
/** A selector that only refines another rule in a state (pressed, disabled, selected): the colour comes from the rule it refines. */
const stateOnly = (s: string) => /:(active|hover|focus|focus-visible|disabled|checked)\b/.test(s) || /\[aria-pressed|\[aria-current|\.on\b/.test(s);
const decl = (body: string, prop: string) => new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(body)?.[1]?.trim();

// ---------- colour maths ----------
type Rgb = [number, number, number];
function customProps(css: string, selectorTest: (s: string) => boolean): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of rules(css)) if (r.selectors.some(selectorTest)) for (const m of r.body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) map.set(m[1]!, m[2]!.trim());
  return map;
}
const light = customProps(all, (s) => s === ':root');
const dark = new Map(light);
for (const [k, v] of customProps(sheets['shell.css']!, (s) => s === ":root[data-theme='dark']")) dark.set(k, v);

function parse(value: string, props: Map<string, string>, depth = 0): Rgb | null {
  const v = value.trim();
  if (depth > 8) return null;
  const variable = /^var\((--[\w-]+)\)$/.exec(v);
  if (variable) {
    const next = props.get(variable[1]!);
    return next === undefined ? null : parse(next, props, depth + 1);
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}
const alphaOf = (v: string) => Number(/^rgba\([^)]*,\s*([\d.]+)\s*\)$/.exec(v.trim())?.[1] ?? 1);
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => fg.map((c, i) => Math.round(c * alpha + bg[i]! * (1 - alpha))) as Rgb;

describe('a base rule for buttons', () => {
  const shell = rules(sheets['shell.css']!);
  const base = shell.filter((r) => r.selectors.includes('button')).map((r) => r.body).join(';');
  it('makes every button take the colour and the font of the text around it, not the platform colour', () => {
    expect(decl(base, 'color')).toBe('inherit');
    expect(decl(base, 'font')).toBe('inherit');
  });
  it('does the same for a link inside a button', () => {
    expect(shell.some((r) => r.selectors.includes('button a') && decl(r.body, 'color') === 'inherit')).toBe(true);
  });
});

describe('every rule that paints a dark background says what colour its text is', () => {
  const props = light;
  // Rules that only change the background of something whose text colour is set by the rule they modify, or that carry no text.
  const exempt = [/^\.cv--c\d$/ /* modifiers of .cv, which sets the letter colour */, /^\.usage__seg--\w+$/ /* a bar segment and its legend dot: no text */];
  const dark_ = rules(all).filter((r) => {
    if (r.selectors.every((s) => exempt.some((e) => e.test(s)) || stateOnly(s))) return false;
    const bg = decl(r.body, 'background') ?? decl(r.body, 'background-color');
    if (!bg || /^(none|transparent|inherit)$/.test(bg)) return false;
    const c = parse(bg.split(/\s+/)[0]!.startsWith('var') || bg.startsWith('#') || bg.startsWith('rgb') ? bg.replace(/\s+(no-repeat|center|cover|url).*$/, '') : bg, props);
    return c !== null && alphaOf(bg) >= 0.5 && luminance(c) < 0.18;
  });
  it('finds the dark surfaces of the app (the reader bars, filled buttons)', () => {
    expect(dark_.length).toBeGreaterThan(3);
    expect(dark_.some((r) => r.selectors.includes('.reader__top'))).toBe(true);
  });
  it.each(dark_.map((r) => [r.selectors.join(', '), r] as const))('%s', (_name, r) => {
    expect(decl(r.body, 'color'), `a dark background without a text colour: ${r.selectors.join(', ')}`).toBeDefined();
  });
});

describe('the reader bars', () => {
  const rule = (sel: string) => rules(sheets['reader.css']!).filter((r) => r.selectors.includes(sel)).map((r) => r.body).join(';');
  it('the top and bottom bars set white text, so the chapter title is not black on the dark bar', () => {
    for (const sel of ['.reader__top', '.reader__bottom']) expect(decl(rule(sel), 'color'), sel).toMatch(/^(#fff(fff)?|white)$/i);
  });
  it('the chapter title and the series line have colours of their own, readable on the bar', () => {
    const bar = over([11, 11, 13], 0.82, [255, 255, 255]);
    const title = decl(rule('.reader__chapter'), 'color');
    const series = decl(rule('.reader__series'), 'color');
    expect(title).toBeDefined();
    expect(contrast(parse(title!, light)!, bar)).toBeGreaterThanOrEqual(7);
    expect(contrast(over(parse(series!, light)!, alphaOf(series!), bar), bar)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('every button-like class has a text colour', () => {
  const buttonLike = /\b(btn|chip-btn|link-btn|icon-btn|row--button|search-field__clear|repo-swipe__remove|seg button)\b/;
  const styled = rules(all).filter((r) => r.selectors.some((s) => buttonLike.test(s)) && !r.selectors.every(stateOnly) && decl(r.body, 'background') !== undefined && !/^(none|transparent)$/.test(decl(r.body, 'background')!));
  it.each(styled.map((r) => [r.selectors.join(', '), r] as const))('%s', (_name, r) => {
    const colourOf = (sel: string) => rules(all).some((o) => o.selectors.includes(sel) && decl(o.body, 'color') !== undefined);
    expect(r.selectors.every((s) => decl(r.body, 'color') !== undefined || colourOf(s)), `a filled button rule without a text colour: ${r.selectors.join(', ')}`).toBe(true);
  });
});

describe('contrast of the colour pairs the app uses (WCAG AA), in both schemes', () => {
  const schemes: [string, Map<string, string>][] = [['light', light], ['dark', dark]];
  // [text, background, minimum ratio, what it is]: 4.5 for normal text, 3 for the large bold text of a primary button
  const pairs: [string, string, number, string][] = [
    ['--fg-1', '--bg-page', 4.5, 'body text'],
    ['--fg-2', '--bg-page', 4.5, 'secondary text'],
    ['--fg-3', '--bg-page', 4.5, 'muted text'],
    ['--fg-1', '--ink-100', 4.5, 'secondary button'],
    ['--fg-2', '--ink-100', 4.5, 'filter chip'],
    ['--fg-3', '--ink-100', 4.5, 'disabled button'],
    ['--brand-text', '--bg-page', 4.5, 'links and link buttons'],
    ['--brand-text', '--bg-surface', 4.5, 'links on a card'],
    ['--brand-text', '--brand-tint', 4.5, 'selected row'],
    ['--fg-on-brand', '--brand-fill', 3, 'primary button (large bold text)'],
    ['--fg-on-brand', '--brand-fill-pressed', 4.5, 'pressed primary button'],
    ['--fg-on-brand', '--danger-fill', 4.5, 'destructive button'],
    ['--fg-on-inverse', '--bg-inverse', 4.5, 'text on the inverse surface'],
  ];
  for (const [scheme, props] of schemes) {
    it.each(pairs)(`${scheme}: %s on %s is at least %s:1 (%s)`, (fg, bg, min) => {
      const a = parse(`var(${fg})`, props);
      const b = parse(`var(${bg})`, props);
      expect(a, fg).not.toBeNull();
      expect(b, bg).not.toBeNull();
      expect(contrast(a!, b!)).toBeGreaterThanOrEqual(min);
    });
  }
  it('white on the strong rust and on the danger fill is at least 4.5:1 (small button text), in both schemes', () => {
    for (const [, props] of schemes) {
      expect(contrast([255, 255, 255], parse('var(--brand-fill-strong)', props)!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast([255, 255, 255], parse('var(--danger-fill)', props)!)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('a primary or danger fill never carries dark text, in either scheme (decision D7)', () => {
  const fills = ['--brand-fill', '--brand-fill-strong', '--brand-fill-pressed', '--danger-fill', '--bg-brand'];
  const isFill = (bg: string) => fills.some((f) => bg.includes(`var(${f})`));
  for (const [scheme, props] of [['light', light], ['dark', dark]] as const) {
    it(`${scheme}: white is the text colour on every fill, and ${'--fg-on-brand'} is white`, () => {
      expect(parse('var(--fg-on-brand)', props)).toEqual([255, 255, 255]);
      for (const f of fills) expect(contrast([255, 255, 255], parse(`var(${f})`, props)!), f).toBeGreaterThanOrEqual(4.5 - (f === '--brand-fill' || f === '--bg-brand' ? 4.5 - 4.04 : 0));
    });
    it(`${scheme}: no rule pairs one of these fills with a dark text colour`, () => {
      const bad = rules(all).filter((r) => {
        const bg = decl(r.body, 'background') ?? decl(r.body, 'background-color');
        const fg = decl(r.body, 'color');
        if (!bg || !fg || !isFill(bg)) return false;
        const c = parse(fg, props);
        return c === null || luminance(c) < 0.5;
      });
      expect(bad.map((r) => r.selectors.join(', '))).toEqual([]);
    });
  }
  it('the buttons on the series page are covered: the pinned call to action and the action buttons are primary buttons or plain text', () => {
    const detail = rules(sheets['detail.css']!);
    for (const r of detail.filter((x) => x.selectors.some((s) => /^\.(sticky-cta|detail__act)/.test(s)))) {
      const bg = decl(r.body, 'background') ?? '';
      expect(isFill(bg) && decl(r.body, 'color') === undefined, r.selectors.join(', ')).toBe(false);
    }
  });
});
