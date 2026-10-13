/**
 * GLB inspection, normalisation and CON-06 validation with glTF-Transform.
 * Pure functions over buffers so they are unit-testable without storage or a database.
 */
import { Document, NodeIO, Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { cloneDocument, dedup, flatten, meshopt, prune, resample, simplify, weldPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { type AssetBudget } from '@keyif/jobs';
export interface HeightMap { n: number; min: (number | null)[]; max: (number | null)[] }

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GlbReport {
  hasDefaultScene: boolean;
  primitivesWithoutNormals: number;
  triangleCount: number;
  meshCount: number;
  textureCount: number;
  maxTextureSize: number;
  bounds: Bounds;
  /** Bounding box extents in metres: x = width, y = height, z = depth. */
  size: { width: number; height: number; depth: number };
}

export interface ValidationIssue {
  code:
    | 'TRIANGLES_OVER_BUDGET'
    | 'FILE_OVER_BUDGET'
    | 'TEXTURE_OVER_BUDGET'
    | 'NO_GEOMETRY'
    | 'SCALE_MISMATCH'
    | 'NOT_ON_FLOOR';
  message: string;
  /** The numbers in the message, so the screens can say it in the interface language. */
  params?: Record<string, number | string>;
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
  'meshopt.encoder': MeshoptEncoder,
});

export async function readGlb(buffer: Buffer): Promise<Document> {
  return io.readBinary(new Uint8Array(buffer));
}

export async function writeGlb(doc: Document): Promise<Buffer> {
  return Buffer.from(await io.writeBinary(doc));
}

export interface MobileDerivativeBudget {
  maxTriangles: number;
  maxTexturePx: number;
}

export interface NormalRepairReport {
  addedNormals: number;
  skippedNormalPrimitives: number;
}

export interface MobileDerivativeReport extends NormalRepairReport {
  addedDefaultScene: boolean;
  indexedPrimitives: number;
  trianglesBefore: number;
  trianglesAfter: number;
  maxTexturePxBefore: number;
  maxTexturePxAfter: number;
  bytesBefore: number;
  bytesAfter: number;
}

/** Build a separate document so a failed derivative cannot change the validated source. */
export async function buildMobileDerivative(
  source: Document,
  budget: MobileDerivativeBudget,
  sourceBytes?: number,
  normalPass: typeof addMissingSmoothNormals = addMissingSmoothNormals,
): Promise<{ buffer: Buffer; report: MobileDerivativeReport }> {
  if (budget.maxTriangles < 1 || budget.maxTexturePx < 1) throw new Error('Invalid mobile derivative budget');
  const before = await inspectGlb(source);
  const doc = cloneDocument(source);
  const bytesBefore = sourceBytes ?? (await writeGlb(source)).length;
  const addedDefaultScene = ensureDefaultScene(doc);
  const indexedPrimitives = indexMobileTriangles(doc);

  if (before.triangleCount > budget.maxTriangles) {
    await MeshoptSimplifier.ready;
    // A small geometric error usually suffices; allow a wider bound only when needed.
    for (const error of [0.01, 0.05, 1]) {
      await doc.transform(simplify({
        simplifier: MeshoptSimplifier,
        ratio: budget.maxTriangles / before.triangleCount,
        error,
        lockBorder: true,
      }));
      if ((await inspectGlb(doc)).triangleCount <= budget.maxTriangles) break;
    }
    if ((await inspectGlb(doc)).triangleCount > budget.maxTriangles) {
      throw new Error(`Could not simplify asset to ${budget.maxTriangles} triangles without losing topology`);
    }
  }

  const normalReport = normalPass(doc);

  const detailMaps = new Set(
    doc.getRoot().listMaterials().flatMap((m) => [m.getNormalTexture(), m.getMetallicRoughnessTexture(), m.getOcclusionTexture()]).filter((t) => t !== null),
  );
  let converted = false;
  for (const texture of doc.getRoot().listTextures()) {
    const image = texture.getImage();
    if (!image) continue;
    const webp = await sharp(Buffer.from(image))
      .resize({ width: budget.maxTexturePx, height: budget.maxTexturePx, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: detailMaps.has(texture) ? 90 : 80 })
      .toBuffer();
    texture.setImage(new Uint8Array(webp)).setMimeType('image/webp');
    converted = true;
  }
  if (converted) doc.createExtension(EXTTextureWebP).setRequired(true);
  await doc.transform(dedup(), prune());
  await MeshoptEncoder.ready;
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const after = await inspectGlb(doc);
  const buffer = await writeGlb(doc);
  return {
    buffer,
    report: {
      addedDefaultScene,
      indexedPrimitives,
      ...normalReport,
      trianglesBefore: before.triangleCount,
      trianglesAfter: after.triangleCount,
      maxTexturePxBefore: before.maxTextureSize,
      maxTexturePxAfter: after.maxTextureSize,
      bytesBefore,
      bytesAfter: buffer.length,
    },
  };
}

/** Scene Viewer requires indexed triangles. Apply weld()'s implementation only to eligible primitives. */
function indexMobileTriangles(doc: Document): number {
  let indexedPrimitives = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== Primitive.Mode.TRIANGLES || prim.getIndices()) continue;
    const positions = prim.getAttribute('POSITION');
    if (!positions) continue;
    if (prim.listTargets().length) {
      // Preserve morph target vertex correspondence without compacting any attribute streams.
      const count = positions.getCount();
      const indices = count <= 65535 ? new Uint16Array(count) : new Uint32Array(count);
      for (let i = 0; i < count; i++) indices[i] = i;
      const buffer = positions.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
      prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
    } else {
      // Bitwise comparison includes every attribute (NORMAL, UVs, etc.), preserving authored hard edges.
      weldPrimitive(prim, { overwrite: false });
    }
    indexedPrimitives++;
  }
  return indexedPrimitives;
}

