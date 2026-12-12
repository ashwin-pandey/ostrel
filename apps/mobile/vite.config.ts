import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { computeBuildInfo } from './build-info';

// iOS takes its version from the root package.json (scripts/ios-install.sh writes it into the Xcode project). Android has its own,
// in android/version.json, and `android:sync` sets OSTREL_PLATFORM=android so the bundle shows that one. The two never mix.
const versionFile = process.env.OSTREL_PLATFORM === 'android' ? './android/version.json' : '../../package.json';
const version = (JSON.parse(readFileSync(new URL(versionFile, import.meta.url), 'utf8')) as { version: string }).version;

export default defineConfig(({ mode }) => ({
  base: './',
  // __BUILD_INFO__: build number (commit count), commit, time, dirty flag and build type, fixed when the bundle is built.
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_INFO__: JSON.stringify(computeBuildInfo({ version, mode })) },
  build: { target: 'es2022', outDir: 'dist' },
}));
