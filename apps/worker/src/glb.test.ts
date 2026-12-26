import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { Document, Primitive } from '@gltf-transform/core';
import { EXTMeshGPUInstancing, KHRMeshPrimitiveRestart, KHRMeshQuantization } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { addMissingSmoothNormals, buildMobileDerivative, buildParametricBox, computeBounds, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb';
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
    const normalPass = vi.fn((simplified: Document) => {
      const triangles = simplified.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives())
        .reduce((sum, prim) => sum + (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION')!.getCount()) / 3, 0);
      expect(triangles).toBeLessThanOrEqual(2000);
      expect(triangles).toBeLessThan(indices.length / 3);
      return addMissingSmoothNormals(simplified);
    });
    const { buffer: mobile, report } = await buildMobileDerivative(doc, { maxTriangles: 2000, maxTexturePx: 1024 }, original.length, normalPass);
    expect(normalPass).toHaveBeenCalledOnce();
    const mobileDoc = await readGlb(mobile);
    expect(report.trianglesBefore).toBeGreaterThan(2000);
    expect(report.trianglesAfter).toBeLessThanOrEqual(2000);
    expect(report.maxTexturePxBefore).toBe(2048);
    expect(report.maxTexturePxAfter).toBeLessThanOrEqual(1024);
    const mobilePrimitive = mobileDoc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(mobilePrimitive.getAttribute('TEXCOORD_0')).toBeTruthy();
    expect(mobilePrimitive.getAttribute('NORMAL')?.getCount()).toBe(mobilePrimitive.getAttribute('POSITION')?.getCount());
    expect(report.addedNormals).toBe(1);
    expect(mobileDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('EXT_meshopt_compression');
    expect(mobileDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('EXT_texture_webp');
    expect(mobileDoc.getRoot().listTextures()[0]!.getMimeType()).toBe('image/webp');
    expect((await inspectGlb(doc)).maxTextureSize).toBe(2048);
    expect((await inspectGlb(doc)).triangleCount).toBe(report.trianglesBefore);
  });
});


function triangleDocument(positions: number[], indices?: number[]) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const prim = doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer));
  if (indices) prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer));
  const node = doc.createNode().setMesh(doc.createMesh().addPrimitive(prim));
  doc.createScene().addChild(node);
  return { doc, buffer, prim, node };
}
const mobileBudget = { maxTriangles: 25_000, maxTexturePx: 1024 };
function glbJson(buffer: Buffer) {
  const length = buffer.readUInt32LE(12);
  return JSON.parse(buffer.subarray(20, 20 + length).toString());
}

