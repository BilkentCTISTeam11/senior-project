import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Opt-in, paid, never in CI: the only config that matches `test/live/**`. Run with
 * `RUN_AI_LIVE=1 pnpm --filter @keyif/api test:ai-live`. Neither `vitest.config.ts` nor `vitest.e2e.config.ts` can match
 * a path under `test/live/` (asserted by `src/vitest-config.spec.ts`).
 */
export default defineConfig({
  test: {
    root: './',
    include: ['test/live/**/*.live.ts'],
    globalSetup: ['test/live/global-setup.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