/** Add the glTF default scene without reparenting nodes that already have a parent. */
function ensureDefaultScene(doc: Document): boolean {
  const root = doc.getRoot();
  if (root.getDefaultScene()) return false;
  let scene = root.listScenes()[0];
  if (!scene) {
    scene = doc.createScene('scene');
    for (const node of root.listNodes()) if (!node.getParentNode()) scene.addChild(node);
  }
  root.setDefaultScene(scene);
  return true;
}

/** Area-weighted smooth normals over the existing topology; never unweld or replace authored normals. */
export function addMissingSmoothNormals(doc: Document): NormalRepairReport {
  let addedNormals = 0, skippedNormalPrimitives = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== Primitive.Mode.TRIANGLES || prim.getAttribute('NORMAL')) continue;
    const positions = prim.getAttribute('POSITION');
    if (!positions || positions.getType() !== 'VEC3' || !positions.getCount()) { skippedNormalPrimitives++; continue; }
    const vertexCount = positions.getCount();
    const indices = prim.getIndices();
    const count = indices?.getCount() ?? vertexCount;
    const sums = new Float64Array(vertexCount * 3);
    const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
    let invalid = false;
    for (let i = 0; i < vertexCount; i++) {
      positions.getElement(i, a);
      if (!a.every(Number.isFinite)) { invalid = true; break; }
    }
    if (indices) for (let i = 0; !invalid && i < count; i++) {
      const index = indices.getScalar(i);
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) invalid = true;
    }
    if (invalid) { skippedNormalPrimitives++; continue; }
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = indices ? indices.getScalar(i) : i;
      const ib = indices ? indices.getScalar(i + 1) : i + 1;
      const ic = indices ? indices.getScalar(i + 2) : i + 2;
      positions.getElement(ia, a); positions.getElement(ib, b); positions.getElement(ic, c);
      const abx = b[0]! - a[0]!, aby = b[1]! - a[1]!, abz = b[2]! - a[2]!;
      const acx = c[0]! - a[0]!, acy = c[1]! - a[1]!, acz = c[2]! - a[2]!;
      // The unnormalized cross product weights each contribution by triangle area.
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      if (![nx, ny, nz].every(Number.isFinite)) { invalid = true; break; }
      for (const index of [ia, ib, ic]) {
        sums[index * 3] = sums[index * 3]! + nx;
        sums[index * 3 + 1] = sums[index * 3 + 1]! + ny;
        sums[index * 3 + 2] = sums[index * 3 + 2]! + nz;
      }
    }
    if (invalid) { skippedNormalPrimitives++; continue; }
    const normals = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      const x = sums[i * 3]!, y = sums[i * 3 + 1]!, z = sums[i * 3 + 2]!;
      const length = Math.hypot(x, y, z);
      if (!Number.isFinite(length)) { invalid = true; break; }
      // Isolated vertices / degenerate faces have no direction; keep a finite unit fallback.
      normals[i * 3] = length ? x / length : 0;
      normals[i * 3 + 1] = length ? y / length : 1;
      normals[i * 3 + 2] = length ? z / length : 0;
    }
    if (invalid) { skippedNormalPrimitives++; continue; }
    // Morph targets retain their positions; no target NORMAL deltas are added (valid glTF).
    const buffer = positions.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
    prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer));
    addedNormals++;
  }
  return { addedNormals, skippedNormalPrimitives };
}

