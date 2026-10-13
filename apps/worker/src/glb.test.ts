import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { Document } from '@gltf-transform/core';
import { buildMobileDerivative, buildParametricBox, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb';
import { issueReason } from './reason';

describe('glb pipeline', () => {
  it('rasterizes a low box and a taller block on its back edge', async () => {
    const doc = await readGlb(await buildParametricBox({ width: 1, depth: 2, height: 0.55 }));
    const buffer = doc.getRoot().listBuffers()[0]!;
    const positions = doc.createAccessor().setType('VEC3').setArray(new Float32Array([
      -0.5, 1.05, -1, 0.5, 1.05, -1, 0.5, 1.05, -0.9,
      -0.5, 1.05, -1, 0.5, 1.05, -0.9, -0.5, 1.05, -0.9,
    ])).setBuffer(buffer);
    const primitive = doc.createPrimitive().setAttribute('POSITION', positions);
    const mesh = doc.createMesh().addPrimitive(primitive);
    const node = doc.createNode().setMesh(mesh);
    doc.getRoot().listScenes()[0]!.addChild(node);
    const map = computeHeightMap(await readGlb(await writeGlb(doc)), 16);
    expect(map.max[0]).toBe(1.05);
    expect(map.max[15 * 16 + 8]).toBeGreaterThanOrEqual(0.55);
    expect(map.max[15 * 16 + 8]).toBeLessThanOrEqual(0.551);
    expect(map.min[0]).toBe(0);
  });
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
    // The screens translate these: every issue carries its numbers.
    expect(issues.find((i) => i.code === 'TRIANGLES_OVER_BUDGET')!.params).toMatchObject({ limit: 10 });
    expect(issues.find((i) => i.code === 'SCALE_MISMATCH')!.params).toMatchObject({ units: 1 });
    const saved = JSON.parse(issueReason(issues)) as { issues: { code: string }[]; text: string };
    expect(saved.issues.map((i) => i.code)).toEqual(issues.map((i) => i.code));
    expect(saved.text).toMatch(/centimetres/);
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

  it('reduces a textured mesh for touch while keeping UVs and leaving its source untouched', async () => {
    const sharp = (await import('sharp')).default;
    const doc = new Document();
    const buffer = doc.createBuffer();
    const side = 48;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let y = 0; y <= side; y++) for (let x = 0; x <= side; x++) {
      positions.push(x / side, Math.sin(x / 4) * Math.cos(y / 4) * 0.02, y / side);
      uvs.push(x / side, y / side);
    }
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const a = y * (side + 1) + x;
      indices.push(a, a + 1, a + side + 1, a + 1, a + side + 2, a + side + 1);
    }
    const image = await sharp({ create: { width: 2048, height: 2048, channels: 3, background: '#9b7661' } }).png().toBuffer();
    const texture = doc.createTexture().setImage(new Uint8Array(image)).setMimeType('image/png');
    const material = doc.createMaterial().setBaseColorTexture(texture);
    const primitive = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer))
      .setMaterial(material);
    doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)));

    const original = await writeGlb(doc);
    const { buffer: mobile, report } = await buildMobileDerivative(doc, { maxTriangles: 2000, maxTexturePx: 1024 }, original.length);
    const mobileDoc = await readGlb(mobile);
    expect(report.trianglesBefore).toBeGreaterThan(2000);
    expect(report.trianglesAfter).toBeLessThanOrEqual(2000);
    expect(report.maxTexturePxBefore).toBe(2048);
    expect(report.maxTexturePxAfter).toBeLessThanOrEqual(1024);
    expect(mobileDoc.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('TEXCOORD_0')).toBeTruthy();
    expect(mobileDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('EXT_meshopt_compression');
    expect(mobileDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('EXT_texture_webp');
    expect(mobileDoc.getRoot().listTextures()[0]!.getMimeType()).toBe('image/webp');
    expect((await inspectGlb(doc)).maxTextureSize).toBe(2048);
    expect((await inspectGlb(doc)).triangleCount).toBe(report.trianglesBefore);
  });
});
