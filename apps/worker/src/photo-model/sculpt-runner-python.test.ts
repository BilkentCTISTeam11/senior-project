/**
 * OC-17 part B2: runs the unit tests of infra/docker/sculpt-runner.py (Python `unittest`, standard library only) as part of
 * `pnpm --filter @keyif/worker test`. The interpreter is KEYIF_PYTHON, else the first python3 on PATH that is 3.9 or
 * later; without one the test is skipped with a message saying so.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The CI runner is shared and slow: PERF_BUDGET_SCALE (CI sets 5; unset or below 1 means 1) multiplies the time the Python suite may take.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

const testFile = fileURLToPath(new URL('../../../../infra/docker/sculpt-runner_test.py', import.meta.url));

function findPython(): string | undefined {
  const candidates = process.env.KEYIF_PYTHON ? [process.env.KEYIF_PYTHON] : ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3.9', 'python'];
  for (const candidate of candidates) {
    try {
      const out = execFileSync(candidate, ['-I', '-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (out.trim() === 'True') return candidate;
    } catch { /* not on PATH or not runnable */ }
  }
  return undefined;
}

// The runner only ever runs in a Linux container (prctl, RLIMIT_AS, /proc): elsewhere the suite is skipped.
const python = process.platform !== 'linux' ? undefined : findPython();
if (!python) console.warn('SKIPPED: Sculpt runner unit tests (infra/docker/sculpt-runner_test.py) need Linux and Python 3.9 or later on PATH (or KEYIF_PYTHON); not found here.');

it.skipIf(!python)(`Sculpt runner unit tests pass (${python ?? 'no Python 3.9+'})`, () => {
  const run = spawnSync(python!, ['-I', testFile], { encoding: 'utf8', timeout: 180_000 * PERF_BUDGET_SCALE });
  if (run.status !== 0) console.error(run.stderr.slice(-8000));
  expect(run.stderr).toMatch(/\nOK/);
  expect(run.status).toBe(0);
}, 200_000 * PERF_BUDGET_SCALE);
