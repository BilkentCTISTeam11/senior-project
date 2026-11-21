import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import {
  ceilingAreaOutline,
  ceilingFrameOpenPolygon,
  ceilingFrameTransitionGeometry,
  chamferGeometry,
  fullSplitGeometry,
} from './ceilingAreas';
import { ceilingRingFaces, hasCeilingHoles } from './ceilingRings';
import { frameBands, frameProfileGeometry, hasFrameProfile, legacyFrameOf } from './frameProfile';
import { triangulate } from './extrude';
import { ensureCounterClockwise, pointInPolygon, polygonArea } from './polygon';
import { clipConvex } from './structureOpenings';

/** The room fields the ceiling surface depends on. */
export type CeilingRoomLike = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas'> &
  Partial<Pick<RoomDocument, 'ceilingFrame'>> &
  CeilingMembersField;

/**
 * CV2-23 C0b: the part of a ceiling member (a beam or duct under the slab) the height surface needs. Local and
 * type-level only: `RoomDocument` has no `ceilingMembers` yet (the schema arrives in C6a, which replaces this with
 * `Pick<RoomDocument, 'ceilingMembers'>`). `outline` is the plan outline in room coordinates, `drop` the metres the
 * member hangs below `ceilingHeight`.
 */
// TODO(C6a): CeilingMemberLike / CeilingMembersField / obstructionFaces are a temporary local shape (no schema type yet); replace with the scene-schema CeilingMember and clip member faces to the floor polygon.
export interface CeilingMemberLike {
  id: string;
  outline: readonly Vec2[];
  drop: number;
}

/** The optional member field every room type that feeds the ceiling surface must be able to carry. */
export interface CeilingMembersField {
  ceilingMembers?: readonly CeilingMemberLike[];
}

/**
 * LV-5e-m1b: a planar ceiling face lower than (or at the edge of) the main ceiling, in room
 * coordinates: counter-clockwise `outline` (x, z) with one height `y[i]` per vertex. All vertices are
 * coplanar. The main ceiling at `ceilingHeight` is implicit.
 */
export interface CeilingFace {
  outline: Vec2[];
  y: number[];
  source: 'AREA' | 'FRAME' | 'MEMBER';
  areaId?: string;
  /** Set on a `'MEMBER'` face: the id of the member it stands for. */
  memberId?: string;
  kind: 'FLAT' | 'SLOPE';
  /**
   * LV-8d: on a face of a frame with a profile, the band's entry index `k` (the key `frame:k`, ring `k - 1` to ring `k`). Absent on
   * every other face, legacy frames included.
   */
  ring?: number;
  /**
   * Set on the single face that stands for a frame with no open centre (the legacy rule lowers the
   * whole room). It is a height-field fact only: `extrudeRoom` draws no ring there and skips it.
   */
  wholeRoom?: boolean;
}

/**
 * The lowered ceiling faces: every dropped area (flat remainder and slope faces), then the frame ring.
 * Built from the SAME geometry helpers `extrudeRoom` uses, in the order it emits its meshes (and
 * `extrudeRoom` consumes this list for the ceiling tops), so faces and meshes cannot drift apart.
 *
 * - Area: valid CHAMFER, the flat remainder plus one inclined quad per free edge; valid FULL, one
 *   inclined face; otherwise (no transition or an invalid one) the legacy flat outline.
 * - Frame: the ring as one quad per wall between the room polygon and its open centre (the legacy
 *   per-wall quads, flat; FULL and CHAMFER inclined). An invalid transition falls back to the legacy
 *   flat ring; a frame with no open centre gives one `wholeRoom` face over the floor polygon.
 *   LV-8d: a frame with a profile gives one quad per wall per band (entry with `run > 0`), `ring` set, flat or inclined; a profile
 *   that is invalid or no longer fits falls back to the flat band of the total run at the max drop (no band when that has no effect).
 *
 * Memoised per room object (see `faceCache`).
 */
export function ceilingFaces(room: CeilingRoomLike): CeilingFace[] {
  const cached = faceCache.get(room);
  if (
    cached &&
    cached.floorPolygon === room.floorPolygon &&
    cached.areas === room.ceilingAreas &&
    cached.frame === room.ceilingFrame &&
    cached.height === room.ceilingHeight
  ) {
    return cached.faces;
  }
  const faces = buildCeilingFaces(room);
  faceCache.set(room, {
    floorPolygon: room.floorPolygon,
    areas: room.ceilingAreas,
    frame: room.ceilingFrame,
    height: room.ceilingHeight,
    faces,
  });
  return faces;
}

