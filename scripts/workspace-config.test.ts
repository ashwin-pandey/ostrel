import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const text = readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8');

// A fresh clone (CI, a contributor) has no stored approvals, and pnpm 12 stops on any dependency install script that is not
// allowed. The one we need is esbuild's; nothing else should ever be allowed without a decision.
describe('pnpm-workspace.yaml', () => {
  it('allows esbuild to run its install script, so a clean `pnpm install --frozen-lockfile` passes', () => {
    expect(text).toMatch(/allowBuilds:\s*\n\s+esbuild: true/);
  });
  it('allows no other dependency to run install scripts', () => {
    const block = text.split('allowBuilds:')[1] ?? '';
    const names = [...block.matchAll(/^\s+([@\w./-]+): (?:true|false)\s*$/gm)].map((m) => m[1]);
    expect(names).toEqual(['esbuild']);
  });
  it('has no other settings than the package list and the build allowance', () => {
    const keys = [...text.matchAll(/^([A-Za-z][\w-]*):/gm)].map((m) => m[1]);
    expect(keys.sort()).toEqual(['allowBuilds', 'packages']);
  });
});