describe('Scene Viewer indexed full geometry', () => {
  // Already centred and on the floor: bounds changes here would come from indexing.
  const positions = [-1, 0, -1, 1, 0, -1, 0, 1, 1, -1, 0, -1, 1, 0, -1, 0, 1, 1];

  it('serializes welded indices without changing triangles or bounds, or generating full-GLB normals', async () => {
    const { doc, prim } = triangleDocument(positions);
    const before = await inspectGlb(doc);
    expect(prim.getIndices()).toBeNull();
    const bytes = await writeGlb(await normalizeGlb(doc));
    const out = await readGlb(bytes);
    const after = await inspectGlb(out);
    const primitive = out.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(glbJson(bytes).meshes[0].primitives[0].indices).toEqual(expect.any(Number));
    expect(Array.from(primitive.getIndices()!.getArray()!)).toEqual([0, 1, 2, 0, 1, 2]);
    expect(primitive.getAttribute('POSITION')!.getCount()).toBe(3);
    expect(primitive.getAttribute('NORMAL')).toBeNull();
    expect(after.triangleCount).toBe(before.triangleCount);
    expect(after.bounds).toEqual(before.bounds);
    expect(after.hasDefaultScene).toBe(true);
  });

  it('preserves morph target vertex correspondence with sequential indices', async () => {
    const { doc, prim, buffer } = triangleDocument(positions);
    const deltas = positions.map((_, i) => i / 8);
    prim.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(deltas)).setBuffer(buffer)));
    const before = await inspectGlb(doc);
    const out = await readGlb(await writeGlb(await normalizeGlb(doc)));
    const primitive = out.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(Array.from(primitive.getIndices()!.getArray()!)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from(primitive.getAttribute('POSITION')!.getArray()!)).toEqual(positions);
    expect(Array.from(primitive.listTargets()[0]!.getAttribute('POSITION')!.getArray()!)).toEqual(deltas);
    const after = await inspectGlb(out);
    expect(after.triangleCount).toBe(before.triangleCount);
    expect(after.bounds).toEqual(before.bounds);
  });

  it.each([Primitive.Mode.LINES, Primitive.Mode.TRIANGLE_STRIP, Primitive.Mode.TRIANGLE_FAN])('preserves non-TRIANGLES mode %s without indexing', async (mode) => {
    const { doc, prim } = triangleDocument(positions);
    prim.setMode(mode);
    const before = await inspectGlb(doc);
    const out = await readGlb(await writeGlb(await normalizeGlb(doc)));
    const primitive = out.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(primitive.getMode()).toBe(mode);
    expect(primitive.getIndices()).toBeNull();
    expect(Array.from(primitive.getAttribute('POSITION')!.getArray()!)).toEqual(positions);
    const after = await inspectGlb(out);
    expect(after.triangleCount).toBe(before.triangleCount);
    expect(after.bounds).toEqual(before.bounds);
  });

  it('logs and skips welding above 500k vertices while retaining indexed topology', async () => {
    const { doc, prim } = triangleDocument([]);
    const vertexCount = 500_001;
    const values = new Float32Array(vertexCount * 3);
    prim.getAttribute('POSITION')!.setArray(values);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    doc.setLogger(logger);
    const before = await inspectGlb(doc);
    await normalizeGlb(doc);
    expect(prim.getAttribute('POSITION')!.getArray()).toBe(values);
    expect(prim.getAttribute('POSITION')!.getCount()).toBe(vertexCount);
    expect(prim.getIndices()!.getArray()).toBeInstanceOf(Uint32Array);
    expect(prim.getIndices()!.getCount()).toBe(vertexCount);
    expect(prim.getIndices()!.getScalar(vertexCount - 1)).toBe(vertexCount - 1);
    expect(logger.warn).toHaveBeenCalledWith('Skipping triangle welding: 500001 vertices exceeds the 500000 vertex limit; using sequential indices.');
    const after = await inspectGlb(doc);
    expect(after.triangleCount).toBe(before.triangleCount);
    expect(after.bounds).toEqual(before.bounds);
  });
});

