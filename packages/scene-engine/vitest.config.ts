import { configDefaults, defineConfig } from 'vitest/config';

// CI sets PERF_BUDGET_SCALE (e.g. 5) because the self-hosted runner is shared and slow; unset it is 1 and nothing changes.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

// The layout solver tests (no-loss retries, use zones) take 1.5 to 5.5 s on a laptop and 2 to 3 times that on a shared CI runner,
// so the 5 s default timed them out there. Tests that set their own timeout keep it.
//
// Offline evaluation / benchmark suites (S4.3 to S4.5 pool runs, frozen-oracle comparisons, adjudication) take minutes to
// tens of minutes each and are not unit tests: they are excluded from the default run. Opt in with SCENE_ENGINE_EVAL=1,
// e.g. `SCENE_ENGINE_EVAL=1 pnpm exec vitest run src/layout/alternatives/adjudication/adjudication.test.ts`.
const EVAL_SUITES = [
  'src/layout/alternatives/adjudication/adjudication.test.ts',
  'src/layout/visual-composition/evaluation/{assessment-benchmark,matched-ab,offline-pools,performance}.test.ts',
  'src/layout/visual-composition/evaluation-v2/{alternatives-eval,aprime-explore,aprime-freeze,offline-pools,v2-ab,v2-alternatives}.test.ts',
];
const runEval = process.env.SCENE_ENGINE_EVAL === '1';

export default defineConfig({
  test: {
    testTimeout: 30_000 * PERF_BUDGET_SCALE,
    exclude: runEval ? configDefaults.exclude : [...configDefaults.exclude, ...EVAL_SUITES],
  },
});
