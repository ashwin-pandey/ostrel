import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PackageError } from './errors';
import { extractPackage } from './zip-extract';

// S1-01 (security review, Phase 1): the unpacked-size cap must bound memory, not just be checked afterwards.
describe('extractPackage zip bomb', () => {
  it('a 400 MB entry is refused as TOO_BIG without allocating its output (peak memory stays small)', async () => {
    const zip = zipSync({ 'manifest.json': new TextEncoder().encode('{}'), 'index.js': new Uint8Array(400 * 1024 * 1024) }, { level: 9 });
    expect(zip.length).toBeLessThan(1024 * 1024);
    const before = process.resourceUsage().maxRSS;
    const err = await extractPackage(zip).catch((e: unknown) => e);
    const grewMb = (process.resourceUsage().maxRSS - before) / 1024;
    expect(err).toBeInstanceOf(PackageError);
    expect(['TOO_BIG', 'CODE_TOO_BIG']).toContain((err as PackageError).code);
    expect(grewMb).toBeLessThan(250);
  }, 60_000);
});
