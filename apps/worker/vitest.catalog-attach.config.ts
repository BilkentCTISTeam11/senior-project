import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/catalog-attach.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
