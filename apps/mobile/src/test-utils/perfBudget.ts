/**
 * Test-only. Wall-clock budgets in tests are tuned on a developer laptop; the self-hosted CI runner is shared and several
 * times slower, so CI sets `PERF_BUDGET_SCALE` (e.g. 5) and every budget is multiplied by it. Unset (or below 1) the scale is 1.
 * Same helper as in the other packages (no shared test-utils package exists): keep the copies identical.
 */
const parsed = Number(process.env.PERF_BUDGET_SCALE);

export const PERF_BUDGET_SCALE: number = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;

/** A time budget in milliseconds, scaled for a loaded CI runner. */
export const perfBudget = (ms: number): number => ms * PERF_BUDGET_SCALE;
