import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeGlb, readGlb, writeGlb } from '../glb.js';

/**
 * OC-27 step 0.3, the worker half: the render job's read → normalise → write (`photo-model-jobs.ts`) turns a stored run's
 * `final/build.glb` into the version's GLB byte for byte (`validation.sha256`). The pack holds the vendor's photos, so it is
 * never in git: set OC27_REFINISH_PACK to an extracted evidence pack (run 4a58fb15: `4863b907…`); without it this is skipped.
 */
const pack = process.env.OC27_REFINISH_PACK;
const runDirOf = (dir: string): string => {
  if (existsSync(join(dir, 'summary.json'))) return dir;
  const runs = readdirSync(join(dir, 'runs')).filter((name) => statSync(join(dir, 'runs', name)).isDirectory());
  return join(dir, 'runs', runs[0]!);
};

describe.skipIf(!pack || !existsSync(pack))('OC-27 0.3: the version GLB of a stored run (OC27_REFINISH_PACK)', () => {
  it('read, normalise and write of final/build.glb give validation.sha256', async () => {
    const dir = runDirOf(pack!);
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as { versions: { n: number; validation: { sha256: string } }[] };
    const expected = [...summary.versions].sort((a, b) => a.n - b.n)[0]!.validation.sha256;
    const glb = await writeGlb(await normalizeGlb(await readGlb(readFileSync(join(dir, 'final', 'build.glb')))));
    expect(createHash('sha256').update(glb).digest('hex')).toBe(expected);
  });
});
