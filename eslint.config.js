import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      // generated or vendored iOS content (web bundle copy, Swift package, build output, Cordova shims)
      '**/ios/App/App/public/**',
      '**/ios/vendor/**',
      '**/ios/App/build/**',
      '**/ios/App/Pods/**',
      '**/ios/capacitor-cordova-ios-plugins/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