describe('Scene Viewer indexed mobile geometry', () => {
  it('welds unindexed triangles before generating normals, retaining triangles and meshopt without changing the source', async () => {
    const { doc, prim } = triangleDocument([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      1, 0, 0, 1, 1, 0, 0, 1, 0,
    ]);
    const original = await writeGlb(doc);
    const normalPass = vi.fn((indexed: Document) => {
      const out = indexed.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
      expect(Array.from(out.getIndices()!.getArray()!)).toEqual([0, 1, 2, 1, 3, 2]);
      expect(out.getAttribute('POSITION')!.getCount()).toBe(4);
      return addMissingSmoothNormals(indexed);
    });
    const result = await buildMobileDerivative(doc, mobileBudget, original.length, normalPass);
    expect(normalPass).toHaveBeenCalledOnce();
    expect(result.report).toMatchObject({ indexedPrimitives: 1, trianglesBefore: 2, trianglesAfter: 2, addedNormals: 1 });
    const out = (await readGlb(result.buffer)).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(out.getIndices()!.getCount()).toBe(6);
    expect(out.getAttribute('POSITION')!.getCount()).toBe(4);
    expect(out.getAttribute('NORMAL')!.getCount()).toBe(4);
    expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
    expect(prim.getIndices()).toBeNull();
    expect(prim.getAttribute('NORMAL')).toBeNull();
    expect(await writeGlb(doc)).toEqual(original);
  });

  it('merges identical vertices while retaining different per-face normals at a shared hard edge', async () => {
    const { doc, prim, buffer } = triangleDocument([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0, 0, 0, 0, 0, 1, 1, 0, 0,
    ]);
    const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0];
    prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer));
    const original = await writeGlb(doc);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length, (indexed) => {
      const out = indexed.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
      expect(Array.from(out.getIndices()!.getArray()!)).toEqual([0, 1, 2, 0, 1, 2, 3, 4, 5]);
      expect(Array.from(out.getAttribute('NORMAL')!.getArray()!)).toEqual([...normals.slice(0, 9), ...normals.slice(18)]);
      return addMissingSmoothNormals(indexed);
    });
    expect(result.report).toMatchObject({ indexedPrimitives: 1, addedNormals: 0, trianglesBefore: 3, trianglesAfter: 3 });
    const out = (await readGlb(result.buffer)).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(out.getAttribute('POSITION')!.getCount()).toBe(6);
    // Meshopt may reorder vertices/faces; each decoded face must retain its authored normal.
    const faceNormals: string[] = [];
    for (let i = 0; i < out.getIndices()!.getCount(); i += 3) {
      const corners: string[] = [];
      for (let j = 0; j < 3; j++) {
        const normal: number[] = [];
        out.getAttribute('NORMAL')!.getElement(out.getIndices()!.getScalar(i + j), normal);
        corners.push(normal.join(','));
      }
      expect(new Set(corners).size).toBe(1);
      faceNormals.push(corners[0]!);
    }
    expect(faceNormals.sort()).toEqual(['0,0,1', '0,0,1', '0,1,0']);
    expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
    expect(await writeGlb(doc)).toEqual(original);
  });

  it('leaves already-indexed geometry unchanged by the indexing pass', async () => {
    // Identical vertices are deliberately separate in the authored index stream.
    const { doc } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0], [3, 1, 2, 0, 1, 2]);
    const original = await writeGlb(doc);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length, (indexed) => {
      const out = indexed.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
      expect(Array.from(out.getIndices()!.getArray()!)).toEqual([3, 1, 2, 0, 1, 2]);
      expect(out.getAttribute('POSITION')!.getCount()).toBe(4);
      return addMissingSmoothNormals(indexed);
    });
    expect(result.report).toMatchObject({ indexedPrimitives: 0, trianglesBefore: 2, trianglesAfter: 2 });
    expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
    expect(await writeGlb(doc)).toEqual(original);
  });

  it('uses sequential indices for morph targets without compacting their vertex correspondence', async () => {
    const { doc, prim, buffer } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const deltas = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1];
    prim.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(deltas)).setBuffer(buffer)));
    const original = await writeGlb(doc);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length, (indexed) => {
      const out = indexed.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
      expect(Array.from(out.getIndices()!.getArray()!)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(out.getAttribute('POSITION')!.getCount()).toBe(6);
      expect(Array.from(out.listTargets()[0]!.getAttribute('POSITION')!.getArray()!)).toEqual(deltas);
      return addMissingSmoothNormals(indexed);
    });
    expect(result.report).toMatchObject({ indexedPrimitives: 1, trianglesBefore: 2, trianglesAfter: 2 });
    const out = (await readGlb(result.buffer)).getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(out.getIndices()!.getCount()).toBe(6);
    expect(out.listTargets()[0]!.getAttribute('POSITION')!.getCount()).toBe(6);
    expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
    expect(await writeGlb(doc)).toEqual(original);
  });
});

