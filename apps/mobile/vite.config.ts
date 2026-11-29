import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { computeBuildInfo } from './build-info';

// One version for the whole project: the root package.json. scripts/ios-install.sh writes the same number into the Xcode project.
const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export default defineConfig(({ mode }) => ({
  base: './',
  // __BUILD_INFO__: build number (commit count), commit, time, dirty flag and build type, fixed when the bundle is built.
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_INFO__: JSON.stringify(computeBuildInfo({ version, mode })) },
  build: { target: 'es2022', outDir: 'dist' },
}));
