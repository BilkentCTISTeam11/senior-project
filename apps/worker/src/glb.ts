/**
 * GLB inspection, normalisation and CON-06 validation with glTF-Transform.
 * Pure functions over buffers so they are unit-testable without storage or a database.
 */
import { Document, type JSONDocument, type Mesh, type Node, NodeIO, Primitive, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP, type InstancedMesh } from '@gltf-transform/extensions';
import { cloneDocument, dedup, flatten, meshopt, prune, resample, simplify, weldPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { type AssetBudget } from '@keyif/jobs';
import { GlbRefusedError, isRasterImage, requireDeclaredDataFits } from './glb-limits.js';
export interface HeightMap { n: number; min: (number | null)[]; max: (number | null)[] }

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GlbReport {
  hasDefaultScene: boolean;
  primitivesWithoutNormals: number;
  /** Triangles the default scene draws: a mesh counts once for every node, and every instance, that draws it. */
  triangleCount: number;
  /** A drawn point has no finite position, or an index names a vertex that is not there. */
  geometryDamaged: boolean;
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
    | 'GEOMETRY_INVALID'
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

/** Throws a `GlbRefusedError` for a file whose declarations are not what glb-limits.ts asks. */
export async function readGltf(parsed: JSONDocument): Promise<Document> {
  // The meshopt WASM modules load asynchronously: a cold worker that reads or writes a meshopt GLB before they are ready throws inside the decoder.
  await MeshoptDecoder.ready;
  requireDeclaredDataFits(parsed);
  const doc = await io.readJSON(parsed);
  // An accessor of zeros names no buffer, and the writer leaves out what has none.
  for (const accessor of doc.getRoot().listAccessors()) if (!accessor.getBuffer()) accessor.setBuffer(doc.getRoot().listBuffers()[0] ?? doc.createBuffer());
  return doc;
}

export async function readGlb(buffer: Buffer): Promise<Document> {
  return readGltf(await io.binaryToJSON(new Uint8Array(buffer)));
}

export async function writeGlb(doc: Document): Promise<Buffer> {
  await MeshoptEncoder.ready;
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
  /** True when the position-welded fallback produced the result (the plain simplifier could not connect the mesh). */
  weldedFallback?: boolean;
  /** Largest simplifier error of the fallback (relative to the mesh extent), evidence for review. */
  weldedError?: number;
  trianglesBefore: number;
  trianglesAfter: number;
  maxTexturePxBefore: number;
  maxTexturePxAfter: number;
  bytesBefore: number;
  bytesAfter: number;
}

export interface MobileDerivativeOptions {
  /** Do not merge materials with identical parameters in `dedup` (every other property type still is deduplicated). */
  keepMaterials?: boolean;
}
/** `dedup` property types without `MATERIAL` (the glTF-Transform default list otherwise: accessors, meshes, textures, skins). */
const DEDUP_WITHOUT_MATERIALS: string[] = [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.TEXTURE, PropertyType.SKIN];

/** Build a separate document so a failed derivative cannot change the validated source. */
export async function buildMobileDerivative(
  source: Document,
  budget: MobileDerivativeBudget,
  sourceBytes?: number,
  normalPass: typeof addMissingSmoothNormals = addMissingSmoothNormals,
  options: MobileDerivativeOptions = {},
): Promise<{ buffer: Buffer; report: MobileDerivativeReport }> {
  if (budget.maxTriangles < 1 || budget.maxTexturePx < 1) throw new Error('Invalid mobile derivative budget');
  const before = await inspectGlb(source);
  let doc = cloneDocument(source);
  const bytesBefore = sourceBytes ?? (await writeGlb(source)).length;
  let addedDefaultScene = ensureDefaultScene(doc);
  const indexedPrimitives = indexTriangles(doc);

  let weldedFallback = false;
  let weldedError = 0;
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
      // CV2-05b-3 (owner decision 2026-10-28, R5): meshes exported as unwelded triangle soup (every corner its own
      // vertex, flat normals) cannot be simplified by position alone. Retry from the untouched source with a
      // deterministic weld that keeps every UV seam and every distinct normal.
      const welded = cloneDocument(source);
      const outcome = await simplifyWelded(welded, budget.maxTriangles, before.triangleCount);
      if (outcome.ok && (await inspectGlb(welded)).triangleCount <= budget.maxTriangles) {
        doc = welded;
        // The fallback restarts from the untouched source, so the mobile repairs apply to it too.
        addedDefaultScene = ensureDefaultScene(doc) || addedDefaultScene;
        weldedFallback = true;
        weldedError = outcome.error;
      }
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
  // CV2-16g2a: `keepMaterials` leaves materials un-merged (distinct material objects with identical factors keep their names); the default is today's dedup.
  await doc.transform(options.keepMaterials ? dedup({ propertyTypes: DEDUP_WITHOUT_MATERIALS }) : dedup(), prune());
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
      ...(weldedFallback ? { weldedFallback, weldedError } : {}),
      trianglesBefore: before.triangleCount,
      trianglesAfter: after.triangleCount,
      maxTexturePxBefore: before.maxTextureSize,
      maxTexturePxAfter: after.maxTextureSize,
      bytesBefore,
      bytesAfter: buffer.length,
    },
  };
}

