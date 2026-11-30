import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// S-09: the debug Info.plist turns App Transport Security off (the fixture server is plain http). No Release configuration may point at it.
const ios = (p: string) => readFileSync(new URL(`../apps/mobile/ios/App/${p}`, import.meta.url), 'utf8');
const project = ios('App.xcodeproj/project.pbxproj');

/** Every build configuration block of the project with its name and Info.plist. */
const configs = [...project.matchAll(/\{\s*isa = XCBuildConfiguration;[\s\S]*?name = (\w+);\s*\}/g)].map((m) => ({ name: m[1]!, plist: /INFOPLIST_FILE = "?([^";]+)"?;/.exec(m[0])?.[1] }));

describe('release builds and the Info.plist files', () => {
  it('the project has Debug and Release configurations that name an Info.plist', () => {
    expect(configs.filter((c) => c.plist !== undefined).map((c) => c.name).sort()).toEqual(['Debug', 'Release']);
  });
  it('no Release configuration points at the debug plist', () => {
    const release = configs.filter((c) => c.name === 'Release' && c.plist !== undefined);
    expect(release.length).toBeGreaterThan(0);
    for (const c of release) expect(c.plist).toBe('App/Info.plist');
  });
  it('the debug configuration uses the debug plist', () => {
    expect(configs.find((c) => c.name === 'Debug' && c.plist !== undefined)?.plist).toBe('App/Info-Debug.plist');
  });
  it('the release plist never turns App Transport Security off', () => {
    const plist = ios('App/Info.plist');
    expect(plist).not.toMatch(/NSAllowsArbitraryLoads/);
    expect(plist).not.toMatch(/NSAllowsArbitraryLoadsInWebContent/);
    expect(plist).not.toMatch(/NSExceptionDomains/);
  });
  it('only the debug plist allows arbitrary loads', () => {
    expect(ios('App/Info-Debug.plist')).toMatch(/NSAllowsArbitraryLoads/);
  });
});
