import { defineConfig } from 'vitest/config';
// CV2-04g S3: reviewed DB-check of the recessed wave, run only by test/run-catalog-object-rec.cjs against its own scratch database.
export default defineConfig({
  test: {
    include: ['test/catalog-object-rec.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
