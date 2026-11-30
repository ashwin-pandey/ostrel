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

  // A build that lacks the Java launcher starts fine but breaks every Android source, so the script must refuse to ship one.
  it('refuses to install a build without the Java runtime settings or with a stubbed launcher', () => {
    for (const name of ['OSTREL_JVM_RUNTIME_FRAMEWORK', 'OSTREL_JVM_JNI_INCLUDE', 'OSTREL_JVM_SERVER_JAR', 'OSTREL_JVM_LOGGING_SHIM_JAR']) expect(script).toContain(name);
    expect(script).toContain('refusing to install');
    expect(script).toContain('built without the JVM runtime');
    expect(script.indexOf('built without the JVM runtime')).toBeLessThan(script.indexOf('devicectl device install'));
  });
  it('never stops the running app when it launches', () => {
    expect(script).not.toContain('--terminate-existing');
  });
});

