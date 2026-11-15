import { type RoomDocument } from '@keyif/scene-schema';
import { cachedTriangles, overlapPieces } from './areaRegion';
import { ceilingFaces, faceHeightAt, type CeilingFace, type CeilingRoomLike } from './ceilingSurface';

/**
 * LV-8a §4: the slope rule for two dropped-ceiling areas. The ceiling surface is the minimum over face planes, so two
 * faces may overlap freely as long as one is nowhere more than `tolerance` (1 cm) above the other over the whole
 * overlap (a slope under a flat one, a flat inside a slope's lower part, a slope next to a slope, coplanar flats).
 * They are refused when they CROSS: each is more than `tolerance` above the other somewhere.
 *
 * `ceilingFacePairCrossing(facesA, facesB)` is the shared core (ceilingSurface can call it later): the faces of each side
 * are triangulated (cached per face object), every triangle pair is clipped to convex pieces of positive area, and both
 * planes are evaluated at the clip vertices (planes are linear, so the vertices carry the extremes).
 */
export const CEILING_CROSSING_TOLERANCE = 0.01;

export function ceilingFacePairCrossing(
  facesA: readonly CeilingFace[],
  facesB: readonly CeilingFace[],
  tolerance = CEILING_CROSSING_TOLERANCE,
): boolean {
  let aAbove = false; // A's underside is more than `tolerance` above B's somewhere
  let bAbove = false;
  for (const fa of facesA) {
    const ta = cachedTriangles(fa, () => ({ outline: fa.outline, holes: [] }));
    for (const fb of facesB) {
      const tb = cachedTriangles(fb, () => ({ outline: fb.outline, holes: [] }));
      for (const piece of overlapPieces(ta, tb)) {
        for (const [x, z] of piece) {
          const d = faceHeightAt(fa, x, z) - faceHeightAt(fb, x, z);
          if (d > tolerance) aAbove = true;
          else if (d < -tolerance) bAbove = true;
        }
        if (aAbove && bAbove) return true;
      }
    }
  }
  return false;
}

export interface CeilingAreaPairIssue {
  code: 'CEILING_OVERLAP_CROSSING';
  message: string;
  areaId: string;
  otherAreaId: string;
}

const box = (faces: readonly CeilingFace[]) => {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const f of faces) {
    for (const [x, z] of f.outline) {
      if (x < minX) minX = x;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (z > maxZ) maxZ = z;
    }
  }
  return { minX, minZ, maxX, maxZ };
};

/**
 * Every pair of AREAS (frame faces are not paired: LV-5e behaviour stays) whose bounding boxes overlap and where at least
 * one has a `transition`, checked with `ceilingFacePairCrossing`. The faces come from `ceilingFaces(room)` (memoised per
 * room object), grouped by `areaId`.
 */
export function ceilingAreaPairIssues(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas'> & CeilingRoomLike,
): CeilingAreaPairIssue[] {
  const issues: CeilingAreaPairIssue[] = [];
  const byArea = new Map<string, CeilingFace[]>();
  for (const f of ceilingFaces(room)) {
    if (f.source !== 'AREA' || f.areaId === undefined) continue;
    const list = byArea.get(f.areaId);
    if (list) list.push(f);
    else byArea.set(f.areaId, [f]);
  }
  const areas = room.ceilingAreas;
  const boxes = areas.map((a) => box(byArea.get(a.id) ?? []));
  for (let i = 0; i < areas.length; i++) {
    for (let j = i + 1; j < areas.length; j++) {
      const a = areas[i]!;
      const b = areas[j]!;
      if (!a.transition && !b.transition) continue;
      const bi = boxes[i]!;
      const bj = boxes[j]!;
      if (bi.minX >= bj.maxX || bj.minX >= bi.maxX || bi.minZ >= bj.maxZ || bj.minZ >= bi.maxZ) continue;
      if (ceilingFacePairCrossing(byArea.get(a.id) ?? [], byArea.get(b.id) ?? [])) {
        issues.push({
          code: 'CEILING_OVERLAP_CROSSING',
          message: 'Two dropped ceiling areas cross each other: neither stays below the other.',
          areaId: a.id,
          otherAreaId: b.id,
        });
      }
    }
  }
  return issues;
}
