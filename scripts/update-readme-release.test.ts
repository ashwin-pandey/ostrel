import { describe, expect, it } from 'vitest';
import { updateReadmeRelease } from './update-readme-release';

const README = ['# Ostrel', '', '<!-- release:start -->', 'old', '<!-- release:end -->', '', 'Text.'].join('\n');
const info = { version: '0.5.2', build: 474, date: '2026-11-30' };

describe('updateReadmeRelease', () => {
  it('replaces what is between the markers with the version, build and date', () => {
    const out = updateReadmeRelease(README, info);
    expect(out).toContain('<b>0.5.2</b>');
    expect(out).toContain('build 474');
    expect(out).toContain('Latest iOS build');
    expect(out).toContain('2026-11-30');
    expect(out).not.toContain('old');
    expect(out.startsWith('# Ostrel')).toBe(true);
    expect(out.endsWith('Text.')).toBe(true);
  });
  it('is idempotent', () => {
    const once = updateReadmeRelease(README, info);
    expect(updateReadmeRelease(once, info)).toBe(once);
  });
  it('writes the Android line between its own markers and leaves the iOS line alone', () => {
    const both = ['<!-- release:start -->', 'ios', '<!-- release:end -->', '<!-- release-android:start -->', 'old', '<!-- release-android:end -->'].join('\n');
    const out = updateReadmeRelease(both, { version: '0.5.3', build: 498, date: '2026-12-12' }, 'android');
    expect(out).toContain('Latest Android build <b>0.5.3</b> (build 498), 2026-12-12');
    expect(out).toContain('ios');
    expect(out).not.toContain('old');
    expect(() => updateReadmeRelease(README, info, 'android')).toThrow(/release-android:start/);
  });
  it('refuses a README without the markers instead of guessing where to write', () => {
    expect(() => updateReadmeRelease('# Ostrel\n', info)).toThrow(/release:start/);
  });
  it('refuses a version that is not x.y.z or a build that is not a positive whole number', () => {
    expect(() => updateReadmeRelease(README, { ...info, version: '1.0' })).toThrow();
    expect(() => updateReadmeRelease(README, { ...info, build: 0 })).toThrow();
    expect(() => updateReadmeRelease(README, { ...info, date: 'today' })).toThrow();
  });
});
