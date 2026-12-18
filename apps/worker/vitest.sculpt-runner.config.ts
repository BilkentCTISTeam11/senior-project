import { defineConfig } from 'vitest/config';

// OC-17 part B2: the sculpt sidecar against a real container (infra/docker/sculpt-it.sh starts it and sets the variables);
// *.docker-check.ts is outside default unit-test discovery. No network, no storage, no database.
export default defineConfig({
  test: {
    include: ['test/sculpt-runner.docker-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 90_000,
  },
});