/**
 * One flat face per ceiling member (`source: 'MEMBER'`, `y = ceilingHeight - drop`). Returns `[]` when the room has no
 * members, which is every real room until the schema field lands (C6a). Hanging walls are not members (v1). The plan
 * outline is used as given (clipping it to the floor polygon comes with the schema step).
 */
export function obstructionFaces(room: CeilingRoomLike): CeilingFace[] {
  const members = room.ceilingMembers;
  if (!members?.length) return [];
  return members.map((m) => {
    const outline = ensureCounterClockwise(m.outline.map((p) => [p[0], p[1]] as Vec2));
    const y = room.ceilingHeight - m.drop;
    return { outline, y: outline.map(() => y), source: 'MEMBER', memberId: m.id, kind: 'FLAT' };
  });
}

/**
 * The HEIGHT surface: `ceilingFaces(room)` plus the member faces. `ceilingFaces` stays the mesh-only list. With no
 * members this returns the `ceilingFaces` array itself (same identity, nothing allocated).
 *
 * Memoised in a separate cache. The key is the identity of the `ceilingFaces(room)` result (which already tracks the
 * floor polygon, areas, frame and height), the `ceilingMembers` array, `ceilingHeight` and `floorPolygon`, so changing an
 * area while keeping the members never returns stale faces. The returned array must not be mutated.
 */
export function ceilingSurfaceFaces(room: CeilingRoomLike): CeilingFace[] {
  const base = ceilingFaces(room);
  const members = room.ceilingMembers;
  if (!members?.length) return base;
  const cached = surfaceCache.get(room);
  if (
    cached &&
    cached.base === base &&
    cached.members === members &&
    cached.height === room.ceilingHeight &&
    cached.floorPolygon === room.floorPolygon
  ) {
    return cached.faces;
  }
  const faces = [...base, ...obstructionFaces(room)];
  surfaceCache.set(room, {
    base,
    members,
    height: room.ceilingHeight,
    floorPolygon: room.floorPolygon,
    faces,
  });
  return faces;
}

const surfaceCache = new WeakMap<
  object,
  {
    base: CeilingFace[];
    members: NonNullable<CeilingRoomLike['ceilingMembers']>;
    height: number;
    floorPolygon: CeilingRoomLike['floorPolygon'];
    faces: CeilingFace[];
  }
>();

/**
 * Memo per room object. An entry is reused only while the room's `floorPolygon`, `ceilingAreas`,
 * `ceilingFrame` references and `ceilingHeight` are unchanged, so replacing any of them is safe. Room
 * documents are treated as immutable: mutating an area or the frame IN PLACE is not detected. The
 * returned array must not be mutated either.
 */
const faceCache = new WeakMap<
  object,
  {
    floorPolygon: CeilingRoomLike['floorPolygon'];
    areas: CeilingRoomLike['ceilingAreas'];
    frame: CeilingRoomLike['ceilingFrame'];
    height: number;
    faces: CeilingFace[];
  }
>();