describe('Scene Viewer scene and normals repairs', () => {
  it('reports gaps without rejecting a full asset, then fixes only the clone', async () => {
    const { doc } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    const original = await writeGlb(doc);
    const before = await inspectGlb(doc);
    expect(before).toMatchObject({ hasDefaultScene: false, primitivesWithoutNormals: 1 });
    expect(validateGlb(before, original.length, DEFAULT_ASSET_BUDGET)).toEqual([]);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length);
    expect(glbJson(result.buffer).scene).toBe(0);
    expect(result.report).toMatchObject({ addedDefaultScene: true, addedNormals: 1 });
    const mobile = await readGlb(result.buffer);
    const prim = mobile.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(prim.getAttribute('NORMAL')).toBeTruthy();
    expect(prim.getIndices()?.getCount()).toBe(3);
    expect(prim.getAttribute('POSITION')?.getCount()).toBe(3);
    expect(mobile.getRoot().listExtensionsUsed().map((extension) => extension.extensionName)).toContain('EXT_meshopt_compression');
    expect(await inspectGlb(mobile)).toMatchObject({ hasDefaultScene: true, primitivesWithoutNormals: 0 });
    expect(await writeGlb(doc)).toEqual(original);
  });
  it('creates a default scene from root nodes, keeping children under their parents', async () => {
    const { doc, node } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    doc.getRoot().listScenes()[0]!.dispose();
    const parent = doc.createNode('parent').addChild(node);
    const other = doc.createNode('other').setMesh(node.getMesh());
    const result = await buildMobileDerivative(doc, mobileBudget);
    const json = glbJson(result.buffer);
    expect(json.scene).toBe(0);
    const names = json.scenes[0].nodes.map((i: number) => json.nodes[i].name).sort();
    expect(names).toEqual(['other', 'parent']);
    expect(node.getParentNode()).toBe(parent);
    expect(doc.getRoot().getDefaultScene()).toBeNull();
    expect(doc.getRoot().listScenes()).toHaveLength(0);
    expect(other.getParentNode()).toBeNull();
  });
  it('keeps an existing nonzero default scene and authored normals untouched by the new pass', async () => {
    const { doc, buffer, prim } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    const normals = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0.25, 0.5, 0.75, 0.25, 0.5, 0.75, 0.25, 0.5, 0.75])).setBuffer(buffer);
    prim.setAttribute('NORMAL', normals);
    const scene = doc.createScene('default').addChild(doc.createNode().setMesh(doc.getRoot().listMeshes()[0]!));
    doc.getRoot().setDefaultScene(scene);
    const bytes = Buffer.from(normals.getArray()!.buffer.slice(0));
    expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 0, skippedNormalPrimitives: 0 });
    expect(prim.getAttribute('NORMAL')).toBe(normals);
    expect(Buffer.from(normals.getArray()!.buffer)).toEqual(bytes);
    const original = await writeGlb(doc);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length);
    expect(result.report).toMatchObject({ addedDefaultScene: false, addedNormals: 0 });
    expect(glbJson(result.buffer).scene).toBe(1);
    expect(Buffer.from(normals.getArray()!.buffer)).toEqual(bytes);
    expect(await writeGlb(doc)).toEqual(original);
  });
  it('accumulates area-weighted smooth normals over shared indices without changing vertex or index data', () => {
    // Shared vertex 0 has contributions +Z with area 1 and +Y with area 3.
    const { doc, prim } = triangleDocument([0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 3], [0, 1, 2, 0, 3, 1]);
    const indices = prim.getIndices()!;
    const positions = prim.getAttribute('POSITION')!;
    const bytes = Buffer.from(indices.getArray()!.buffer.slice(0));
    expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 1, skippedNormalPrimitives: 0 });
    const normal: number[] = [];
    prim.getAttribute('NORMAL')!.getElement(0, normal);
    expect(normal[0]).toBeCloseTo(0);
    expect(normal[1]).toBeCloseTo(3 / Math.sqrt(10));
    expect(normal[2]).toBeCloseTo(1 / Math.sqrt(10));
    expect(prim.getIndices()).toBe(indices);
    expect(Buffer.from(indices.getArray()!.buffer)).toEqual(bytes);
    expect(prim.getAttribute('POSITION')).toBe(positions);
    expect(positions.getCount()).toBe(4);
    expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 0, skippedNormalPrimitives: 0 });
  });
  it('handles unindexed triangles and degenerate vertices with finite unit normals', () => {
    const { doc, prim } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 1, skippedNormalPrimitives: 0 });
    expect(prim.getIndices()).toBeNull();
    const values = prim.getAttribute('NORMAL')!.getArray();
    expect(Array.from(values!)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  });
  it.each([Primitive.Mode.TRIANGLE_STRIP, Primitive.Mode.TRIANGLE_FAN])('does not rewrite unsupported draw mode %s', (mode) => {
    const { doc, prim } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], [0, 1, 2, 3]);
    prim.setMode(mode);
    const indices = prim.getIndices();
    expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 0, skippedNormalPrimitives: 0 });
    expect(prim.getMode()).toBe(mode);
    expect(prim.getIndices()).toBe(indices);
    expect(prim.getAttribute('NORMAL')).toBeNull();
  });
  it('keeps indexed vertex counts and compressed bytes within 1.3x of a representative normal-less source', async () => {
    const positions: number[] = [], indices: number[] = [];
    const side = 32;
    for (let z = 0; z <= side; z++) for (let x = 0; x <= side; x++) positions.push(x / side, Math.sin(x / 4) * Math.cos(z / 4) * 0.02, z / side);
    for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
      const a = z * (side + 1) + x;
      indices.push(a, a + side + 1, a + 1, a + 1, a + side + 1, a + side + 2);
    }
    const { doc, prim } = triangleDocument(positions, indices);
    const original = await writeGlb(doc);
    const result = await buildMobileDerivative(doc, mobileBudget, original.length);
    const mobile = await readGlb(result.buffer);
    const out = mobile.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(result.report.addedNormals).toBe(1);
    expect(out.getIndices()?.getCount()).toBe(indices.length);
    expect(out.getAttribute('POSITION')?.getCount()).toBe(prim.getAttribute('POSITION')!.getCount());
    expect(out.getAttribute('NORMAL')?.getCount()).toBe(prim.getAttribute('POSITION')!.getCount());
    expect(result.buffer.length).toBeLessThanOrEqual(original.length * 1.3);
    expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
  });
  it.each([false, true])('normalizes full GLBs with a default scene, including missing scenes=%s', async (removeScene) => {
    const { doc } = triangleDocument([2, 2, 2, 3, 2, 2, 2, 3, 2], [0, 1, 2]);
    if (removeScene) doc.getRoot().listScenes()[0]!.dispose();
    await normalizeGlb(doc);
    expect(glbJson(await writeGlb(doc)).scene).toBe(0);
    expect((await inspectGlb(doc)).bounds.min[1]).toBeCloseTo(0);
  });
});


