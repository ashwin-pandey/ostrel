import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
    __BUILD_INFO__: JSON.stringify({ version: '0.0.0-test', build: '0', commit: 'unknown', dirty: false, builtAt: '', buildType: 'debug' }),
  },
  test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'], exclude: ['dist/**', 'node_modules/**', 'android/**'] },
});