function buildCeilingFaces(room: CeilingRoomLike): CeilingFace[] {
  const h = room.ceilingHeight;
  const poly = ensureCounterClockwise(room.floorPolygon);
  const faces: CeilingFace[] = [];
  for (const area of room.ceilingAreas ?? []) {
    const areaId = area.id;
    const droppedY = h - area.elevation;
    // LV-8b step 2: a ring (holes) is flat; its faces are the region triangles (see `ceilingRings.ts`).
    if (hasCeilingHoles(area)) {
      faces.push(...ceilingRingFaces(area, droppedY));
      continue;
    }
    const chamfer =
      area.transition?.kind === 'CHAMFER' ? chamferGeometry(poly, area, area.transition.run) : null;
    if (chamfer?.ok) {
      faces.push({
        outline: chamfer.flat,
        y: chamfer.flat.map(() => droppedY),
        source: 'AREA',
        areaId,
        kind: 'FLAT',
      });
      const n = chamfer.outline.length;
      chamfer.freeEdge.forEach((isFree, i) => {
        if (!isFree) return;
        const j = (i + 1) % n;
        faces.push({
          outline: [chamfer.outline[i]!, chamfer.outline[j]!, chamfer.flat[j]!, chamfer.flat[i]!],
          y: [h, h, droppedY, droppedY],
          source: 'AREA',
          areaId,
          kind: 'SLOPE',
        });
      });
      continue;
    }
    const full = area.transition?.kind === 'FULL' ? fullSplitGeometry(poly, area, h) : null;
    if (full?.ok) {
      faces.push({ outline: full.outline, y: full.ys, source: 'AREA', areaId, kind: 'SLOPE' });
      continue;
    }
    const outline = ensureCounterClockwise(ceilingAreaOutline(area));
    faces.push({
      outline,
      y: outline.map(() => droppedY),
      source: 'AREA',
      areaId,
      kind: 'FLAT',
    });
  }
  let frame = room.ceilingFrame;
  if (frame && hasFrameProfile(frame)) {
    const geo = frameProfileGeometry(poly, frame);
    if (geo.ok) {
      // LV-8d: one quad per wall per band, between ring k - 1 and ring k, at the heights of the two drops.
      const n = poly.length;
      for (const band of frameBands(geo)) {
        const yo = h - band.dropOuter;
        const yi = h - band.dropInner;
        for (let i = 0; i < n; i++) {
          faces.push({
            outline: [band.outer[i]!, band.outer[(i + 1) % n]!, band.inner[(i + 1) % n]!, band.inner[i]!],
            y: band.flat ? [yi, yi, yi, yi] : [yo, yo, yi, yi],
            source: 'FRAME',
            kind: band.flat ? 'FLAT' : 'SLOPE',
            ring: band.k,
          });
        }
      }
      return faces;
    }
    // LV-8d §10.9: no usable profile (a stored one that no longer fits): the legacy flat band, never a throw or an empty ceiling.
    frame = legacyFrameOf(frame) ?? undefined;
  }
  if (frame) {
    const exact = frame.transition ? ceilingFrameTransitionGeometry(poly, frame) : null;
    const open = exact?.ok ? exact.open : ceilingFrameOpenPolygon(poly, frame);
    if (!open) {
      // No open centre: the legacy rule lowers the whole room (see `ceilingElevationAt`).
      faces.push({
        outline: poly,
        y: poly.map(() => h - frame.elevation),
        source: 'FRAME',
        kind: 'FLAT',
        wholeRoom: true,
      });
    } else {
      const frameY = h - frame.elevation;
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % n]!;
        const c = open[(i + 1) % open.length]!;
        const d = open[i]!;
        if (exact?.ok && exact.kind === 'FULL') {
          faces.push({ outline: [a, b, c, d], y: [frameY, frameY, h, h], source: 'FRAME', kind: 'SLOPE' });
        } else if (exact?.ok && exact.mid) {
          const mc = exact.mid[(i + 1) % n]!;
          const md = exact.mid[i]!;
          faces.push({
            outline: [a, b, mc, md],
            y: [frameY, frameY, frameY, frameY],
            source: 'FRAME',
            kind: 'FLAT',
          });
          faces.push({ outline: [md, mc, c, d], y: [frameY, frameY, h, h], source: 'FRAME', kind: 'SLOPE' });
        } else {
          faces.push({
            outline: [a, b, c, d],
            y: [frameY, frameY, frameY, frameY],
            source: 'FRAME',
            kind: 'FLAT',
          });
        }
      }
    }
  }
  return faces;
}

/** The face's height at (x, z): its constant value, or its plane through the best-conditioned triangle. */
export function faceHeightAt(face: CeilingFace, x: number, z: number): number {
  const { outline: o, y } = face;
  if (y.every((v) => Math.abs(v - y[0]!) < 1e-12)) return y[0]!;
  // Plane through the vertex triple with the largest plan area (robust against collinear starts).
  let best = -1;
  let bi = 0;
  let bj = 1;
  let bk = 2;
  for (let i = 0; i < o.length; i++)
    for (let j = i + 1; j < o.length; j++)
      for (let k = j + 1; k < o.length; k++) {
        const area = Math.abs(
          (o[j]![0] - o[i]![0]) * (o[k]![1] - o[i]![1]) - (o[k]![0] - o[i]![0]) * (o[j]![1] - o[i]![1]),
        );
        if (area > best) {
          best = area;
          bi = i;
          bj = j;
          bk = k;
        }
      }
  const [x0, z0] = o[bi]!;
  const ux = o[bj]![0] - x0;
  const uz = o[bj]![1] - z0;
  const vx = o[bk]![0] - x0;
  const vz = o[bk]![1] - z0;
  const du = y[bj]! - y[bi]!;
  const dv = y[bk]! - y[bi]!;
  const det = ux * vz - uz * vx;
  if (Math.abs(det) < 1e-12) return y[0]!;
  const gx = (du * vz - dv * uz) / det;
  const gz = (dv * ux - du * vx) / det;
  return y[bi]! + gx * (x - x0) + gz * (z - z0);
}

