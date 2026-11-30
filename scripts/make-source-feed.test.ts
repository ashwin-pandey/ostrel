import { describe, expect, it } from 'vitest';
import { buildSourceFeed } from './make-source-feed';

const base = { repo: 'someone/ostrel', version: '0.5.2', build: 474, date: '2026-11-30', sizeBytes: 6775744, bundleId: 'dev.local.ostrel.x7q4m2', notes: 'Images recover after a bad connection.' };

describe('buildSourceFeed', () => {
  const feed = buildSourceFeed(base);
  const app = feed.apps[0] as Record<string, unknown>;

  it('lists one app with the version, size, date and the release file address', () => {
    expect(feed.apps).toHaveLength(1);
    expect(app['name']).toBe('Ostrel');
    expect(app['bundleIdentifier']).toBe('dev.local.ostrel.x7q4m2');
    expect(app['version']).toBe('0.5.2');
    expect(app['size']).toBe(6775744);
    expect(app['versionDate']).toBe('2026-11-30');
    expect(String(app['downloadURL'])).toBe('https://github.com/someone/ostrel/releases/download/v0.5.2/Ostrel-0.5.2-unsigned.ipa');
  });
  it('keeps the address in the source so it follows the latest release', () => {
    expect(feed.sourceURL).toBe('https://github.com/someone/ostrel/releases/latest/download/source.json');
  });
  it('says the build number in the description and never claims a signature or a developer account', () => {
    expect(String(app['versionDescription'])).toContain('build 474');
    expect(JSON.stringify(feed).toLowerCase()).not.toContain('signed by');
  });
  it('refuses a repository name that is not owner/name, a bad version, or an empty size', () => {
    expect(() => buildSourceFeed({ ...base, repo: 'not a repo' })).toThrow();
    expect(() => buildSourceFeed({ ...base, repo: 'a/b/c' })).toThrow();
    expect(() => buildSourceFeed({ ...base, version: 'v1' })).toThrow();
    expect(() => buildSourceFeed({ ...base, sizeBytes: 0 })).toThrow();
  });
  it('is plain JSON that round-trips', () => {
    expect(JSON.parse(JSON.stringify(feed))).toEqual(feed);
  });
});
