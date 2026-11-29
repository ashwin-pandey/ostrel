import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const version = (p: string) => (JSON.parse(read(p)) as { version: string }).version;
const SEMVER = /^\d+\.\d+\.\d+$/;

describe('the app version', () => {
  it('is one plain x.y.z number, the same in the root and in the mobile app', () => {
    expect(version('package.json')).toMatch(SEMVER);
    expect(version('apps/mobile/package.json')).toBe(version('package.json'));
  });

  it('has an entry at the top of CHANGELOG.md, so every version that ships says what changed', () => {
    const first = /^## (\d+\.\d+\.\d+) /m.exec(read('CHANGELOG.md'));
    expect(first?.[1]).toBe(version('package.json'));
  });

  it('never lists a version twice in the changelog', () => {
    const headings = [...read('CHANGELOG.md').matchAll(/^## (\d+\.\d+\.\d+) /gm)].map((m) => m[1]);
    expect(new Set(headings).size).toBe(headings.length);
  });
});