/** Scene Viewer requires indexed triangles. The optional welding limit bounds full-GLB work. */
export function indexTriangles(doc: Document, maxWeldVertices = Infinity): number {
  let indexedPrimitives = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== Primitive.Mode.TRIANGLES || prim.getIndices()) continue;
    const positions = prim.getAttribute('POSITION');
    if (!positions) continue;
    const count = positions.getCount();
    if (count > maxWeldVertices) {
      doc.getLogger().warn(`Skipping triangle welding: ${count} vertices exceeds the ${maxWeldVertices} vertex limit; using sequential indices.`);
    }
    if (prim.listTargets().length || count > maxWeldVertices) {
      // Preserve morph target correspondence, and avoid expensive welding of oversized primitives.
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

const WELD_FLAT_FRACTION = 0.95;
const WELD_FLAT_DOT = 0.999;
const WELD_UV_WEIGHT = 0.5;

type Vec = number[];
interface PrimitiveData {
  positions: Vec[];
  /** Per vertex, `null` when the primitive has no normals. */
  normals: Vec[] | null;
  /** Other attributes (TEXCOORD_n, COLOR_n, ...) by semantic, per vertex. */
  others: Map<string, Vec[]>;
  /** Corner -> vertex (TRIANGLES). */
  corners: number[];
}
function readPrimitive(prim: Primitive): PrimitiveData {
  const read = (semantic: string) => {
    const accessor = prim.getAttribute(semantic)!;
    return Array.from({ length: accessor.getCount() }, (_, i) =>
      accessor.getElement(i, new Array(accessor.getElementSize()).fill(0)),
    );
  };
  const indices = prim.getIndices();
  const count = prim.getAttribute('POSITION')!.getCount();
  const corners = indices
    ? Array.from(indices.getArray()! as ArrayLike<number>)
    : Array.from({ length: count }, (_, i) => i);
  const others = new Map<string, Vec[]>();
  for (const s of prim.listSemantics())
    if (s !== 'POSITION' && s !== 'NORMAL' && s !== 'TANGENT') others.set(s, read(s));
  return {
    positions: read('POSITION'),
    normals: prim.getAttribute('NORMAL') ? read('NORMAL') : null,
    others,
    corners: corners.slice(0, Math.floor(corners.length / 3) * 3),
  };
}
const faceNormalOf = (a: Vec, b: Vec, c: Vec): Vec | null => {
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const n = [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!,
  ];
  const length = Math.hypot(n[0]!, n[1]!, n[2]!);
  return length > 0 ? [n[0]! / length, n[1]! / length, n[2]! / length] : null;
};
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsKey = (values: Vec) => {
  let key = '';
  for (const x of values) {
    f32[0] = x + 0; // -0 welds with 0
    key += u32[0]!.toString(36) + ',';
  }
  return key;
};

/**
 * Position-welded simplification for triangle-soup meshes (CV2-05b-3, owner decision 2026-10-28, risk R5).
 * Corners with the same position and the same value of every attribute except the normal are welded, so UV seams
 * (and colours, extra UV sets) stay distinct vertices. If a primitive is flat-shaded (at least 95 percent of its
 * triangles carry their own face normal) the source normal is dropped before simplification and exact face normals
 * are rebuilt afterwards (flat stays flat); otherwise the normal is part of the weld key (distinct normals stay
 * distinct). UVs enter the simplifier's error metric. Output is float32 and deterministic (first-use ordering, no
 * randomness). Returns false and leaves the document untouched for primitives it does not understand (non-triangle
 * modes, skinning, morph targets) or when the budget is still missed at the widest error bound.
 */
async function simplifyWelded(
  doc: Document,
  maxTriangles: number,
  totalBefore: number,
): Promise<{ ok: boolean; error: number }> {
  await MeshoptSimplifier.ready;
  const prims = doc
    .getRoot()
    .listMeshes()
    .flatMap((m) => m.listPrimitives());
  const draws = meshDraws(doc);
  const drawsOf = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives().map(() => draws.get(m) ?? 0));
  for (const p of prims) {
    if (p.getMode() !== Primitive.Mode.TRIANGLES || p.listTargets().length)
      return { ok: false, error: 0 };
    const semantics = p.listSemantics();
    if (
      !semantics.includes('POSITION') ||
      semantics.some((x) => x.startsWith('JOINTS') || x.startsWith('WEIGHTS'))
    )
      return { ok: false, error: 0 };
  }
  const data = prims.map(readPrimitive);
  for (const error of [0.01, 0.05, 0.25, 1]) {
    const results = data.map((d) => weldSimplifyPrimitive(d, maxTriangles / totalBefore, error));
    const total = results.reduce((n, r, i) => n + r.triangles * drawsOf[i]!, 0);
    if (total <= maxTriangles) {
      prims.forEach((p, i) => writePrimitive(doc, p, results[i]!));
      return { ok: true, error: Math.max(0, ...results.map((r) => r.error)) };
    }
  }
  return { ok: false, error: 0 };
}