it('decodes normalized int16 POSITION with KHR_mesh_quantization before computing normals', async () => {
  const { doc, prim, buffer } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Int16Array([
    -32768, 0, 0, 0, 32767, 0, 0, 0, 16384,
  ])).setNormalized(true).setBuffer(buffer));
  const decoded = await readGlb(await writeGlb(doc));
  const out = decoded.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
  expect(out.getAttribute('POSITION')!.getArray()).toBeInstanceOf(Int16Array);
  expect(out.getAttribute('POSITION')!.getNormalized()).toBe(true);
  expect(addMissingSmoothNormals(decoded)).toEqual({ addedNormals: 1, skippedNormalPrimitives: 0 });
  const normal: number[] = [];
  out.getAttribute('NORMAL')!.getElement(0, normal);
  const height = 16384 / 32767;
  const length = Math.hypot(height, -height, -1);
  expect(normal[0]).toBeCloseTo(height / length, 6);
  expect(normal[1]).toBeCloseTo(-height / length, 6);
  expect(normal[2]).toBeCloseTo(-1 / length, 6);
});

it.each(['index', 'nan', 'infinity'] as const)('skips invalid %s primitives while repairing valid triangles', async (defect) => {
  const { doc, prim, buffer } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
  const bad = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, defect === 'nan' ? NaN : defect === 'infinity' ? Infinity : 0,
    ])).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, defect === 'index' ? 99 : 2])).setBuffer(buffer));
  doc.getRoot().listMeshes()[0]!.addPrimitive(bad);
  const badIndices = bad.getIndices();
  const badPositions = bad.getAttribute('POSITION');
  expect(addMissingSmoothNormals(doc)).toEqual({ addedNormals: 1, skippedNormalPrimitives: 1 });
  expect(prim.getAttribute('NORMAL')).toBeTruthy();
  expect(bad.getAttribute('NORMAL')).toBeNull();
  expect(bad.getIndices()).toBe(badIndices);
  expect(bad.getAttribute('POSITION')).toBe(badPositions);
  // The derivative reports the skipped primitive and still produces a meshopt GLB.
  const result = await buildMobileDerivative(doc, mobileBudget);
  expect(result.report).toMatchObject({ addedNormals: 0, skippedNormalPrimitives: 1 });
  expect(glbJson(result.buffer).extensionsRequired).toContain('EXT_meshopt_compression');
  expect(result.buffer.length).toBeGreaterThan(0);
  const output = await readGlb(result.buffer);
  expect(output.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives()).some((primitive) => primitive.getAttribute('NORMAL'))).toBe(true);
});