function primitiveTriangles(prim: Primitive): number {
  const indices = prim.getIndices();
  const count = indices ? indices.getCount() : (prim.getAttribute('POSITION')?.getCount() ?? 0);
  switch (prim.getMode()) {
    case Primitive.Mode.TRIANGLES:
      return Math.floor(count / 3);
    case Primitive.Mode.TRIANGLE_STRIP:
    case Primitive.Mode.TRIANGLE_FAN:
      return Math.max(0, count - 2);
    default:
      return 0;
  }
}

/** World-space AABB by walking the scene graph (respects node transforms). */
export function computeBounds(doc: Document): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  if (!scene) return { min: [0, 0, 0], max: [0, 0, 0] };
  scene.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const v: number[] = [0, 0, 0];
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, v);
        const x = v[0]!, y = v[1]!, z = v[2]!;
        const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        if (wx < min[0]) min[0] = wx;
        if (wy < min[1]) min[1] = wy;
        if (wz < min[2]) min[2] = wz;
        if (wx > max[0]) max[0] = wx;
        if (wy > max[1]) max[1] = wy;
        if (wz > max[2]) max[2] = wz;
      }
    }
  });
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/** Conservative top-view raster of triangles in the normalised model's local X/Z frame. */
export function computeHeightMap(doc: Document, n = 16): HeightMap {
  const bounds = computeBounds(doc);
  const min = Array<number | null>(n * n).fill(null);
  const max = Array<number | null>(n * n).fill(null);
  const width = Math.max(1e-9, bounds.max[0] - bounds.min[0]);
  const depth = Math.max(1e-9, bounds.max[2] - bounds.min[2]);
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  scene?.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const indices = prim.getIndices();
      const count = indices?.getCount() ?? pos.getCount();
      const triangleCount = prim.getMode() === Primitive.Mode.TRIANGLES ? Math.floor(count / 3)
        : prim.getMode() === Primitive.Mode.TRIANGLE_STRIP || prim.getMode() === Primitive.Mode.TRIANGLE_FAN ? Math.max(0, count - 2) : 0;
      const raw: number[] = [0, 0, 0];
      const vertex = (index: number): [number, number, number] => {
        pos.getElement(indices ? indices.getScalar(index) : index, raw);
        const [x, y, z] = raw as [number, number, number];
        return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
          m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
          m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
      };
      for (let t = 0; t < triangleCount; t++) {
        const mode = prim.getMode();
        const ids = mode === Primitive.Mode.TRIANGLES ? [t * 3, t * 3 + 1, t * 3 + 2]
          : mode === Primitive.Mode.TRIANGLE_FAN ? [0, t + 1, t + 2] : [t, t + 1, t + 2];
        const vertices = ids.map(vertex);
        const x0 = Math.min(...vertices.map((v) => v[0]));
        const x1 = Math.max(...vertices.map((v) => v[0]));
        const z0 = Math.min(...vertices.map((v) => v[2]));
        const z1 = Math.max(...vertices.map((v) => v[2]));
        const lo = Math.floor(Math.min(...vertices.map((v) => v[1])) * 1000) / 1000;
        const hi = Math.ceil(Math.max(...vertices.map((v) => v[1])) * 1000) / 1000;
        const c0 = Math.max(0, Math.min(n - 1, Math.floor((x0 - bounds.min[0]) / width * n)));
        const c1 = Math.max(0, Math.min(n - 1, Math.floor((x1 - bounds.min[0]) / width * n)));
        const r0 = Math.max(0, Math.min(n - 1, Math.floor((z0 - bounds.min[2]) / depth * n)));
        const r1 = Math.max(0, Math.min(n - 1, Math.floor((z1 - bounds.min[2]) / depth * n)));
        for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
          const i = row * n + col;
          min[i] = min[i] == null ? lo : Math.min(min[i], lo);
          max[i] = max[i] == null ? hi : Math.max(max[i], hi);
        }
      }
    }
  });
  return { n, min, max };
}