interface WeldResult {
  triangles: number;
  error: number;
  positions: Float32Array;
  normals: Float32Array | null;
  others: Map<string, { width: number; array: Float32Array }>;
  indices: Uint32Array;
}
function weldSimplifyPrimitive(d: PrimitiveData, ratio: number, error: number): WeldResult {
  const triangles = d.corners.length / 3;
  let flatTriangles = 0;
  if (d.normals)
    for (let t = 0; t < triangles; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => d.corners[t * 3 + k]!);
      const f = faceNormalOf(d.positions[a!]!, d.positions[b!]!, d.positions[c!]!);
      const n = d.normals[a!]!;
      if (f && f[0]! * n[0]! + f[1]! * n[1]! + f[2]! * n[2]! > WELD_FLAT_DOT) flatTriangles++;
    }
  const flat = !!d.normals && flatTriangles >= WELD_FLAT_FRACTION * triangles;
  const keyNormal = !!d.normals && !flat;
  const index = new Map<string, number>();
  const source: number[] = [];
  const welded = new Uint32Array(d.corners.length);
  d.corners.forEach((v, c) => {
    let key = bitsKey(d.positions[v]!);
    if (keyNormal) key += '|' + bitsKey(d.normals![v]!);
    for (const values of d.others.values()) key += '|' + bitsKey(values[v]!);
    let id = index.get(key);
    if (id === undefined) {
      id = source.length;
      index.set(key, id);
      source.push(v);
    }
    welded[c] = id;
  });
  const positions = new Float32Array(source.length * 3);
  source.forEach((v, i) => positions.set(d.positions[v]!.slice(0, 3), i * 3));
  const uvSemantics = [...d.others.keys()].filter((s) => s.startsWith('TEXCOORD')).slice(0, 2);
  const stride = uvSemantics.length * 2;
  const attributes = new Float32Array(source.length * stride);
  uvSemantics.forEach((s, k) =>
    source.forEach((v, i) => attributes.set(d.others.get(s)![v]!.slice(0, 2), i * stride + k * 2)),
  );
  const target = Math.max(3, Math.floor(triangles * ratio) * 3);
  const [simplified, simplifyError] = stride
    ? MeshoptSimplifier.simplifyWithAttributes(
        welded,
        positions,
        3,
        attributes,
        stride,
        new Array(stride).fill(WELD_UV_WEIGHT),
        null,
        target,
        error,
        ['LockBorder'],
      )
    : MeshoptSimplifier.simplify(welded, positions, 3, target, error, ['LockBorder']);
  const kept: number[] = [];
  for (let t = 0; t < simplified.length; t += 3) {
    const [a, b, c] = [simplified[t]!, simplified[t + 1]!, simplified[t + 2]!];
    if (a !== b && b !== c && a !== c) kept.push(a, b, c);
  }
  const outTriangles = kept.length / 3;
  const widthOf = (s: string) => d.others.get(s)![0]?.length ?? 2;
  if (flat) {
    // One vertex per triangle corner, each triangle with its exact face normal.
    const out = new Float32Array(outTriangles * 9);
    const normals = new Float32Array(outTriangles * 9);
    const others = new Map<string, { width: number; array: Float32Array }>();
    for (const s of d.others.keys())
      others.set(s, { width: widthOf(s), array: new Float32Array(outTriangles * 3 * widthOf(s)) });
    for (let t = 0; t < outTriangles; t++) {
      const corner = [0, 1, 2].map((k) => kept[t * 3 + k]!);
      const p = corner.map((v) => Array.from(positions.subarray(v * 3, v * 3 + 3)));
      const n = faceNormalOf(p[0]!, p[1]!, p[2]!) ?? [0, 1, 0];
      corner.forEach((v, k) => {
        out.set(p[k]!, (t * 3 + k) * 3);
        normals.set(n, (t * 3 + k) * 3);
        for (const [s, entry] of others)
          entry.array.set(
            d.others.get(s)![source[v]!]!.slice(0, entry.width),
            (t * 3 + k) * entry.width,
          );
      });
    }
    return {
      triangles: outTriangles,
      error: simplifyError,
      positions: out,
      normals,
      others,
      indices: Uint32Array.from({ length: outTriangles * 3 }, (_, i) => i),
    };
  }
  const order = new Map<number, number>();
  for (const v of kept) if (!order.has(v)) order.set(v, order.size);
  const used = [...order.keys()];
  const pack = (width: number, valueOf: (v: number) => Vec) => {
    const array = new Float32Array(used.length * width);
    used.forEach((v, i) => array.set(valueOf(v).slice(0, width), i * width));
    return array;
  };
  const others = new Map<string, { width: number; array: Float32Array }>();
  for (const s of d.others.keys())
    others.set(s, {
      width: widthOf(s),
      array: pack(widthOf(s), (v) => d.others.get(s)![source[v]!]!),
    });
  return {
    triangles: outTriangles,
    error: simplifyError,
    positions: pack(3, (v) => Array.from(positions.subarray(v * 3, v * 3 + 3))),
    normals: d.normals ? pack(3, (v) => d.normals![source[v]!]!) : null,
    others,
    indices: Uint32Array.from(kept, (v) => order.get(v)!),
  };
}
function writePrimitive(doc: Document, prim: Primitive, r: WeldResult) {
  const buffer = prim.getAttribute('POSITION')!.getBuffer();
  const make = (type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', array: Float32Array | Uint32Array) =>
    doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const types = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4' } as const;
  prim.setAttribute('TANGENT', null);
  prim.setAttribute('POSITION', make('VEC3', r.positions));
  prim.setAttribute('NORMAL', r.normals ? make('VEC3', r.normals) : null);
  for (const [semantic, { width, array }] of r.others)
    prim.setAttribute(semantic, make(types[width as 1 | 2 | 3 | 4], array));
  prim.setIndices(make('SCALAR', r.indices));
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

/** The nodes the default scene draws; without any scene all of them, as `ensureDefaultScene` would add them. */
function drawnNodes(doc: Document): Node[] {
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  if (!scene) return doc.getRoot().listNodes();
  const nodes: Node[] = [];
  scene.traverse((node) => { nodes.push(node); });
  return nodes;
}

/** How often each mesh is drawn. The one place this is counted: vendor checks, phone copy and catalogue facts all read it. */
function meshDraws(doc: Document): Map<Mesh, number> {
  const draws = new Map<Mesh, number>();
  for (const node of drawnNodes(doc)) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const instances = node.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')?.listAttributes().map((a) => a.getCount()) ?? [];
    draws.set(mesh, (draws.get(mesh) ?? 0) + (instances.length ? Math.max(...instances) : 1));
  }
  return draws;
}

function primitiveDamaged(prim: Primitive, restarts: boolean): boolean {
  const position = prim.getAttribute('POSITION');
  if (!position) return false;
  if (!position.getArray()!.every(Number.isFinite)) return true;
  const indices = prim.getIndices()?.getArray();
  if (!indices) return false;
  const vertices = position.getCount();
  const names = (index: number) => Number.isInteger(index) && index >= 0 && index < vertices;
  // KHR_mesh_primitive_restart: the largest value of the type starts a new strip.
  const restart = restarts && prim.getMode() !== Primitive.Mode.TRIANGLES ? 2 ** (8 * indices.BYTES_PER_ELEMENT) - 1 : null;
  return indices.some((index: number) => !names(index) && index !== restart);
}

function geometryDamaged(doc: Document, drawn: Iterable<Mesh>): boolean {
  const restarts = doc.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_primitive_restart');
  for (const mesh of drawn) for (const prim of mesh.listPrimitives()) if (primitiveDamaged(prim, restarts)) return true;
  return drawnNodes(doc).some((node) => node.getMesh() && !node.getWorldMatrix().every(Number.isFinite));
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
  const draws = meshDraws(doc);
  for (const mesh of meshes) for (const prim of mesh.listPrimitives()) {
    triangleCount += primitiveTriangles(prim) * (draws.get(mesh) ?? 0);
    if (!prim.getAttribute('NORMAL')) primitivesWithoutNormals++;
  }

  let maxTextureSize = 0;
  const textures = doc.getRoot().listTextures();
  for (const tex of textures) {
    const img = tex.getImage();
    if (!img) continue;
    if (!isRasterImage(img)) throw new GlbRefusedError('TEXTURE_FORMAT', 'An image of the model is not a JPEG, PNG or WebP file.');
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
    geometryDamaged: geometryDamaged(doc, draws.keys()),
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
 * A part hidden or flattened by a scale of 0 is sound, but the rotation cannot be read back from its matrix, which `flatten`
 * does. A scale too small to see keeps the matrix whole. (A node stored as such a matrix has lost its rotation already.)
 */
function keepRotations(doc: Document): void {
  for (const node of doc.getRoot().listNodes()) {
    const scale = node.getScale();
    if (!scale.includes(0)) continue;
    if (!node.getRotation().every(Number.isFinite)) node.setRotation([0, 0, 0, 1]);
    node.setScale(scale.map((side) => side || 1e-9) as typeof scale);
  }
}

/**
 * Normalise for the editor: flatten the node hierarchy, drop unused data, dedup
 * accessors, then translate so the model is centred on X/Z and rests on y = 0.
 * (Vendors never see coordinate systems — NFR-USE-02.)
 */
export async function normalizeGlb(doc: Document): Promise<Document> {
  ensureDefaultScene(doc);
  indexTriangles(doc, 500_000);
  keepRotations(doc);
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
  if (report.geometryDamaged) {
    // The other figures were measured on the same broken points, so they would only mislead.
    issues.push({ code: 'GEOMETRY_INVALID', message: 'The geometry of the model is damaged: a point has no valid position, or a triangle uses a point that is not in the file. Repair it and export it again.', params: {} });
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
