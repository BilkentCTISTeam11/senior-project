import { defineConfig } from 'vitest/config';
// CV2-16b1b: reviewed DB-check, run only by test/run-catalog-surface.cjs (after the W1a check) against its own scratch database.
export default defineConfig({
  test: {
    include: ['test/catalog-surface-w1b.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 240_000,
    hookTimeout: 120_000,
  },
});
