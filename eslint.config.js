import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // design/ is a read-only reference export; .scratch/ holds specs and spikes.
  { ignores: ['**/dist/**', '**/dist-electron/**', '**/node_modules/**', '.claude/**', 'design/**', '.scratch/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/app/src/**/*.{ts,tsx}', 'packages/app/host/*.js'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['packages/server/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts', 'e2e/**/*.ts', '**/*.config.{js,ts}', '.dependency-cruiser.cjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // Loaded into the Electron main process of a test with NODE_OPTIONS=--require, which takes CommonJS.
    files: ['packages/desktop/e2e/*.cjs'],
    languageOptions: { globals: globals.node, sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
