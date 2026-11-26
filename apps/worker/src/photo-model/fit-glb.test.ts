/** OC-12 S3: a fitted template's GLB passes the worker's own reading, normalising and validation (no Blender, no storage). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { fit, fitToGlb, type FitTemplateId } from '@keyif/photo-model';
import sharp from 'sharp';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { renderPhotoModelViews } from '../photo-model-render.js';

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

/** Opt-in (real Blender): RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker exec vitest run src/photo-model/fit-glb.test.ts */
describe.skipIf(process.env.RUN_BLENDER_REPAIR_INTEGRATION !== '1')('OC-12 S3: the six review renders of a fitted model (Blender)', () => {
  for (const id of ['cantilever_chair', 'box_cabinet'] as FitTemplateId[]) {
    it(`${id}: six 768 x 768 views, none blank`, async () => {
      const report = fit(id, { declared: declared[id], opts: { materialHints: { runner: 'chrome', upright: 'chrome', bend: 'chrome', seat: 'fabric', back: 'fabric' } } });
      const normalised = Buffer.from(await writeGlb(await normalizeGlb(await readGlb(fitToGlb(report).glb))));
      const views = await renderPhotoModelViews(normalised, declared[id]);
      expect(Object.keys(views)).toHaveLength(6);
      for (const [view, png] of Object.entries(views)) {
        const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
        expect([info.width, info.height], view).toEqual([768, 768]);
        let min = 255, max = 0;
        for (const value of data) { if (value < min) min = value; if (value > max) max = value; }
        expect(max - min, `${view} is blank`).toBeGreaterThan(8);
      }
    }, 300_000);
  }
});
