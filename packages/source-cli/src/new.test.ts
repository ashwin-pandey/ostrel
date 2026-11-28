import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ManifestSchema } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { newSource } from './new';
import { tmp } from './testhelp';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const sdkDir = resolve(repoRoot, 'packages/source-sdk');

describe('new', () => {
  it('creates manifest.json, index.ts and recorded fixtures that only mention example.invalid', () => {
    const dir = join(tmp(), 'my');
    newSource(dir, 'com.example.mysource');
    const manifest = ManifestSchema.parse(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
    expect(manifest.domains).toEqual(['example.invalid']);
    const text = ['manifest.json', 'index.ts', 'fixtures/http.json'].map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    const hosts = [...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.every((h) => h === 'example.invalid')).toBe(true);
  });

  it('rejects an invalid id and never overwrites a directory', () => {
    const base = tmp();
    expect(() => newSource(join(base, 'a'), 'Not Valid')).toThrow(/not a valid package id/);
    expect(existsSync(join(base, 'a'))).toBe(false);
    newSource(join(base, 'b'), 'com.example.b');
    expect(() => newSource(join(base, 'b'), 'com.example.b')).toThrow(/already exists/);
  });

  it('type-checks and passes the repo guard when placed under packages/source-sdk/examples', () => {
    const dir = join(sdkDir, 'examples', `scaffold-check-${process.pid}`);
    try {
      newSource(dir, 'com.example.scaffold', { sdkImport: '../../src/index' });
      const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
      expect(() => execFileSync(process.execPath, [tsc, '-p', join(sdkDir, 'tsconfig.json'), '--noEmit'], { stdio: 'pipe' })).not.toThrow();
      const tsx = createRequire(import.meta.url).resolve('tsx');
      expect(() => execFileSync(process.execPath, ['--import', tsx, join(repoRoot, 'scripts/check-no-bundled-sources.ts')], { cwd: repoRoot, stdio: 'pipe' })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000); // spawns tsc and the guard; slow on a loaded machine
});

