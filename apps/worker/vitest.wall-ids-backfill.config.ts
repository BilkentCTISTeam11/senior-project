import { defineConfig } from 'vitest/config';

// Explicitly reviewed DB check (CV3-01a-1); *.db-check.ts is outside default unit-test discovery.
export default defineConfig({
  test: {
    include: ['test/wall-ids-backfill.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
