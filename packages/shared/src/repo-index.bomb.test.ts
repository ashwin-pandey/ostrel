import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseRepoIndex, RepoIndexError } from './repo-index';

// S1-01 (security review, Phase 1): the decompression cap must bound memory, not just be checked afterwards.
describe('parseRepoIndex gzip bomb', () => {
  it('a 400 MB gzip bomb is refused as TOO_LARGE without allocating its output (peak memory stays small)', () => {
    const bomb = gzipSync(new Uint8Array(400 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(1024 * 1024); // small enough to pass the compressed-size check
    const before = process.resourceUsage().maxRSS;
    let code = '';
    try {
      parseRepoIndex(bomb);
    } catch (e) {
      code = e instanceof RepoIndexError ? e.code : String(e);
    }
    const grewMb = (process.resourceUsage().maxRSS - before) / 1024; // maxRSS is in KiB
    expect(code).toBe('TOO_LARGE');
    expect(grewMb).toBeLessThan(250); // unfixed: about 1 GB for this input
  }, 60_000);
});
