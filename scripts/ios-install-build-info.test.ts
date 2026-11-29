import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('./ios-install.sh', import.meta.url), 'utf8');

// The build number the web bundle shows must be the one Xcode gets (CURRENT_PROJECT_VERSION), and the build type must be the
// native configuration, so About never disagrees with the Home Screen icon's own version.
describe('ios-install.sh and the build information', () => {
  const webBuild = script.indexOf('vite build');
  const computed = script.indexOf('APP_BUILD=');
  it('works out the build number before the web build', () => {
    expect(computed).toBeGreaterThan(-1);
    expect(computed).toBeLessThan(webBuild);
  });
  it('gives the web build the same number and the native configuration as build type', () => {
    const line = script.split('\n').find((l) => l.includes('vite build')) ?? '';
    expect(line).toContain('OSTREL_BUILD_NUMBER="$APP_BUILD"');
    expect(line).toContain('OSTREL_BUILD_TYPE=debug');
  });
  it('still passes the number to Xcode', () => {
    expect(script).toContain('CURRENT_PROJECT_VERSION="$APP_BUILD"');
  });
});
