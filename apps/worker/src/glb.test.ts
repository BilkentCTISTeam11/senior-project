import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { buildParametricBox, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb';

describe('glb pipeline', () => {
  it('builds a parametric box at the declared size within 1 cm (FR-AST-03)', async () => {
    const glb = await buildParametricBox({ width: 1.6, depth: 0.9, height: 0.85 });
    const doc = await readGlb(glb);
    const report = await inspectGlb(doc);
    expect(report.triangleCount).toBe(12);
    expect(Math.abs(report.size.width - 1.6)).toBeLessThan(0.01);
    expect(Math.abs(report.size.depth - 0.9)).toBeLessThan(0.01);
    expect(Math.abs(report.size.height - 0.85)).toBeLessThan(0.01);
    expect(report.bounds.min[1]).toBeCloseTo(0, 6);
    expect(validateGlb(report, glb.length, DEFAULT_ASSET_BUDGET, { width: 1.6, depth: 0.9, height: 0.85 })).toEqual([]);
  });

  it('normalises an off-centre model onto the floor and centre', async () => {
    const glb = await buildParametricBox({ width: 1, depth: 1, height: 1 });
    const doc = await readGlb(glb);
    const node = doc.getRoot().listNodes()[0]!;
    node.setTranslation([3, 2, -4]);
    const shifted = await readGlb(await writeGlb(doc));
    const before = await inspectGlb(shifted);
    expect(before.bounds.min[1]).toBeCloseTo(2, 5);
    const normalised = await normalizeGlb(shifted);
    const after = await inspectGlb(normalised);
    expect(after.bounds.min[1]).toBeCloseTo(0, 5);
    expect((after.bounds.min[0] + after.bounds.max[0]) / 2).toBeCloseTo(0, 5);
    expect((after.bounds.min[2] + after.bounds.max[2]) / 2).toBeCloseTo(0, 5);
  });

  it('flags budget violations and unit errors with human-readable reasons (CON-06, FR-AST-02)', async () => {
    const glb = await buildParametricBox({ width: 160, depth: 90, height: 85 }); // exported in centimetres
    const report = await inspectGlb(await readGlb(glb));
    const issues = validateGlb(report, glb.length, { ...DEFAULT_ASSET_BUDGET, maxTriangles: 10 }, { width: 1.6, depth: 0.9, height: 0.85 });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('TRIANGLES_OVER_BUDGET');
    expect(codes).toContain('SCALE_MISMATCH');
    expect(issues.find((i) => i.code === 'SCALE_MISMATCH')!.message).toMatch(/centimetres/);
  });

  it('accepts a model rotated 90° relative to the declared width/depth', async () => {
    const glb = await buildParametricBox({ width: 0.9, depth: 1.6, height: 0.85 });
    const report = await inspectGlb(await readGlb(glb));
    expect(validateGlb(report, glb.length, DEFAULT_ASSET_BUDGET, { width: 1.6, depth: 0.9, height: 0.85 })).toEqual([]);
  });

  it('textures the front face of a placeholder from a photo', async () => {
    const sharp = (await import('sharp')).default;
    const photo = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#c9643a' } }).jpeg().toBuffer();
    const glb = await buildParametricBox({ width: 1, depth: 0.5, height: 0.5 }, photo);
    const report = await inspectGlb(await readGlb(glb));
    expect(report.textureCount).toBe(1);
    expect(report.maxTextureSize).toBeLessThanOrEqual(1024);
  });
});
