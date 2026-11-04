import { defineConfig } from 'vitest/config';
// CV2-16c1: reviewed DB-check, run only by test/run-catalog-object.cjs against its own scratch database.
export default defineConfig({
  test: {
    include: ['test/catalog-object.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
