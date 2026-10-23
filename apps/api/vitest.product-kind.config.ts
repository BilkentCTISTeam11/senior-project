import { defineConfig } from 'vitest/config';

// Explicit, reviewed migration verification only. No ordinary API e2e global setup/admin writes.
export default defineConfig({
  test: {
    include: ['test/product-kind.migration-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
