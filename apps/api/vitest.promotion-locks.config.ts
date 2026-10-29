import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Explicit reviewed runner only: no globalSetup, AppModule, Redis or ordinary e2e bootstrap.
export default defineConfig({
  test: {
    root: './', include: ['test/promotion-locks.db-check.ts'], environment: 'node',
    fileParallelism: false, testTimeout: 15_000, hookTimeout: 30_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
