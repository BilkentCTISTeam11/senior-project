// @ts-check
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/**
 * Root flat config. ESLint 10 looks up the nearest config per file, so
 * apps/web/eslint.config.mjs extends this and adds React-specific rules.
 */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      'apps/api/src/generated/**',
      'infra/data/**',
      // OC-12: git-ignored experiment and replay outputs (owner captures read by path; scratch scripts), never source.
      'oc12-experiments-out/**',
      'seed/assets/**',
      'ml/**',
      'docs/tasks/catalog/CV2-20-scripts/**',
      'apps/landing/.generated/**',
      'apps/landing/out/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      // CV2-17: a bare toLocaleLowerCase()/toLocaleUpperCase() depends on the runtime locale (a Turkish host maps I to ı); pass the
      // locale explicitly, or use the locale-free toLowerCase() / the shared slug fold (@keyif/catalog-manifest/tr-fold).
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name=/^toLocale(Lower|Upper)Case$/][arguments.length=0]',
          message:
            'Pass a locale (e.g. toLocaleLowerCase("tr")) or use toLowerCase()/slugBase: a bare toLocale*Case() depends on the host locale (CV2-17).',
        },
      ],
    },
  },
  {
    // NestJS resolves constructor dependencies from emitted decorator metadata;
    // `import type` would erase the class at runtime and break injection.
    files: ['apps/api/**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  {
    // OPS-01 owner export tooling: reads untyped rows from raw pg/JSON dumps, so `any` is deliberate here.
    files: ['tools/ops/**/*.mts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // LP-01: the landing's dev-only Node scripts (export:animatic).
    files: ['apps/landing/scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    // OC-02: the Blender runner's integration driver, a standalone Node script run by infra/docker/blender-runner-it.sh.
    files: ['infra/docker/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        AbortController: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
  },
  {
    // AI room design branch: standalone Node scripts (eval runners, prisma local migration, visual-eval tools),
    // run directly by Node, not bundled for the browser: Node globals.
    files: [
      'apps/api/prisma/scripts/**/*.mjs',
      'docs/tasks/ai-room-design/**/*.mjs',
      'docs/tasks/live-eval/**/*.mjs',
      'docs/tasks/s45-visual-eval/tools/**/*.{mjs,mts}',
    ],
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
    // A-track catalogue asset tooling (standalone Node scripts run on the asset server, outside the workspaces):
    // Node globals, and the stylistic rules that the one-off scripts do not follow stay off for this folder only.
    files: ['tools/catalog-assets/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        structuredClone: 'readonly',
        AbortSignal: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      'no-empty': 'off',
      'preserve-caught-error': 'off',
    },
  },
  {
    // Reviewed Node runner scripts (CommonJS): Node globals, require() allowed.
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        __dirname: 'readonly',
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        require: 'readonly',
        module: 'writable',
      },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  prettier,
);
