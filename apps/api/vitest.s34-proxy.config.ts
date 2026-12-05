import { defineConfig } from 'vitest/config';

/** Offline only: the S3.4 ledger proxy test (loopback fake upstream, scratch ledger under /tmp). No provider is contacted. Run with `pnpm exec vitest run --config vitest.s34-proxy.config.ts`. */
export default defineConfig({
  test: { root: './', include: ['test/live/s34-ledger-proxy.test.ts'], environment: 'node', fileParallelism: false, testTimeout: 30_000 },
});
