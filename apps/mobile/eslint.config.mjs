// @ts-check
import reactHooks from 'eslint-plugin-react-hooks';
import root from '../../eslint.config.mjs';

export default [
  ...root,
  {
    ignores: [
      '.expo/**',
      'ios/**',
      'android/**',
      'expo-env.d.ts',
      'modules/*/ios/**',
      'modules/*/android/**',
      'dist/**',
      'web-build/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs['recommended-latest'].rules },
  },
];
