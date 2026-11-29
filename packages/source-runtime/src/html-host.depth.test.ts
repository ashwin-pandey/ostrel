import { describe, expect, it } from 'vitest';
import { createHtmlHost, MAX_HTML_DEPTH } from './html-host';

// S1-03 (security review, Phase 1): deeply nested markup made parsing quadratic and could pin a worker for the whole
// wall-clock budget. Parsing now refuses documents nested deeper than MAX_HTML_DEPTH before it starts.
const ctx = { signal: new AbortController().signal } as never;
const parse = (doc: string) => (createHtmlHost()().html as Record<string, (c: never, ...a: unknown[]) => unknown>)['parse']?.(ctx, doc);

describe('html host nesting limit', () => {
  it('refuses a document nested far past the limit, fast, instead of parsing it', () => {
    const doc = '<div>'.repeat(1_000_000); // 5 MB: the size check alone lets this through; parsing it takes over 20 s
    const start = Date.now();
    expect(() => parse(doc)).toThrow(/nested too deeply/);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('accepts a document right at the limit and refuses one just past it', () => {
    expect(() => parse('<div>'.repeat(MAX_HTML_DEPTH) + 'x' + '</div>'.repeat(MAX_HTML_DEPTH))).not.toThrow();
    expect(() => parse('<div>'.repeat(MAX_HTML_DEPTH + 1) + 'x' + '</div>'.repeat(MAX_HTML_DEPTH + 1))).toThrow(/nested too deeply/);
  });

  it('closing tags bring the depth back down: a long flat document is fine', () => {
    expect(() => parse('<div><span>x</span></div>'.repeat(50_000))).not.toThrow();
  });

  it('void elements, comments and elements that close themselves do not count as nesting', () => {
    expect(() => parse('<br><img src="x"><input><hr><meta>'.repeat(2_000))).not.toThrow();
    expect(() => parse('<ul>' + '<li>item'.repeat(2_000) + '</ul>')).not.toThrow(); // </li> is optional in HTML
    expect(() => parse('<p>para'.repeat(2_000))).not.toThrow(); // so is </p>
    expect(() => parse('<!-- <div><div><div> -->'.repeat(2_000))).not.toThrow();
  });
});
