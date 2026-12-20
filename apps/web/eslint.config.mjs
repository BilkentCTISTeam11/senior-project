// @ts-check
import reactHooks from 'eslint-plugin-react-hooks';
import root from '../../eslint.config.mjs';

export default [
  ...root,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs['recommended-latest'].rules,
    },
  },
  {
    // Standalone Node scripts for the Playwright e2e (support servers, seeds, replay harness), run directly by Node:
    // Node globals (same set as the root config's script blocks).
    files: ['e2e/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
        performance: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    // The phase-4 replay harness also evaluates snippets inside the Playwright page (page.evaluate), where `window` exists.
    files: ['e2e/harness/phase4-replay.mjs'],
    languageOptions: { globals: { window: 'readonly' } },
  },
];
