import { BufferAttribute, BufferGeometry } from 'three';
import type { BuildingMeshData, BuildingMeshes, UnitFaceRange } from '@keyif/scene-engine';

/**
 * P3-8a Rev 3 R3-6: the engine's merged level meshes as three.js geometry. Each level is at most THREE draws: the units mesh (vertex
 * colour by unit kind, one triangle range per unit for picking), the slab and the edge lines. The geometries are built once per
 * massing, share the engine's typed arrays, and a selection only rewrites the colours of one unit's vertices in place.
 */
export interface LevelGeometry {
  levelId: string;
  /** Triangle ranges of `units`, one per prism (`unitAtFace` maps a `faceIndex` through them). */
  ranges: readonly UnitFaceRange[];
  units: BufferGeometry | null;
  slab: BufferGeometry | null;
  edges: BufferGeometry | null;
}

/** The selected unit's colour: the dollhouse's selection amber, mixed in so the prism keeps its shading. */
export const HIGHLIGHT_RGB: readonly [number, number, number] = [0.878, 0.659, 0.416];
const HIGHLIGHT_MIX = 0.75;

function meshGeometry(m: BuildingMeshData, colors?: Float32Array): BufferGeometry | null {
  if (m.indices.length === 0) return null;
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new BufferAttribute(m.normals, 3));
  if (colors) g.setAttribute('color', new BufferAttribute(colors, 3));
  g.setIndex(new BufferAttribute(m.indices, 1));
  return g;
}

/** One entry per building level, bottom to top, aligned with `meshes.levels`; a part with nothing to draw is null (no draw call, nothing to pick). */
export function levelGeometries(meshes: BuildingMeshes): LevelGeometry[] {
  return meshes.levels.map((level) => {
    let edges: BufferGeometry | null = null;
    if (level.edges.length > 0) {
      edges = new BufferGeometry();
      edges.setAttribute('position', new BufferAttribute(level.edges, 3));
    }
    return { levelId: level.levelId, ranges: level.ranges, units: meshGeometry(level.units, level.units.colors), slab: meshGeometry(level.slab), edges };
  });
}

export function disposeLevelGeometries(levels: readonly LevelGeometry[]): void {
  for (const l of levels) {
    l.units?.dispose();
    l.slab?.dispose();
    l.edges?.dispose();
  }
}

/**
 * The vertex block `[from, to)` of one triangle range. The engine appends each prism's vertices contiguously and a prism's triangles
 * only index its own vertices, so the block is the min and max index over the range. Null for an empty range.
 */
export function unitVertexSpan(indices: ArrayLike<number>, range: Pick<UnitFaceRange, 'triStart' | 'triCount'>): [number, number] | null {
  if (!(range.triCount > 0)) return null;
  let lo = Infinity, hi = -Infinity;
  for (let i = range.triStart * 3; i < (range.triStart + range.triCount) * 3; i++) {
    const v = indices[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return Number.isFinite(lo) ? [lo, hi + 1] : null;
}

/**
 * Tints every prism of `homeId` on this level by rewriting its vertex colours in place (no new geometry, no new buffer) and returns the
 * function that puts the original colours back; null when the unit has no prism here (nothing changes). The attribute is marked for
 * upload; the caller asks for a new frame.
 */
export function tintUnit(geometry: BufferGeometry, ranges: readonly UnitFaceRange[], homeId: string, tint: readonly [number, number, number] = HIGHLIGHT_RGB): (() => void) | null {
  const color = geometry.getAttribute('color') as BufferAttribute | undefined;
  const index = geometry.getIndex();
  if (!color || !index) return null;
  const saved: { from: number; rgb: Float32Array }[] = [];
  const a = color.array as Float32Array;
  for (const r of ranges) {
    if (r.homeId !== homeId) continue;
    const span = unitVertexSpan(index.array as ArrayLike<number>, r);
    if (!span) continue;
    saved.push({ from: span[0], rgb: a.slice(span[0] * 3, span[1] * 3) });
    for (let v = span[0]; v < span[1]; v++) {
      for (let c = 0; c < 3; c++) a[v * 3 + c] = a[v * 3 + c]! * (1 - HIGHLIGHT_MIX) + tint[c]! * HIGHLIGHT_MIX;
    }
  }
  if (saved.length === 0) return null;
  color.needsUpdate = true;
  return () => {
    for (const s of saved) a.set(s.rgb, s.from * 3);
    color.needsUpdate = true;
  };
}