/** True if (x, z) lies in the face, boundary included (`pointInPolygon` is boundary-inclusive). */
export function faceContains(face: CeilingFace, x: number, z: number): boolean {
  return pointInPolygon([x, z], face.outline);
}

/**
 * The lowest ceiling at (x, z) over the faces containing it, or `undefined` when no face does.
 * Boundaries are inclusive; adjacent faces agree on a shared boundary, so the minimum is the real height.
 */
export function minFaceHeightAt(faces: readonly CeilingFace[], x: number, z: number): number | undefined {
  let best: number | undefined;
  for (const face of faces) {
    if (!faceContains(face, x, z)) continue;
    const v = faceHeightAt(face, x, z);
    if (best === undefined || v < best) best = v;
  }
  return best;
}

/** One piece (a convex polygon of positive area) of a face inside the footprint. */
export interface FaceClip {
  face: CeilingFace;
  polygon: Vec2[];
}

/** Triangulation per face object (see `clipFacesToFootprint`). */
const triangulationCache = new WeakMap<CeilingFace, ReturnType<typeof triangulate>>();

/**
 * Each face clipped against a convex footprint. A face may be concave (a legacy polygon or a split
 * region), so it is triangulated first and every triangle clipped separately. Pieces with no positive
 * area (a face that only touches the footprint's edge) are dropped.
 */
export function clipFacesToFootprint(faces: readonly CeilingFace[], corners: readonly Vec2[]): FaceClip[] {
  if (corners.length < 3) return [];
  const footprint = ensureCounterClockwise(corners);
  const out: FaceClip[] = [];
  for (const face of faces) {
    // Faces are memoised per room (`ceilingFaces`), so their triangulation is too (a face's outline is never mutated).
    let tris = triangulationCache.get(face);
    if (!tris) triangulationCache.set(face, (tris = triangulate(face.outline)));
    for (let t = 0; t < tris.length; t += 3) {
      const tri = [face.outline[tris[t]!]!, face.outline[tris[t + 1]!]!, face.outline[tris[t + 2]!]!];
      const clipped = clipConvex(ensureCounterClockwise(tri), footprint);
      if (clipped.length >= 3 && polygonArea(clipped) > 1e-9) out.push({ face, polygon: clipped });
    }
  }
  return out;
}

/**
 * The lowest ceiling over a convex footprint: for each face, the face clipped to the footprint and the
 * face's own plane evaluated at the clip vertices; the minimum of those, or `ceilingHeight` when the
 * footprint touches no face. Never samples a face boundary to choose a side, so a riser's discontinuity
 * cannot pick the wrong one, and a kink between a slope and its flat remainder inside the footprint is
 * not missed.
 *
 * A face that only touches the footprint (flush against a step) still counts, at the contact points:
 * footprint corners and centre inside or on a face, and face vertices inside or on the footprint. This
 * keeps the legacy inclusive behaviour without a cliff at a tiny overlap area.
 */
export function minCeilingOverFootprint(room: CeilingRoomLike, corners: readonly Vec2[]): number {
  let min = room.ceilingHeight;
  if (corners.length < 3) return min;
  const faces = ceilingSurfaceFaces(room);
  for (const { face, polygon } of clipFacesToFootprint(faces, corners)) {
    for (const [x, z] of polygon) min = Math.min(min, faceHeightAt(face, x, z));
  }
  const footprint = ensureCounterClockwise(corners);
  const centre: Vec2 = [
    footprint.reduce((s, p) => s + p[0], 0) / footprint.length,
    footprint.reduce((s, p) => s + p[1], 0) / footprint.length,
  ];
  for (const face of faces) {
    for (const [x, z] of [...footprint, centre]) {
      if (faceContains(face, x, z)) min = Math.min(min, faceHeightAt(face, x, z));
    }
    face.outline.forEach(([x, z], i) => {
      if (pointInPolygon([x, z], footprint)) min = Math.min(min, face.y[i]!);
    });
  }
  return min;
}
