import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/catalog-bulk.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
