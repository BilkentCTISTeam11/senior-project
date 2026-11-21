/** P3 merge readiness (E): the Python release guards over the native sources run with `pnpm test` (python3 -B, no bytecode). */
import { spawnSync } from 'child_process';
import path from 'path';
import { perfBudget } from '../test-utils/perfBudget';

const TESTS_DIR = path.resolve(__dirname, '../../modules/capabilities/tests');
const GUARDS = ['MultiRoomProbeReleaseGuardTests.py', 'RoomProbeReleaseGuardTests.py', 'HomeCaptureReleaseGuardTests.py', 'DetectorReleaseGuardTests.py'];
const PYTHON_MISSING = 'python3 was not found on PATH: the native release guards (CON-12, DEBUG-only probes) cannot run. Install python3.';

const probe = spawnSync('python3', ['-B', '-c', 'pass'], { encoding: 'utf8' });
const hasPython = !probe.error && probe.status === 0;
const skipWithoutPython = !hasPython && !process.env.CI;

describe('native release guards', () => {
  if (!hasPython && process.env.CI) {
    it('python3 is available in CI', () => { throw new Error(PYTHON_MISSING); });
    return;
  }
  if (skipWithoutPython) console.warn(`[releaseGuards] skipped: ${PYTHON_MISSING}`);
  const guard = skipWithoutPython ? it.skip : it;
  for (const file of GUARDS) {
    guard(`${file} passes`, () => {
      const result = spawnSync('python3', ['-B', path.join(TESTS_DIR, file)], {
        cwd: TESTS_DIR, encoding: 'utf8', timeout: perfBudget(120_000), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      if (result.error || result.status !== 0) {
        throw new Error(`${file} failed (exit ${String(result.status)}${result.error ? `, ${result.error.message}` : ''})\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`);
      }
      expect(result.status).toBe(0);
    }, perfBudget(150_000));
  }
});