describe('mobile derivative keeps the fixture Glow node (CV2-15)', () => {
  /** A rippled grid body (side² × 2 triangles), a small "Glow" box and an identical twin box named "Shade". */
  function glowFixture(side: number) {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const scene = doc.createScene();
    const positions: number[] = [];
    const indices: number[] = [];
    for (let y = 0; y <= side; y++) for (let x = 0; x <= side; x++)
      positions.push(x / side, Math.sin(x / 4) * Math.cos(y / 4) * 0.02, y / side);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const a = y * (side + 1) + x;
      indices.push(a, a + 1, a + side + 1, a + 1, a + side + 2, a + side + 1);
    }
    const body = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer))
      .setMaterial(doc.createMaterial('Body'));
    scene.addChild(doc.createNode('Body').setMesh(doc.createMesh('Body').addPrimitive(body)));
    // A closed 0.2 m box: 8 corners, 12 triangles.
    const corners = [0, 1].flatMap((y) => [0, 1].flatMap((z) => [0, 1].flatMap((x) => [x * 0.2 + 0.4, y * 0.2 + 0.1, z * 0.2 + 0.4])));
    const faces = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    const box = (name: string) => {
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(corners)).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(faces)).setBuffer(buffer))
        .setMaterial(doc.createMaterial(name).setEmissiveFactor([1, 1, 1]));
      scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
    };
    box('Glow');
    box('Shade');
    return doc;
  }
  async function glowNodeOf(buffer: Buffer) {
    const doc = await readGlb(buffer);
    const glow = doc.getRoot().listNodes().filter((node) => node.getName() === 'Glow');
    expect(glow).toHaveLength(1);
    const prims = glow[0]!.getMesh()?.listPrimitives() ?? [];
    const triangles = prims.reduce((sum, prim) => sum + (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION')!.getCount()) / 3, 0);
    expect(triangles).toBeGreaterThan(0);
    expect(doc.getRoot().listNodes().some((node) => node.getName() === 'Shade' && node.getMesh())).toBe(true);
    return doc;
  }

  it('on the plain path (no simplify)', async () => {
    const doc = glowFixture(8);
    const { buffer, report } = await buildMobileDerivative(doc, mobileBudget);
    expect(report.trianglesBefore).toBeLessThanOrEqual(mobileBudget.maxTriangles);
    await glowNodeOf(buffer);
  });

  it('on the > maxTriangles simplify path', async () => {
    const doc = glowFixture(48);
    const { buffer, report } = await buildMobileDerivative(doc, { maxTriangles: 2000, maxTexturePx: 1024 });
    expect(report.trianglesBefore).toBeGreaterThan(2000);
    expect(report.trianglesAfter).toBeLessThanOrEqual(2000);
    await glowNodeOf(buffer);
  });
});

