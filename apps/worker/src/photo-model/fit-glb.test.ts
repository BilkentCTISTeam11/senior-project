/** OC-12 S3: a fitted template's GLB passes the worker's own reading, normalising and validation (no Blender, no storage). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { fit, fitToGlb, type FitTemplateId } from '@keyif/photo-model';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';

const declared: Record<FitTemplateId, { width: number; depth: number; height: number }> = {
  cantilever_chair: { width: 0.48, depth: 0.56, height: 0.82 },
  four_leg_chair: { width: 0.44, depth: 0.5, height: 0.86 },
  box_cabinet: { width: 0.8, depth: 0.4, height: 0.9 },
};

describe('OC-12 S3: the fitted model through the worker pipeline', () => {
  for (const id of Object.keys(declared) as FitTemplateId[]) {
    it(`${id}: read, normalised and validated against its declared size with no issue`, async () => {
      const report = fit(id, { declared: declared[id], opts: { materialHints: { runner: 'chrome', upright: 'chrome', bend: 'chrome', leg: 'wood', seat: 'fabric', back: 'fabric' } } });
      const { glb } = fitToGlb(report);
      const normalised = Buffer.from(await writeGlb(await normalizeGlb(await readGlb(glb))));
      const inspected = await inspectGlb(await readGlb(normalised));
      const issues = validateGlb(inspected, normalised.length, DEFAULT_ASSET_BUDGET, declared[id]);
      expect(issues).toEqual([]);
      expect(inspected.triangleCount).toBeGreaterThan(0);
    });
  }
});
