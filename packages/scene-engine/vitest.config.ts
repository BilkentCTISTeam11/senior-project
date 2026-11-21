import { defineConfig } from 'vitest/config';

// CI sets PERF_BUDGET_SCALE (e.g. 5) because the self-hosted runner is shared and slow; unset it is 1 and nothing changes.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

// The layout solver tests (no-loss retries, use zones) take 1.5 to 5.5 s on a laptop and 2 to 3 times that on a shared CI runner,
// so the 5 s default timed them out there. Tests that set their own timeout keep it.
export default defineConfig({ test: { testTimeout: 30_000 * PERF_BUDGET_SCALE } });
