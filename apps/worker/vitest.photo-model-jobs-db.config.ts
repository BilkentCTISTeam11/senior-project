import { defineConfig } from 'vitest/config';

// OC-10a part 3c real-database check of the worker's photo-model statements; *.db-check.ts is outside default unit-test
// discovery. See the header of the test file for how to run it (a disposable local database only).
export default defineConfig({
  test: {
    include: ['test/photo-model-jobs.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
