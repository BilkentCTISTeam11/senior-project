/**
 * Test-only. Wall-clock budgets in tests (benchmarks, "< N ms" assertions, solver timeouts) are tuned on a developer laptop.
 * The self-hosted CI runner shares one machine with many other jobs and runs several times slower, so CI sets
 * `PERF_BUDGET_SCALE` (e.g. 5) and every budget is multiplied by it. Unset (or below 1) the scale is 1: local runs keep the
 * exact budgets. Copied per package on purpose (no shared test-utils package exists): keep the copies identical.
 */
// This app's tsconfig has no Node types, so `process` is reached through globalThis.
const parsed = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PERF_BUDGET_SCALE);

export const PERF_BUDGET_SCALE: number = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;

/** A time budget in milliseconds, scaled for a loaded CI runner. */
export const perfBudget = (ms: number): number => ms * PERF_BUDGET_SCALE;
