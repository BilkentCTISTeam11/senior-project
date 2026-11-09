import { defineConfig } from 'vitest/config';
// CV2-17: reviewed DB-check, run only against a scratch database keyif_cv216_scratch_<8 hex> (see test/slug-refold.db-check.ts).
export default defineConfig({
  test: {
    include: ['test/slug-refold.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
