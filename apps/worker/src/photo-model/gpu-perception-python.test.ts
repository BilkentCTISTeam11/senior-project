/**
 * OC-30 step 6: runs the unit tests of the product-mask service (apps/gpu-perception, Python `unittest`, standard library only: no torch,
 * no model, no network beyond 127.0.0.1) as part of `pnpm --filter @keyif/worker test`, like runner-python.test.ts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;
const testFile = fileURLToPath(new URL('../../../gpu-perception/tests/test_service.py', import.meta.url));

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

const python = process.platform === 'win32' ? undefined : findPython();
if (!python) console.warn('SKIPPED: product-mask service unit tests (apps/gpu-perception/tests/test_service.py) need Python 3.9 or later on PATH (or KEYIF_PYTHON).');

it.skipIf(!python)(`product-mask service unit tests pass (${python ?? 'no Python 3.9+'})`, () => {
  const run = spawnSync(python!, ['-I', '-B', testFile], { encoding: 'utf8', timeout: 120_000 * PERF_BUDGET_SCALE });
  if (run.status !== 0) console.error(run.stderr.slice(-8000));
  expect(run.stderr).toMatch(/\nOK/);
  expect(run.status).toBe(0);
}, 150_000 * PERF_BUDGET_SCALE);
