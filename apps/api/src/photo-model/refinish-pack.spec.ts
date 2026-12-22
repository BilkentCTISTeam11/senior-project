import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseColourRegionArg, readRefinishPack, refinishPack, REFINISH_PACK_ENV } from '../../scripts/lib/refinish-pack';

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

describe('OC-27 §4.2a: the harness\'s --colour-region', () => {
  it('reads <material>=<photo>:<x0>,<y0>,<x1>,<y1> into the agent\'s colour region; anything else is refused', () => {
    expect(parseColourRegionArg('fabric=0:520,920,1040,1160')).toEqual({ material: 'fabric', photo: 0, x0: 520, y0: 920, x1: 1040, y1: 1160 });
    expect(parseColourRegionArg('seat fabric=12:1,2,3,4')).toEqual({ material: 'seat fabric', photo: 12, x0: 1, y0: 2, x1: 3, y1: 4 });
    for (const bad of ['fabric:0:1,2,3,4', 'fabric=0:1,2,3', 'fabric=0:1.5,2,3,4', '=0:1,2,3,4', 'fabric=0:5,2,3,4', 'fabric=0:1,4,3,4', 'fabric=-1:1,2,3,4', ' fabric=0:1,2,3,4']) {
      expect(parseColourRegionArg(bad)).toBeNull();
    }
  });
});

describe.skipIf(!pack || !existsSync(pack))('OC-27 §4.2a: f1 ignores colour regions (OC27_REFINISH_PACK)', () => {
  it('an f1 re-finish with colour regions is still the stored build.glb', async () => {
    const read = readRefinishPack(pack!);
    const result = await refinishPack(read, 'f1', { colourRegions: [{ material: read.swatches[0]!.material, photo: 0, x0: 520, y0: 920, x1: 1040, y1: 1160 }], closeUps: [9] });
    expect(result.input).not.toHaveProperty('colourRegions');
    expect(result.sha256).toBe(read.expectedBuildSha);
  });
});
