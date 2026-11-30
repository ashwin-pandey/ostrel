import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('./release-ios.sh', import.meta.url), 'utf8');

// A release is a file other people install, so the script must not be able to ship the wrong thing.
describe('release-ios.sh', () => {
  it('builds an unsigned Release app and never signs or installs it', () => {
    expect(script).toContain('-configuration Release');
    expect(script).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(script).not.toContain('devicectl');
    expect(script).not.toContain('DEVELOPMENT_TEAM');
    expect(script).not.toContain('OSTREL_TEAM_ID');
  });
  it('never carries the Java runtime and says so after the build too', () => {
    expect(script).toContain('unset OSTREL_JVM_RUNTIME_FRAMEWORK');
    expect(script).toContain('OpenJDKRuntime.framework');
    expect(script).toContain('server.jar');
  });
  it('runs the release safety check before packaging, and refuses a dirty tree', () => {
    expect(script.indexOf('check-release-no-test-hook.sh')).toBeGreaterThan(-1);
    expect(script.indexOf('check-release-no-test-hook.sh')).toBeLessThan(script.indexOf('zip -qry'));
    expect(script).toContain('uncommitted changes');
  });
  it('writes a checksum and updates the README line', () => {
    expect(script).toContain('shasum -a 256');
    expect(script).toContain('update-readme-release.ts');
  });
});
