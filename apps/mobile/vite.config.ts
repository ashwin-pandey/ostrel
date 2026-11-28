import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// One version for the whole project: the root package.json. scripts/ios-install.sh writes the same number into the Xcode project.
const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export default defineConfig({ base: './', define: { __APP_VERSION__: JSON.stringify(version) }, build: { target: 'es2022', outDir: 'dist' } });
