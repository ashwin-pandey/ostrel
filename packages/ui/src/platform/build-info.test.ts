import { describe, expect, it } from 'vitest';
import { buildTimeLabel, commitLabel, formatBuildInfo, noPlatform, type BuildInfo } from './Platform';

const info: BuildInfo = { version: '0.4.1', build: '337', commit: 'abcdef0123456789', dirty: false, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'debug' };
const device = { osVersion: 'iOS 26.5', model: 'iPhone16,1' };
const runtime = { embedded: true, state: 'running', heapLimitMb: 512, serverVersion: '1.2.3-abc1234' };

describe('the default platform build info', () => {
  it('has a complete, obviously-not-real value for tests and the web', () => {
    expect(noPlatform.buildInfo).toEqual({ version: '0.0.0', build: '0', commit: 'unknown', dirty: false, builtAt: '', buildType: 'unknown' });
  });
  it('knows no device and no runtime', async () => {
    expect(await noPlatform.deviceInfo()).toBeNull();
    expect(await noPlatform.runtimeInfo()).toBeNull();
  });
});

describe('labels', () => {
  it('shows the commit as seven characters, with a marker when the tree had uncommitted changes', () => {
    expect(commitLabel(info)).toBe('abcdef0');
    expect(commitLabel({ ...info, dirty: true })).toBe('abcdef0 (uncommitted changes)');
    expect(commitLabel({ ...info, commit: 'unknown' })).toBe('unknown');
  });
  it('shows the build time as date and minute in UTC, and says so when there is none', () => {
    expect(buildTimeLabel(info)).toBe('2026-11-29 21:34 UTC');
    expect(buildTimeLabel({ ...info, builtAt: '' })).toBe('unknown');
    expect(buildTimeLabel({ ...info, builtAt: 'not a date' })).toBe('unknown');
  });
});

describe('the copyable build information', () => {
  it('is a short plain-text block with version, build, commit, time, type, device and runtime', () => {
    expect(formatBuildInfo({ buildInfo: info, device, runtime })).toBe(
      [
        'Ostrel 0.4.1 (337)',
        'Commit abcdef0',
        'Built 2026-11-29 21:34 UTC',
        'Build type: debug',
        'Device: iPhone16,1, iOS 26.5',
        'Android extension runtime: included, running, heap limit 512 MB, server 1.2.3-abc1234',
      ].join('\n'),
    );
  });

  it('marks a dirty tree, and says plainly when the runtime is missing or unknown', () => {
    const text = formatBuildInfo({ buildInfo: { ...info, dirty: true }, device: null, runtime: { embedded: false, state: 'unavailable' } });
    expect(text).toContain('Commit abcdef0 (uncommitted changes)');
    expect(text).not.toContain('Device:');
    expect(text).toContain('Android extension runtime: not included');
    expect(formatBuildInfo({ buildInfo: info, device, runtime: null })).toContain('Android extension runtime: not checked');
  });

  it('never carries an address, a file path or a secret-looking run, whatever the fields hold', () => {
    const text = formatBuildInfo({
      buildInfo: { ...info, commit: 'abcdef0', buildType: 'debug' },
      device: { osVersion: 'iOS 26.5 at /private/var/mobile/Containers/Data/Application/AAA/x', model: 'iPhone https://host.example.invalid/x' },
      runtime: { embedded: true, state: 'running', serverVersion: `1.0 ${'ab'.repeat(32)} /Users/someone/jar` },
    });
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/\/(private|Users|var)\b/);
    expect(text).not.toContain('ab'.repeat(32));
    expect(text.split('\n').every((l) => l.length < 160)).toBe(true);
  });
});
