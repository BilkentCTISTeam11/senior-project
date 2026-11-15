/**
 * Jest `setupFilesAfterEnv` (package.json "jest"): more time for tests on the shared self-hosted CI runner (load average
 * 30 to 60), where renders and `waitFor` polls that take milliseconds alone run slowly enough to miss the defaults.
 * Locally (no CI, no PERF_BUDGET_SCALE) nothing here changes: Jest keeps its 5 s per-test timeout and RNTL its 1 s `waitFor`.
 */
import type { configure as Configure } from '@testing-library/react-native/pure';
import { cancelTrackedTimers } from '../ui/pendingTimers';
import { PERF_BUDGET_SCALE } from './perfBudget';

const inCi = !!process.env.CI && process.env.CI !== 'false';

if (inCi || PERF_BUDGET_SCALE > 1) jest.setTimeout(Math.max(30_000, 5_000 * PERF_BUDGET_SCALE));

if (PERF_BUDGET_SCALE > 1) {
  // Required lazily, and from `pure` (the package root registers RNTL's auto-cleanup): suites run locally load nothing extra.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { configure } = require('@testing-library/react-native/pure') as { configure: typeof Configure };
  configure({ asyncUtilTimeout: 1_000 * PERF_BUDGET_SCALE });
}

// Timers that outlive a component by design (spoken confirmations) must never outlive the test that started them.
afterEach(() => cancelTrackedTimers());
