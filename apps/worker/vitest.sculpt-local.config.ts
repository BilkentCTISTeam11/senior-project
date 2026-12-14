import { defineConfig } from 'vitest/config';

// OC-17 part B1: the local sculpt sandbox against a real docker daemon; *.docker-check.ts is outside default unit-test
// discovery. See the header of the test file for how to run it (needs docker and the two pinned images, no network).
export default defineConfig({
  test: {
    include: ['test/sculpt-local.docker-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