describe('GENEL-27: the triangle count is what the default scene draws', () => {
  const quad = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0];
  const quadIndices = [0, 1, 2, 1, 3, 2];

  it('counts a mesh once for every node that uses it', async () => {
    const { doc, node } = triangleDocument(quad, quadIndices);
    const mesh = node.getMesh()!;
    const parent = doc.createNode();
    for (let i = 0; i < 9; i++) parent.addChild(doc.createNode().setMesh(mesh).setTranslation([i, 0, 0]));
    doc.getRoot().listScenes()[0]!.addChild(parent);
    expect((await inspectGlb(doc)).triangleCount).toBe(20);
    const stored = await readGlb(await writeGlb(await normalizeGlb(doc)));
    const report = await inspectGlb(stored);
    expect(report).toMatchObject({ triangleCount: 20, meshCount: 1 });
    expect(validateGlb(report, 1, { ...DEFAULT_ASSET_BUDGET, maxTriangles: 19 }).map((i) => i.code)).toEqual(['TRIANGLES_OVER_BUDGET']);
  });

  it('counts the instances of EXT_mesh_gpu_instancing', async () => {
    const { doc, buffer, node } = triangleDocument(quad, quadIndices);
    const places = doc.createAccessor().setType('VEC3').setArray(new Float32Array(7 * 3)).setBuffer(buffer);
    node.setExtension('EXT_mesh_gpu_instancing', doc.createExtension(EXTMeshGPUInstancing).createInstancedMesh().setAttribute('TRANSLATION', places));
    expect((await inspectGlb(await readGlb(await writeGlb(doc)))).triangleCount).toBe(14);
  });

  it('leaves out what the default scene does not draw, and counts every node of a file without a scene', async () => {
    const { doc, node } = triangleDocument(quad, quadIndices);
    doc.createMesh().addPrimitive(node.getMesh()!.listPrimitives()[0]!.clone());
    doc.createScene().addChild(doc.createNode().setMesh(node.getMesh()));
    doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]!);
    expect((await inspectGlb(doc)).triangleCount).toBe(2);
    for (const scene of doc.getRoot().listScenes()) scene.dispose();
    expect((await inspectGlb(doc)).triangleCount).toBe(4);
  });

  it.each([['connected', false], ['every corner its own vertex', true]])('keeps the phone copy within its limit for a repeated mesh (%s)', async (_name, soup) => {
    const side = 30, positions: number[] = [], indices: number[] = [];
    for (let y = 0; y <= side; y++) for (let x = 0; x <= side; x++) positions.push(x / side, Math.sin(x * 2) * Math.cos(y * 2) * 0.2, y / side);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) { const a = y * (side + 1) + x; indices.push(a, a + side + 1, a + 1, a + 1, a + side + 1, a + side + 2); }
    const { doc, buffer, node, prim } = soup
      ? triangleDocument(indices.flatMap((i) => positions.slice(i * 3, i * 3 + 3)))
      : triangleDocument(positions, indices);
    if (soup) {
      // Each triangle carries its own face normal, so only the weld by position connects it to the next one.
      const at = (corner: number) => positions.slice(indices[corner]! * 3, indices[corner]! * 3 + 3) as [number, number, number];
      const normals = indices.flatMap((_, i) => {
        const [p, q, r] = [0, 1, 2].map((k) => at(i - (i % 3) + k)) as [number[], number[], number[]];
        const [u, v] = [q, r].map((end) => end.map((x, k) => x - p[k]!)) as [number[], number[]];
        const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        return n.map((x) => x / Math.hypot(...n));
      });
      prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer));
    }
    for (let i = 1; i < 5; i++) doc.getRoot().listScenes()[0]!.addChild(doc.createNode().setMesh(node.getMesh()).setTranslation([i, 0, 0]));
    const { buffer: mobile, report } = await buildMobileDerivative(doc, { maxTriangles: 3_000, maxTexturePx: 1024 });
    expect(report.trianglesBefore).toBe(9_000);
    expect(report.weldedFallback ?? false).toBe(soup);
    expect(report.trianglesAfter).toBeLessThanOrEqual(3_000);
    expect((await inspectGlb(await readGlb(mobile))).triangleCount).toBe(report.trianglesAfter);
  });
});

