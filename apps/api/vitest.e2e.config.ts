import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// CI sets PERF_BUDGET_SCALE (e.g. 5) because the self-hosted runner is shared and slow; unset it is 1 and nothing changes.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

// The suites share one database, and some handle whole tables (the job of pending-file-deletions), so the files run one after another.
// VITEST_MAX_WORKERS, which a shell may have set for the unit tests, would beat `fileParallelism: false` below.
delete process.env.VITEST_MAX_WORKERS;

// Integration tests hit a real Postgres (DATABASE_URL) — run `pnpm infra:up` first.
export default defineConfig({
  test: {
    root: './',
    include: ['test/**/*.e2e.ts'],
    globalSetup: ['test/global-setup.ts'],
    environment: 'node',
    testTimeout: 30_000 * PERF_BUDGET_SCALE,
    hookTimeout: 60_000 * PERF_BUDGET_SCALE,
    fileParallelism: false,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
