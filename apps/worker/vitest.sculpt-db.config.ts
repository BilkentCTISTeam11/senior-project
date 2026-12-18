import { defineConfig } from 'vitest/config';

// OC-17 part B1: the sculpt job's four statements against a real PostgreSQL; *.db-check.ts is outside default unit-test
// discovery. It creates one TEMPORARY table in its own session and nothing else (see the header of the test file).
export default defineConfig({
  test: { include: ['test/photo-model-sculpt.db-check.ts'], environment: 'node', fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 },
});