export async function inspectGlb(doc: Document): Promise<GlbReport> {
  let triangleCount = 0;
  let primitivesWithoutNormals = 0;
  const meshes = doc.getRoot().listMeshes();
  for (const mesh of meshes) for (const prim of mesh.listPrimitives()) {
    triangleCount += primitiveTriangles(prim);
    if (!prim.getAttribute('NORMAL')) primitivesWithoutNormals++;
  }

  let maxTextureSize = 0;
  const textures = doc.getRoot().listTextures();
  for (const tex of textures) {
    const img = tex.getImage();
    if (!img) continue;
    try {
      const meta = await sharp(Buffer.from(img)).metadata();
      maxTextureSize = Math.max(maxTextureSize, meta.width ?? 0, meta.height ?? 0);
    } catch {
      // Unreadable texture: count it as over budget so the vendor gets a clear message.
      maxTextureSize = Math.max(maxTextureSize, Number.POSITIVE_INFINITY);
    }
  }

  const bounds = computeBounds(doc);
  return {
    hasDefaultScene: doc.getRoot().getDefaultScene() !== null,
    primitivesWithoutNormals,
    triangleCount,
    meshCount: meshes.length,
    textureCount: textures.length,
    maxTextureSize,
    bounds,
    size: {
      width: bounds.max[0] - bounds.min[0],
      height: bounds.max[1] - bounds.min[1],
      depth: bounds.max[2] - bounds.min[2],
    },
  };
}

/**
 * Normalise for the editor: flatten the node hierarchy, drop unused data, dedup
 * accessors, then translate so the model is centred on X/Z and rests on y = 0.
 * (Vendors never see coordinate systems — NFR-USE-02.)
 */
export async function normalizeGlb(doc: Document): Promise<Document> {
  ensureDefaultScene(doc);
  await doc.transform(flatten(), dedup(), resample(), prune());
  const bounds = computeBounds(doc);
  const cx = (bounds.min[0] + bounds.max[0]) / 2;
  const cz = (bounds.min[2] + bounds.max[2]) / 2;
  const dy = bounds.min[1];
  if (Math.abs(cx) > 1e-6 || Math.abs(cz) > 1e-6 || Math.abs(dy) > 1e-6) {
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
    if (scene) {
      const pivot = doc.createNode('keyif-origin');
      for (const child of scene.listChildren()) {
        scene.removeChild(child);
        pivot.addChild(child);
      }
      pivot.setTranslation([-cx, -dy, -cz]);
      scene.addChild(pivot);
      await doc.transform(flatten());
    }
  }
  return doc;
}

/**
 * CON-06 + scale/origin sanity (FR-AST-02). `declared` = vendor-entered dimensions.
 * A model may be rotated relative to the declared width/depth, so both orientations are accepted.
 */