describe('GENEL-27: damaged geometry is refused', () => {
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 1];
  const codes = async (doc: Document) => {
    const normalised = await normalizeGlb(await readGlb(await writeGlb(doc)));
    return validateGlb(await inspectGlb(normalised), 1, DEFAULT_ASSET_BUDGET, { width: 1, depth: 1, height: 1 }).map((i) => i.code);
  };

  it.each([['NaN', NaN], ['infinite', Infinity], ['negative infinite', -Infinity]])('a %s position', async (_name, value) => {
    expect(await codes(triangleDocument([...triangle.slice(0, 7), value, 1], [0, 1, 2]).doc)).toEqual(['GEOMETRY_INVALID']);
    expect(await codes(triangleDocument([...triangle.slice(0, 7), value, 1]).doc)).toEqual(['GEOMETRY_INVALID']);
  });

  it('a node that is placed nowhere', async () => {
    const { doc } = triangleDocument(triangle, [0, 1, 2]);
    const file = (await writeGlb(doc)).toString('latin1');
    const json = glbJson(Buffer.from(file, 'latin1'));
    json.nodes[0].translation = [0, 0, 'BIG'];
    const text = JSON.stringify(json).replace('"BIG"', '1e999');
    const body = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
    const rest = Buffer.from(file, 'latin1').subarray(20 + Buffer.from(file, 'latin1').readUInt32LE(12));
    const head = Buffer.from(new Uint32Array([0x46546c67, 2, 20 + body.length + rest.length, body.length, 0x4e4f534a]).buffer);
    const read = await readGlb(Buffer.concat([head, body, rest]));
    expect(validateGlb(await inspectGlb(await normalizeGlb(read)), 1, DEFAULT_ASSET_BUDGET).map((i) => i.code)).toEqual(['GEOMETRY_INVALID']);
  });

  it('an index beyond the last vertex, but not the last vertex itself', async () => {
    expect(await codes(triangleDocument(triangle, [0, 1, 3]).doc)).toEqual(['GEOMETRY_INVALID']);
    expect(await codes(triangleDocument(triangle, [0, 1, 2]).doc)).toEqual([]);
  });

  it('allows the restart value of KHR_mesh_primitive_restart in a strip', async () => {
    const { doc, prim } = triangleDocument(triangle, [0, 1, 2, 0xffff, 2, 1, 0]);
    prim.setMode(Primitive.Mode.TRIANGLE_STRIP);
    expect(await codes(doc)).toEqual(['GEOMETRY_INVALID']);
    doc.createExtension(KHRMeshPrimitiveRestart).setRequired(true);
    expect(await codes(doc)).toEqual([]);
  });

  it.each([['negative', new Int8Array([0, 1, -1])], ['not a number', new Float32Array([0, 1, NaN])], ['a fraction', new Float32Array([0, 1, 0.5])]])('an index that is %s', async (_name, values) => {
    const { doc, prim } = triangleDocument(triangle, [0, 1, 2]);
    prim.getIndices()!.setArray(values as never);
    expect(validateGlb(await inspectGlb(doc), 1, DEFAULT_ASSET_BUDGET).map((i) => i.code)).toEqual(['GEOMETRY_INVALID']);
  });

  it.each<[string, [number, number, number]]>([['hidden', [0, 0, 0]], ['flat', [1, 0, 1]], ['thin', [0, 0, 1]]])('but not a part made %s by a scale of 0', async (_name, scale) => {
    const { doc, node } = triangleDocument(triangle, [0, 1, 2]);
    // Turned a quarter around Y by its parent: the turn must still be there afterwards.
    const parent = doc.createNode().setRotation([0, Math.SQRT1_2, 0, Math.SQRT1_2]).setTranslation([3, 0, 0]);
    doc.getRoot().listScenes()[0]!.addChild(parent.addChild(doc.createNode('part').setMesh(node.getMesh()).setScale(scale)));
    const before = computeBounds(doc);
    const read = await normalizeGlb(await readGlb(await writeGlb(doc)));
    const report = await inspectGlb(read);
    expect(validateGlb(report, 1, DEFAULT_ASSET_BUDGET)).toEqual([]);
    expect(report.triangleCount).toBe(2);
    [report.size.width, report.size.height, report.size.depth].forEach((side, k) => expect(side).toBeCloseTo(before.max[k]! - before.min[k]!, 5));
    const part = read.getRoot().listNodes().find((n) => n.getName() === 'part')!;
    const turned = part.getWorldMatrix();
    if (scale[2]) expect([turned[8], turned[9], turned[10]].map((v) => Math.round(v! * 1e5) / 1e5 + 0)).toEqual([1, 0, 0]);
  });

  it('says so in one sentence, without the other checks', async () => {
    const report = await inspectGlb(triangleDocument([NaN, 0, 0, 90, 0, 0, 0, 90, 90], [0, 1, 2]).doc);
    const issues = validateGlb(report, 1, DEFAULT_ASSET_BUDGET, { width: 1, depth: 1, height: 1 });
    expect(issues).toEqual([{ code: 'GEOMETRY_INVALID', message: expect.stringMatching(/damaged/), params: {} }]);
  });
});

describe('GENEL-27: the images of a model are JPEG, PNG or WebP', () => {
  const withImage = async (image: Buffer, type = 'image/png') => {
    const { doc, prim } = triangleDocument([0, 0, 0, 1, 0, 0, 0, 1, 1], [0, 1, 2]);
    prim.setMaterial(doc.createMaterial().setBaseColorTexture(doc.createTexture().setImage(new Uint8Array(image)).setMimeType(type)));
    return doc;
  };

  it.each(['jpeg', 'png', 'webp'] as const)('takes %s, whatever type the file names', async (format) => {
    const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } })[format]().toBuffer();
    expect((await inspectGlb(await withImage(image))).maxTextureSize).toBe(8);
  });

  it.each([
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')],
    ['GIF', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1')],
    ['nothing known', Buffer.from('no image at all')],
  ])('refuses %s before it is decoded', async (_name, image) => {
    await expect(inspectGlb(await withImage(image))).rejects.toMatchObject({ code: 'TEXTURE_FORMAT' });
  });
});
