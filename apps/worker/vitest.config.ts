import { defineConfig } from 'vitest/config';

// CI sets PERF_BUDGET_SCALE (e.g. 5): the self-hosted runner is shared and slow. Unset (or below 1) nothing changes: vitest keeps its
// 5 s test and 10 s hook defaults. Config files that name their own suites (vitest.catalog-*.config.ts) are not affected.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

export default defineConfig({
  test: PERF_BUDGET_SCALE > 1 ? { testTimeout: 5_000 * PERF_BUDGET_SCALE, hookTimeout: 10_000 * PERF_BUDGET_SCALE } : {},
});