export function validateGlb(
  report: GlbReport,
  fileSize: number,
  budget: AssetBudget,
  declared?: { width: number; depth: number; height: number },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (report.triangleCount === 0) {
    issues.push({ code: 'NO_GEOMETRY', message: 'The file contains no triangle geometry.', params: {} });
    return issues;
  }
  if (report.triangleCount > budget.maxTriangles) {
    issues.push({
      code: 'TRIANGLES_OVER_BUDGET',
      message: `Model has ${report.triangleCount.toLocaleString('en')} triangles; the limit is ${budget.maxTriangles.toLocaleString('en')}. Export with a lower detail preset.`,
      params: { count: report.triangleCount, limit: budget.maxTriangles },
    });
  }
  if (fileSize > budget.maxFileBytes) {
    issues.push({
      code: 'FILE_OVER_BUDGET',
      message: `File is ${(fileSize / 1048576).toFixed(1)} MB; the limit is ${(budget.maxFileBytes / 1048576).toFixed(0)} MB. Reduce texture size or mesh detail.`,
      params: { mb: Number((fileSize / 1048576).toFixed(1)), limit: Number((budget.maxFileBytes / 1048576).toFixed(0)) },
    });
  }
  if (report.maxTextureSize > budget.maxTexturePx) {
    issues.push({
      code: 'TEXTURE_OVER_BUDGET',
      message: `A texture is larger than ${budget.maxTexturePx}×${budget.maxTexturePx} px. Export textures at ${budget.maxTexturePx} px or smaller.`,
      params: { px: budget.maxTexturePx },
    });
  }
  if (declared) {
    const s = report.size;
    const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));
    const direct = Math.max(ratio(s.width, declared.width), ratio(s.depth, declared.depth), ratio(s.height, declared.height));
    const rotated = Math.max(ratio(s.width, declared.depth), ratio(s.depth, declared.width), ratio(s.height, declared.height));
    const best = Math.min(direct, rotated);
    // Tolerate 35% (scanning noise, rounding); beyond 2× is almost always a unit error (cm/mm vs m).
    if (best > 1.35) {
      const hint = best > 2 ? ' This usually means the model was exported in centimetres or millimetres instead of metres.' : '';
      issues.push({
        code: 'SCALE_MISMATCH',
        message: `Model measures ${fmt(s.width)} × ${fmt(s.depth)} × ${fmt(s.height)} m but the listing says ${fmt(declared.width)} × ${fmt(declared.depth)} × ${fmt(declared.height)} m.${hint}`,
        params: {
          model: `${fmt(s.width)} × ${fmt(s.depth)} × ${fmt(s.height)}`,
          listing: `${fmt(declared.width)} × ${fmt(declared.depth)} × ${fmt(declared.height)}`,
          units: best > 2 ? 1 : 0,
        },
      });
    }
  }
  return issues;
}

const fmt = (n: number) => n.toFixed(2);

/** FR-AST-03: Tier 2 parametric placeholder — a box at the declared size, resting on y = 0, optional photo on the front face. */
export async function buildParametricBox(
  size: { width: number; depth: number; height: number },
  photo?: Buffer,
): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const { width: w, depth: d, height: h } = size;
  const hw = w / 2, hd = d / 2;

  // 24 vertices (4 per face) so normals and UVs are per-face; front face = +Z.
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [0, 0, 1], v: [[-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, h, hd]] },
    { n: [0, 0, -1], v: [[hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd]] },
    { n: [1, 0, 0], v: [[hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, h, hd]] },
    { n: [-1, 0, 0], v: [[-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, h, -hd]] },
    { n: [0, 1, 0], v: [[-hw, h, hd], [hw, h, hd], [hw, h, -hd], [-hw, h, -hd]] },
    { n: [0, -1, 0], v: [[-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd]] },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  faces.forEach((f, fi) => {
    const base = fi * 4;
    for (const p of f.v) positions.push(...p);
    for (let i = 0; i < 4; i++) normals.push(...f.n);
    uvs.push(0, 1, 1, 1, 1, 0, 0, 0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  const material = doc.createMaterial('placeholder').setBaseColorFactor([0.82, 0.78, 0.72, 1]).setRoughnessFactor(0.9).setMetallicFactor(0);
  if (photo) {
    const jpeg = await sharp(photo).resize({ width: 1024, height: 1024, fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
    const texture = doc.createTexture('photo').setImage(new Uint8Array(jpeg)).setMimeType('image/jpeg');
    material.setBaseColorTexture(texture).setBaseColorFactor([1, 1, 1, 1]);
  }

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer))
    .setMaterial(material);
  const mesh = doc.createMesh('placeholder').addPrimitive(prim);
  const node = doc.createNode('placeholder').setMesh(mesh);
  doc.createScene('scene').addChild(node);
  ensureDefaultScene(doc);
  return writeGlb(doc);
}
