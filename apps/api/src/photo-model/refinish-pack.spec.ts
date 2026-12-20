import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readRefinishPack, refinishPack, REFINISH_PACK_ENV } from '../../scripts/lib/refinish-pack';

/**
 * OC-27 step 0.3: the offline re-finish reproduces a stored run's `final/build.glb` byte for byte with unchanged code.
 * The pack holds the vendor's photos, so it is never in git: set OC27_REFINISH_PACK to an extracted evidence pack (run
 * 4a58fb15: `31cd83ae…`) to run it; without it the test is skipped.
 */
const pack = process.env[REFINISH_PACK_ENV];
const sorted = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : v));

describe.skipIf(!pack || !existsSync(pack))('OC-27 0.3: re-finish of a stored run (OC27_REFINISH_PACK)', () => {
  it('FINISH on the build\'s out.glb gives the version\'s build.glb and the stored report', async () => {
    const read = readRefinishPack(pack!);
    expect(read.expectedBuildSha).toMatch(/^[0-9a-f]{64}$/);
    const result = await refinishPack(read);
    expect(result.sha256).toBe(read.expectedBuildSha);
    expect(sorted(result.report)).toBe(sorted(read.storedReport));
  });
});
