import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// One colour scheme: the Ostrel logo (rust #D9522B, sun #FFC11F, paper #FBFAF7). Every brand colour in the UI comes from
// the tokens, and the blue of the earlier design system is gone. These tests measure the contrast of the choices.
const dir = dirname(fileURLToPath(import.meta.url));
const src = resolve(dir, '..');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (f: string) => strip(readFileSync(join(dir, f), 'utf8'));
const tokens = read('tokens.css');
const shell = read('shell.css');
const components = read('components.css');
const detail = read('detail.css');

/** `--name: value` pairs of the first block that defines them (light scheme in tokens.css). */
function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) if (!out.has(m[1]!)) out.set(m[1]!, m[2]!.trim());
  return out;
}
const vars = declarations(tokens);
function resolveToken(name: string, map = vars): string {
  let v = map.get(name);
  for (let i = 0; i < 6 && v?.startsWith('var('); i++) v = map.get(v.slice(4, -1).split(',')[0]!.trim());
  if (!v) throw new Error(`no token ${name}`);
  return v;
}

const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const rule = (css: string, selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join('');

const PAPER = resolveToken('--bg-page');
const WHITE = '#FFFFFF';

describe('the scheme is the logo', () => {
  it('rust, sun and paper are exactly the logo colours', () => {
    expect(resolveToken('--rust-500').toLowerCase()).toBe('#d9522b');
    expect(resolveToken('--sun-400').toLowerCase()).toBe('#ffc11f');
    expect(PAPER.toLowerCase()).toBe('#fbfaf7');
    expect(resolveToken('--brand-fill').toLowerCase()).toBe('#d9522b');
  });
});

describe('contrast of the choices (measured)', () => {
  const ratio = (a: string, b: string) => Math.round(contrast(a, b) * 100) / 100;

  it('white on the exact logo rust is 4.04:1: allowed only for large bold text, which primary buttons are', () => {
    const fill = resolveToken('--brand-fill');
    expect(ratio(WHITE, fill)).toBe(4.04);
    expect(ratio(WHITE, fill)).toBeGreaterThanOrEqual(3); // WCAG AA for large text (18.66px bold, 24px regular)
    const r = rule(shell, '.btn--primary');
    expect(r).toMatch(/background:\s*var\(--brand-fill\)/);
    expect(r).toMatch(/color:\s*var\(--fg-on-brand\)/);
    expect(r).toMatch(/font-size:\s*(18\.66|19|20)px/);
    expect(r).toMatch(/font-weight:\s*(700|800)/);
  });

  it('small fills with white text (small buttons, badges, chips) use the darker rust: at least 4.5:1', () => {
    const strong = resolveToken('--brand-fill-strong');
    expect(ratio(WHITE, strong)).toBeGreaterThanOrEqual(4.5);
    expect(rule(components, '.btn--primary.btn--sm')).toMatch(/background:\s*var\(--brand-fill-strong\)/);
    expect(rule(components, '.cv .ub')).toMatch(/background:\s*var\(--brand-fill-strong\)/);
    expect(rule(components, '.chip-btn[aria-pressed=\'true\']')).toMatch(/background:\s*var\(--brand-fill-strong\)/);
  });

  it('rust text and thin icons on paper use the darker rust: at least 4.5:1', () => {
    const text = resolveToken('--brand-text');
    expect(ratio(text, PAPER)).toBeGreaterThanOrEqual(4.5);
    expect(resolveToken('--fg-link')).toBe(text);
    expect(ratio(text, resolveToken('--brand-tint'))).toBeGreaterThanOrEqual(4.5); // text on the selected-state tint
    expect(rule(shell, '.tab--on')).toMatch(/color:\s*var\(--brand-text\)/);
    expect(rule(shell, '.tab--on')).toMatch(/background:\s*var\(--brand-tint\)/);
  });

  it('the focus ring is visible against the paper (3:1 for interface parts)', () => {
    expect(ratio(resolveToken('--focus-ring'), PAPER)).toBeGreaterThanOrEqual(3);
    expect(rule(shell, '.btn:focus-visible')).toMatch(/var\(--focus-ring\)/);
  });

  it('sun is the small accent, with dark text on it', () => {
    expect(ratio(resolveToken('--fg-on-accent'), resolveToken('--sun-400'))).toBeGreaterThanOrEqual(7);
  });

  it('the pressed state is darker still and still reads (white at least 4.5:1)', () => {
    expect(ratio(WHITE, resolveToken('--brand-fill-pressed'))).toBeGreaterThanOrEqual(4.5);
  });

  it('dark scheme: the fill is dark enough for white text (decision D7), and the pressed state is darker, not lighter', () => {
    const dark = declarations(shell.slice(shell.indexOf('@media (prefers-color-scheme: dark)')));
    expect(dark.get('--fg-on-brand')).toBe('#fff');
    const fill = resolveToken('--rust-600');
    expect(dark.get('--brand-fill')).toBe('var(--rust-600)');
    expect(ratio(WHITE, fill)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(WHITE, dark.get('--brand-fill-pressed')!)).toBeGreaterThanOrEqual(ratio(WHITE, fill));
  });
});

describe('no blue is left', () => {
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? (f === 'fonts' ? [] : files(join(d, f))) : [join(d, f)]));
  const themeCss = files(dir).filter((f) => f.endsWith('.css'));

  /** A hex whose hue is in the blue range (190 to 260 degrees) with some saturation. */
  const isBlue = (hex: string) => {
    const [r, g, b] = rgb(hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex).map((v) => v / 255) as [number, number, number];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min < 0.12) return false;
    const d = max - min;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const hue = (h * 60 + 360) % 360;
    return hue >= 190 && hue <= 260;
  };

  it('no stylesheet in the theme has a blue hex or a blue rgba', () => {
    const found: string[] = [];
    for (const f of themeCss) {
      const css = strip(readFileSync(f, 'utf8'));
      for (const m of css.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) if (isBlue(m[0])) found.push(`${f.split('/').pop()}: ${m[0]}`);
      for (const m of css.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
        const hex = `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
        if (isBlue(hex)) found.push(`${f.split('/').pop()}: ${m[0]}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('nothing refers to a blue token, in styles or in components', () => {
    const offenders = files(src)
      .filter((f) => /\.(css|tsx?)$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /var\(--blue-|--shadow-glow-blue|tone="blue"|'blue'|chip--blue/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(src, ''));
    expect(offenders).toEqual([]);
  });

  it('the brand ramp is rust and sun: tokens define no --blue-*', () => {
    expect([...vars.keys()].filter((k) => k.startsWith('--blue-'))).toEqual([]);
  });

  it('the detail and component sheets use the brand tokens for accents, not literals', () => {
    for (const css of [components, detail, shell]) expect(css).not.toMatch(/accent-color:\s*#/);
  });
});
