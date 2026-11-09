import { defineConfig } from 'vitest/config';
// CV2-16b1a: reviewed DB-check, run only by test/run-catalog-surface.cjs against its own scratch database.
export default defineConfig({
  test: {
    include: ['test/catalog-surface.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
