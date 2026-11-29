import { describe, expect, it } from 'vitest';
import { computeBuildInfo } from './build-info';

const NOW = new Date('2026-11-29T21:34:56.000Z');
const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const git = (answers: Record<string, string | Error>) => (args: string) => {
  const a = answers[args];
  if (a === undefined) throw new Error(`unexpected git ${args}`);
  if (a instanceof Error) throw a;
  return a;
};
const clean = { 'rev-list --count HEAD': '337\n', 'rev-parse HEAD': `${HASH}\n`, 'status --porcelain --untracked-files=no': '' };

describe('computeBuildInfo', () => {
  it('uses the commit count as the build number (the native CURRENT_PROJECT_VERSION), the commit, the time and the mode', () => {
    expect(computeBuildInfo({ version: '0.4.1', mode: 'production', env: {}, git: git(clean), now: NOW })).toEqual({
      version: '0.4.1', build: '337', commit: HASH, dirty: false, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'release',
    });
    expect(computeBuildInfo({ version: '0.4.1', mode: 'development', env: {}, git: git(clean), now: NOW }).buildType).toBe('debug');
  });

  it('marks a tree with uncommitted changes to tracked files as dirty', () => {
    const info = computeBuildInfo({ version: '1.0.0', mode: 'production', env: {}, git: git({ ...clean, 'status --porcelain --untracked-files=no': ' M apps/mobile/x.ts\n' }), now: NOW });
    expect(info.dirty).toBe(true);
  });

  it('lets the install script pass the same values it gives Xcode, so the two always agree', () => {
    const info = computeBuildInfo({
      version: '1.0.0', mode: 'production', now: NOW, git: git(clean),
      env: { OSTREL_BUILD_NUMBER: '400', OSTREL_BUILD_TYPE: 'debug', OSTREL_COMMIT: '1234567', OSTREL_DIRTY: '1', OSTREL_BUILT_AT: '2026-01-02T03:04:05.000Z' },
    });
    expect(info).toMatchObject({ build: '400', buildType: 'debug', commit: '1234567', dirty: true, builtAt: '2026-01-02T03:04:05.000Z' });
  });

  it('ignores values that are not what they should be', () => {
    const info = computeBuildInfo({
      version: '1.0.0', mode: 'production', now: NOW, git: git(clean),
      env: { OSTREL_BUILD_NUMBER: 'abc; rm -rf', OSTREL_BUILD_TYPE: 'staging', OSTREL_COMMIT: 'not hex!', OSTREL_BUILT_AT: 'yesterday', OSTREL_DIRTY: 'maybe' },
    });
    expect(info).toEqual({ version: '1.0.0', build: '337', commit: HASH, dirty: false, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'release' });
  });

  it('outside a git checkout it says so instead of failing the build', () => {
    const info = computeBuildInfo({ version: '1.0.0', mode: 'production', env: {}, git: () => { throw new Error('not a git repository'); }, now: NOW });
    expect(info).toEqual({ version: '1.0.0', build: '0', commit: 'unknown', dirty: false, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'release' });
  });
});
