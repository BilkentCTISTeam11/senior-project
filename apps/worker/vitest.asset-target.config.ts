import { defineConfig } from 'vitest/config';

// Explicitly reviewed DB probe; *.db-check.ts is outside default unit-test discovery.
export default defineConfig({
  test: {
    include: ['test/asset-target.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
