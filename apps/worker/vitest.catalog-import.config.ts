import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/catalog-import.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
