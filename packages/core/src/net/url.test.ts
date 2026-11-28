import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HttpUrl } from '../ports';
import { BadUrlError } from '../sources/errors';
import { formatUrl, hostMatches, parseStrictUrl, resolveUrl } from './url';

const table = JSON.parse(readFileSync(new URL('../../../shared/fixtures/url-differential.json', import.meta.url), 'utf8')) as {
  input: string;
  expected: HttpUrl | 'reject';
}[];

describe('parseStrictUrl', () => {
  it('every row of url-differential.json is rejected or normalized as expected', () => {
    expect(table.length).toBeGreaterThan(25);
    for (const row of table) {
      if (row.expected === 'reject') {
        expect(() => parseStrictUrl(row.input), JSON.stringify(row.input)).toThrow(BadUrlError);
      } else {
        expect(parseStrictUrl(row.input), JSON.stringify(row.input)).toEqual(row.expected);
      }
    }
  });

  it('BadUrlError carries the stable code BAD_URL', () => {
    try {
      parseStrictUrl('http://x.example.invalid/');
      expect.unreachable();
    } catch (e) {
      expect((e as BadUrlError).code).toBe('BAD_URL');
    }
  });

  it('formatUrl gives one canonical string for every typed variant', () => {
    const variants = ['https://r.example.invalid/c', ' HTTPS://R.EXAMPLE.INVALID./c ', 'https://r.example.invalid:443/c#x'];
    expect(new Set(variants.map((v) => formatUrl(parseStrictUrl(v)))).size).toBe(1);
    expect(formatUrl(parseStrictUrl(variants[0] as string))).toBe('https://r.example.invalid/c');
  });
});

describe('resolveUrl', () => {
  const base = parseStrictUrl('https://r.example.invalid/repo/v1/catalog.json?x=1');
  it('resolves relative, absolute-path, dot-segment and absolute references', () => {
    expect(formatUrl(resolveUrl(base, 'pkg/a.zip'))).toBe('https://r.example.invalid/repo/v1/pkg/a.zip');
    expect(formatUrl(resolveUrl(base, '/pkg/a.zip'))).toBe('https://r.example.invalid/pkg/a.zip');
    expect(formatUrl(resolveUrl(base, '../pkg/a.zip'))).toBe('https://r.example.invalid/repo/pkg/a.zip');
    expect(formatUrl(resolveUrl(base, './a.zip'))).toBe('https://r.example.invalid/repo/v1/a.zip');
    expect(formatUrl(resolveUrl(base, '?y=2'))).toBe('https://r.example.invalid/repo/v1/catalog.json?y=2');
    expect(formatUrl(resolveUrl(base, 'https://cdn.example.invalid/a.zip'))).toBe('https://cdn.example.invalid/a.zip');
  });
  it('a reference cannot climb above the root', () => {
    expect(formatUrl(resolveUrl(base, '../../../../a.zip'))).toBe('https://r.example.invalid/a.zip');
  });
  it('rejects http, protocol-relative, backslash and control-character references', () => {
    for (const ref of ['http://r.example.invalid/a', '//evil.example.invalid/a', 'a\\b', 'a\tb', 'javascript:alert(1)', 'data:text/plain,x', '']) {
      expect(() => resolveUrl(base, ref), JSON.stringify(ref)).toThrow(BadUrlError);
    }
  });
});

describe('hostMatches', () => {
  it('exact, *.x matches a.x and a.b.x, *.x does not match x', () => {
    expect(hostMatches('a.example.invalid', ['a.example.invalid'])).toBe(true);
    expect(hostMatches('b.example.invalid', ['a.example.invalid'])).toBe(false);
    expect(hostMatches('a.example.invalid', ['*.example.invalid'])).toBe(true);
    expect(hostMatches('a.b.example.invalid', ['*.example.invalid'])).toBe(true);
    expect(hostMatches('example.invalid', ['*.example.invalid'])).toBe(false);
    expect(hostMatches('evilexample.invalid', ['*.example.invalid'])).toBe(false);
    expect(hostMatches('a.example.invalid', [])).toBe(false);
  });
});
