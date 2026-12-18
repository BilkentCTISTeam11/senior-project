import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// P0 merge review B4: the shared budget ledger's Redis store against a real, throwaway Redis (no database, AppModule, storage
// or model call). Skipped unless AI_BUDGET_REDIS_CHECK_URL is set; see the header of the test file for how to run it.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/ai-budget-redis.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
