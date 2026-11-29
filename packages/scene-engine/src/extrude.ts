/**
 * FR-ROOM-04: floor polygon + ceiling height → watertight floor / wall / ceiling geometry.
 * Output is renderer-agnostic (positions/normals/uvs/indices) so three.js, RealityKit or a
 * server-side check can consume it (NFR-MNT-01).
 */
import {
  DEFAULT_BASEBOARD_THICKNESS,
  type CeilingFrame,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type StructureOpening,
  type Vec2,
} from '@keyif/scene-schema';
export {
  BASEBOARD_THICKNESS_MAX,
  BASEBOARD_THICKNESS_MIN,
  DEFAULT_BASEBOARD_THICKNESS,
} from '@keyif/scene-schema';
import {
  ceilingAreaOutline,
  ceilingFrameOpenPolygon,
  ceilingFrameTransitionGeometry,
  fullSplitGeometry,
  chamferGeometry,
  freeEdgeIntervals,
  droppedCeilingWallCaps,
  areaSlabThickness,
} from './ceilingAreas';
import { ceilingFaces, type CeilingFace } from './ceilingSurface';
import { frameBands, frameLipDrop, frameProfileGeometry, frameRisers, hasFrameProfile, legacyFrameOf } from './frameProfile';
import { ceilingAreaRegion, hasCeilingHoles } from './ceilingRings';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise, pointInPolygon, signedArea, wallsOf } from './polygon';
import { wallShellOf } from './wallThickness';
import { raisedOutline, raisedHoles } from './raisedAreas';
import { regionTriangles } from './areaRegion';
import { raisedRiserSegments, raisedWallCapSegments } from './floorProfile';
import { type WallCapQuad } from './wallCoincidence';
import { isHangingWall, structureBottom, structureCorners } from './structures';
import { clipConvex } from './structureOpenings';

/**
 * LV-8d: a frame top mesh. With a frame profile `ring` is the band's entry index `k` (the key `frame:k`): a recess hole on
 * `frame:k` replaces only that band's top. Legacy frames carry no `ring` key at all.
 */
export type FrameTopMesh = MeshData & { ring?: number };

/** Fixed wall body thickness in metres. It grows outwards from the authored room polygon. */
export const WALL_THICKNESS = 0.1;

/**
 * Roof slab thickness in metres. Task 14 made it thinner than the walls, and that thin cap read
 * as a step that made the ceiling look lower. 54-A: it is a box as thick as the floor slab,
 * with its outer sides in the wall's colour. Recessed spots (54-B) sink into this depth.
 */
export const CEILING_EDGE_THICKNESS = WALL_THICKNESS;

/**
 * How far the ceiling frame's outer "lip" riser sits inset from the room's own wall line (task 15
 * follow-up, second redesign): the wall's own inner face already spans this exact height range, so
 * a riser drawn directly on the wall line would be coincident with it — invisible at best, z-fighting
 * flicker at worst. A hair's-width inset gives the border its own clearly solid, boxed edge (matching
 * how a positioned dropped-ceiling area's riser reads) without duplicating the wall's own surface.
 */
export const CEILING_FRAME_LIP_INSET = 0.02;

export interface MeshData {
  positions: Float32Array; // xyz triples
  normals: Float32Array;
  uvs: Float32Array; // uv pairs, metres (tile textures at 1 m)
  indices: Uint32Array;
  /** CV3-09r-3: baked ambient occlusion per vertex, 0.55..1 (absent = 1 everywhere); only carcass meshes built with `ao` carry it. */
  ao?: Float32Array;
  /**
   * CV3-09r-2: per vertex `[u, v, width, height]` in metres: the vertex's position inside its flat face and that face's extent, so the
   * shader can tell the distance to the nearest face edge (absent = no edge band). Only carcass and front meshes built with `edge` carry it.
   */
  edge?: Float32Array;
}

export interface WallMesh extends MeshData {
  wallIndex: number;
  length: number;
  /** Exterior vertical face. */
  outer: MeshData;
  /** Horizontal top face joining the inner and outer wall faces. */
  cap: MeshData;
  /**
   * The wall body's cross-section at its start and end, on the mitre plane it shares with its
   * neighbour. Faces outward along the wall (away from the body), so it is hidden inside a
   * neighbouring wall and becomes the solid end of the wall once that neighbour fades away.
   */
  startCap: MeshData;
  endCap: MeshData;
  /**
   * The jamb faces inside each of this wall's openings (the wall's own cut edge, from the inner
   * face to the outer one) — empty when the wall has no openings.
   */
  reveals: MeshData;
  /**
   * LV-8f-2: the back of each blind niche (`ExtrudeOptions.niches`) on this wall, at the niche's depth, facing into the room. Separate so the
   * caller can paint it in the niche's own finish. Absent when the wall has no niche (the legacy output is unchanged).
   */
  nicheBacks?: readonly { zoneId: string; mesh: MeshData }[];
}

/** One wall's own piece of the roof slab (task 44) — see `RoomGeometry.roofBands`. */
export interface RoofBand {
  wallIndex: number;
  mesh: MeshData;
}

/**
 * 54-A: a wall's piece of the roof slab. `mesh` is its top and its inner cut edge, in the
 * ceiling's colour. `side` is the outer edge and both end faces, which continue the wall's outer
 * face up and take the wall's colour, like the floor slab (51-A).
 */
export interface RoofSlabBand extends RoofBand {
  side: MeshData;
}

/**
 * One wall's piece of the floor slab (task 45). `mesh` is its top and bottom, in the floor's colour.
 * `side` is the outer edge and both end faces, which continue the wall's own outer face below
 * it and take the wall's colour (51-A).
 */
export interface FloorBand extends RoofBand {
  side: MeshData;
}

/**
 * The block of wall body at a convex corner of the room, outside the two inner faces. It is kept apart
 * from the walls so it can go with whichever neighbour fades: if it stayed attached to one wall, that
 * wall would keep a diagonal stub sticking out past the fading wall's inner plane. Split along the
 * mitre plane in two halves so each half keeps its own wall's colour.
 */
export interface CornerMesh {
  /** Polygon vertex the block sits on (the start of `nextWall`). */
  vertexIndex: number;
  prevWall: number;
  nextWall: number;
  /** Half that continues the previous wall (its outer plane, its colour). */
  prev: MeshData;
  /** Half that continues the next wall. */
  next: MeshData;
  /**
   * The roof slab's top and underside over this block (task 44), the corner of the slab rim (61-G:
   * a closed piece that fades with the block). Its outer edges are `roofPrevSide`/`roofNextSide` (54-A).
   */
  roof: MeshData;
  /** 54-A: the roof slab's two outer edges over this block, in each wall's colour (as below). */
  roofPrevSide: MeshData;
  roofNextSide: MeshData;
  /** The floor slab under this block (task 45): its top and bottom. */
  floor: MeshData;
  /**
   * 51-A: the slab's two outer edges under this block. Like `prev`/`next`, each continues its
   * own wall's outer plane and takes that wall's colour.
   */
  floorPrevSide: MeshData;
  floorNextSide: MeshData;
}

export interface StructureMesh {
  id: string;
  sides: MeshData;
  top: MeshData;
}

export interface RoomGeometry {
  floor: MeshData;
  /**
   * Underside of the floor slab (task 14), `wallThickness` below `floor`, same footprint. Visible
   * only in dollhouse view.
   */
  floorBottom: MeshData;
  /** Vertical strip around the floor slab's perimeter, from `floor` down to `floorBottom`. */
  floorEdge: MeshData;
  /**
   * Task 45: the floor slab under each wall body (top, bottom, outer edge, both end faces), so the
   * slab reaches the wall's outer face like the roof does instead of stopping 10 cm short under it.
   * `CornerMesh.floor` fills each convex corner. Fades with its wall, like `roofBands` (61-G).
   */
  floorBands: FloorBand[];
  ceiling: MeshData;
  /**
   * The ceiling slab (task 14) is `CEILING_EDGE_THICKNESS` thick and reaches the wall body's outer
   * line. What is drawn of it is a rim, `h`..`h + CEILING_EDGE_THICKNESS`, over the wall bodies and
   * convex corners (`roofBands` + `CornerMesh.roof*`). 61-G (owner, reverses 57-C): like the floor
   * slab, each piece is a closed box and fades with its wall / corner block; the part over the room
   * itself stays cut away so the interior is visible.
   * - `ceilingTop`: the part over the room itself (`floorPolygon`), plus a thin face along each
   *   inner wall line. Not drawn: only a sun-shadow stand-in (the sealed room's roof).
   * - `roofBands`: per wall, the rim over the wall body — top, underside, the face toward the room
   *   (the slab's cut, ceiling colour), and in `side` the outer edge and both end faces (wall colour).
   * - `CornerMesh.roof`: per convex corner, the rim's top and underside over the corner block, with
   *   its two outer edges `roofPrevSide`/`roofNextSide`. Reflex corners need no piece: the bands meet
   *   there.
   * Together the tops cover the outer polygon exactly; the rim tops alone cover the outer polygon
   * minus the room.
   */
  ceilingTop: MeshData;
  /**
   * 61-G: the slab's 10 cm edge along each inner wall line (`h`..`h + CEILING_EDGE_THICKNESS`,
   * facing outward, away from the room) — the ceiling's counterpart of `floorEdge`. Drawn with the
   * ceiling plane's fade, so over a faded wall the ceiling reads as one slab at one height.
   */
  ceilingEdge: MeshData;
  roofBands: RoofSlabBand[];
  walls: WallMesh[];
  /** One block per convex corner; concave corners stay mitred inside the two walls. */
  corners: CornerMesh[];
  raisedTops: MeshData[];
  raisedRisers: MeshData[];
  /**
   * LV-8c: vertical faces (floor to the platform's elevation, facing into the room) on the wall-covered intervals of each
   * raised area's outline, where `raisedRisers` deliberately draws nothing. They lie on the wall's inner face, so draw them
   * with a polygon offset and never pick them. A separate array: `raisedRisers` keeps its omitted-interval semantics.
   */
  raisedWallCaps: MeshData[];
  /**
   * Dropped-ceiling area (task 15) — symmetric to `raisedTops`: the lowered flat underside of the
   * dropped area (drawn with the ceiling material, faces down like `ceiling`).
   */
  droppedCeilingTops: MeshData[];
  /** Symmetric to `raisedRisers`: the dropped area's vertical sides, omitted where they meet a wall. */
  droppedCeilingRisers: MeshData[];
  /**
   * LV-8c: the closing faces of a dropped ceiling area at the walls (vertical step, CHAMFER trapezoid, FULL split end),
   * facing into the room, on the wall's inner face. A separate array: `droppedCeilingRisers` is unchanged. The ceiling
   * frame needs none (its lip riser already spans the perimeter).
   */
  droppedCeilingWallCaps: MeshData[];
  /**
   * Whole-room ceiling frame (task 15 follow-up, "asma tavan"): the border ring's top surface, tiled
   * as one quad per wall between the room's own `floorPolygon` and its inward-offset open centre —
   * unlike `droppedCeilingTops` this always spans every wall, so it needs no per-wall touching-omission.
   */
  ceilingFrameTops: FrameTopMesh[];
  /** The frame's open-centre edge, facing inward — its outer edge needs no riser, since it always
   * coincides with a room wall, which already provides that vertical surface up to the full height. */
  ceilingFrameRisers: MeshData[];
  /**
   * LV-8d-3: the TOP faces of thin slabs (a cloud area, a cove lip), at soffit + thickness, facing up, ceiling material, never picked.
   * Empty unless some area or the frame profile carries a valid `thickness`. Never part of `droppedCeilingTops` / `ceilingFrameTops`
   * (their index is the plane key of a recess hole) nor of `ceilingFaces` (heights). The slab's fascia are `riserMesh` entries of
   * `droppedCeilingRisers` / `ceilingFrameRisers`, `thickness` high.
   */
  slabTops: MeshData[];
  /**
   * Columns and interior walls (task 40), one entry per `room.structures` item in the same order:
   * the floor-to-ceiling side faces (UVs in metres, like the walls) and the top face at ceiling
   * height, which only shows once the ceiling is hidden (top-down / dollhouse).
   */
  structures: StructureMesh[];
  /** Metres. */
  area: number;
  perimeter: number;
}

/** Ear-clipping triangulation for a simple polygon (CCW). Returns index triples into `poly`. */
export function triangulate(poly: readonly Vec2[]): number[] {
  const n = poly.length;
  if (n < 3) return [];
  const idx = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  const cross = (a: Vec2, b: Vec2, c: Vec2) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) =>
    cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10_000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length]!;
      const i1 = idx[i]!;
      const i2 = idx[(i + 1) % idx.length]!;
      const a = poly[i0]!,
        b = poly[i1]!,
        c = poly[i2]!;
      if (cross(a, b, c) <= 1e-9) continue; // reflex vertex
      let ear = true;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (inside(poly[j]!, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      out.push(i0, i1, i2);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate input; return what we have
  }
  if (idx.length === 3) out.push(idx[0]!, idx[1]!, idx[2]!);
  return out;
}

type V3 = [number, number, number];
const subV3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crossV3 = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dotV3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * A planar quad a→b→c→d, wound so triangle (a,b,c) faces `normal` — the same "pick the winding
 * that matches the declared normal" trick as `crossSection`/`wedge` below, generalised to any quad
 * so wall faces can be built as several partial quads (around door/window cut-outs) instead of one.
 * CV3-02a: shared with the carcass `boxMesh`.
 */
export function facingQuad(
  corners: readonly [V3, V3, V3, V3],
  normal: V3,
  uvs: readonly [Vec2, Vec2, Vec2, Vec2],
): MeshData {
  const positions = new Float32Array(12);
  corners.forEach((c, i) => positions.set(c, i * 3));
  const normals = new Float32Array(12);
  for (let i = 0; i < 4; i++) normals.set(normal, i * 3);
  const uvArray = new Float32Array(8);
  uvs.forEach((uv, i) => uvArray.set(uv, i * 2));
  const geometricNormal = crossV3(subV3(corners[1], corners[0]), subV3(corners[2], corners[0]));
  const forward = dotV3(geometricNormal, normal) >= 0;
  return {
    positions,
    normals,
    uvs: uvArray,
    indices: new Uint32Array(forward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]),
  };
}

/** Concatenates same-shaped mesh parts into one, offsetting each part's indices past the last (CV3-02a: exported). */
export function mergeMeshData(parts: readonly MeshData[]): MeshData {
  const vertexCount = parts.reduce((sum, p) => sum + p.positions.length / 3, 0);
  const indexCount = parts.reduce((sum, p) => sum + p.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(indexCount);
  const ao = parts.some((p) => p.ao) ? new Float32Array(vertexCount).fill(1) : undefined;
  const edge = parts.some((p) => p.edge) ? new Float32Array(vertexCount * 4) : undefined;
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const part of parts) {
    if (ao && part.ao) ao.set(part.ao, vertexOffset);
    if (edge && part.edge) edge.set(part.edge, vertexOffset * 4);
    positions.set(part.positions, vertexOffset * 3);
    normals.set(part.normals, vertexOffset * 3);
    uvs.set(part.uvs, vertexOffset * 2);
    for (let i = 0; i < part.indices.length; i++) {
      indices[indexOffset + i] = part.indices[i]! + vertexOffset;
    }
    vertexOffset += part.positions.length / 3;
    indexOffset += part.indices.length;
  }
  const merged: MeshData = { positions, normals, uvs, indices };
  if (ao) merged.ao = ao;
  if (edge) merged.edge = edge;
  return merged;
}

const EMPTY_MESH: MeshData = {
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  uvs: new Float32Array(0),
  indices: new Uint32Array(0),
};

function planeMesh(poly: readonly Vec2[], y: number, up: boolean): MeshData {
  const tris = triangulate(poly);
  const positions = new Float32Array(poly.length * 3);
  const normals = new Float32Array(poly.length * 3);
  const uvs = new Float32Array(poly.length * 2);
  poly.forEach(([x, z], i) => {
    positions.set([x, y, z], i * 3);
    normals.set([0, up ? 1 : -1, 0], i * 3);
    uvs.set([x, z], i * 2);
  });
  // Floor faces up (+Y): with CCW-in-(x,z) winding the triangle normal points −Y, so flip for the floor.
  const indices = new Uint32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    if (up) indices.set([tris[i]!, tris[i + 2]!, tris[i + 1]!], i);
    else indices.set([tris[i]!, tris[i + 1]!, tris[i + 2]!], i);
  }
  return { positions, normals, uvs, indices };
}

/**
 * LV-8a: `planeMesh` for an outline with holes (a ring platform). The vertices are the outline then each hole; the
 * triangles come from earcut with hole indices (the bridge cut is internal, triangulation only, never stored). `holes`
 * are the clockwise copies of `raisedHoles`. With no hole this is not used (`planeMesh` keeps its exact output).
 */
export function planeMeshWithHoles(poly: readonly Vec2[], holes: readonly (readonly Vec2[])[], y: number, up: boolean): MeshData {
  const pts: Vec2[] = [...poly, ...holes.flat()];
  const tris = regionTriangles({ outline: [...poly], holes: holes.map((h) => [...h]) });
  const positions = new Float32Array(pts.length * 3);
  const normals = new Float32Array(pts.length * 3);
  const uvs = new Float32Array(pts.length * 2);
  pts.forEach(([x, z], i) => {
    positions.set([x, y, z], i * 3);
    normals.set([0, up ? 1 : -1, 0], i * 3);
    uvs.set([x, z], i * 2);
  });
  const index = new Map<Vec2, number>();
  pts.forEach((p, i) => index.set(p, i));
  const indices = new Uint32Array(tris.length * 3);
  tris.forEach((t, k) => {
    const [a, b, c] = t.map((p) => index.get(p)!) as [number, number, number];
    // `regionTriangles` returns counter-clockwise triangles; `planeMesh` flips them for an upward face.
    if (up) indices.set([a, c, b], k * 3);
    else indices.set([a, b, c], k * 3);
  });
  return { positions, normals, uvs, indices };
}

/**
 * LV-5e: a planar polygon at per-vertex heights `ys` (counter-clockwise in plan), e.g. an inclined
 * ceiling face. One normal for the whole face, from its plane, pointing down (into the room, seen from
 * below). Triangle winding matches `planeMesh(..., false)`. UVs are plan [x, z].
 */
export function polygonMesh(outline: readonly Vec2[], ys: readonly number[]): MeshData {
  const tris = triangulate(outline);
  const n = outline.length;
  // Newell's method on the 3D polygon.
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const [x1, z1] = outline[i]!;
    const [x2, z2] = outline[(i + 1) % n]!;
    const y1 = ys[i]!;
    const y2 = ys[(i + 1) % n]!;
    nx += (y1 - y2) * (z1 + z2);
    ny += (z1 - z2) * (x1 + x2);
    nz += (x1 - x2) * (y1 + y2);
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  const sign = ny > 0 ? -1 : 1; // always face down
  const normal = [(nx / len) * sign, (ny / len) * sign, (nz / len) * sign];
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  outline.forEach(([x, z], i) => {
    positions.set([x, ys[i]!, z], i * 3);
    normals.set(normal, i * 3);
    uvs.set([x, z], i * 2);
  });
  return { positions, normals, uvs, indices: Uint32Array.from(tris) };
}

/**
 * P3-3f: a part of one wall that a shared body replaces (the home views draw the wall between two scanned rooms once). `u` runs
 * along the wall from its start vertex, `y` is metres above the room's floor. Over the interval the wall's OUTER face, its cap
 * (when the interval reaches the top) and the reveals of openings inside it are left out; the inner face stays, so the room keeps
 * its own finish. The room editor never passes it.
 */
export interface WallSkip {
  wallIndex: number;
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

/** LV-8f-2: a blind recess in a wall's inner face, in the wall frame (u along from the start vertex, y height above the floor). */
export interface WallNiche {
  zoneId: string;
  wallIndex: number;
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  /** Metres into the wall body (the design layer caps it, `nicheMax`). */
  depth: number;
}

export interface ExtrudeOptions {
  /** Off (absent or empty): the legacy geometry, byte for byte. */
  skipWallIntervals?: readonly WallSkip[];
  /**
   * LV-8f-2: blind niches (the design layer's `WALL_ZONE.niche`). Each one leaves a hole in the inner face, adds four reveal faces of its depth to
   * `reveals` and a back face to `nicheBacks`; the outer face and the wall's body are untouched. Absent or empty: the legacy geometry, byte for byte.
   */
  niches?: readonly WallNiche[];
  /**
   * LV-8k: the body thickness (metres) of every edge of `room.floorPolygon`, in the stored edge order (one `wallThicknessesOf(room)`). The wall
   * bodies, caps, corner blocks and reveals then use each wall's own thickness (`wallOuterPolygon`); the slab depth stays the scalar
   * `wallThickness` parameter. Absent, of another length, not finite, all equal to the scalar, or an outline that is not simple: the uniform
   * shell, byte for byte. The editor's `RoomShell` passes it (flag `VITE_WALL_THICKNESS`); the home views never do.
   */
  wallThicknesses?: readonly number[];
}

/**
 * Extrudes the room. The authored polygon is the inner face of a fixed-thickness wall body, and
 * each wall's inner/outer faces are cut open at its doors and windows (`room.openings`) — a real
 * opening is a hole through the wall, not a solid panel with a door/window drawn in front of it.
 */
export function extrudeRoom(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'> &
    Partial<
      Pick<
        RoomDocument,
        'raisedAreas' | 'ceilingAreas' | 'ceilingFrame' | 'openings' | 'structures' | 'structureOpenings'
      >
    >,
  wallThickness = WALL_THICKNESS,
  options: ExtrudeOptions = {},
): RoomGeometry {
  const poly = ensureCounterClockwise(room.floorPolygon);
  const h = room.ceilingHeight;
  const roofY = h + CEILING_EDGE_THICKNESS;
  const outerPolygon = offsetPolygon(poly, wallThickness);
  const wallList = wallsOf(poly);
  const count = wallList.length;
  // LV-8k: null = the uniform shell below, exactly as before.
  const perWall = wallShellOf(room.floorPolygon, options.wallThicknesses, wallThickness);
  const thicknessOfWall = (index: number): number => (perWall ? perWall.thicknesses[index]! : wallThickness);
  const orientation = signedArea(poly) >= 0 ? 1 : -1;
  // A vertex is convex when the boundary turns the same way as the polygon winds.
  const convex = wallList.map((after, v) => {
    const before = wallList[(v - 1 + count) % count]!;
    return (before.dir[0] * after.dir[1] - before.dir[1] * after.dir[0]) * orientation > 1e-9;
  });
  const outwardOf = (w: { inwardNormal: Vec2 }): Vec2 => [-w.inwardNormal[0], -w.inwardNormal[1]];
  /**
   * Where a wall's outer face ends at a vertex. At a convex corner the wall stops square, on the line
   * through its inner corner (the corner block covers the rest); at a concave corner the two walls
   * still meet on the mitre plane, which lies behind the neighbour's inner face.
   */
  const outerEndAt = (vertex: number, inner: Vec2, outward: Vec2): Vec2 =>
    convex[vertex]
      ? [inner[0] + outward[0] * wallThickness, inner[1] + outward[1] * wallThickness]
      : outerPolygon[vertex]!;
  /** LV-8k: where a wall's outer face starts / ends (the join points of the per-wall shell, else the uniform rule). */
  const outerStartOf = (w: (typeof wallList)[number]): Vec2 =>
    perWall ? perWall.joins[w.index]!.nextStart : outerEndAt(w.index, w.start, outwardOf(w));
  const outerEndOf = (w: (typeof wallList)[number]): Vec2 =>
    perWall ? perWall.joins[(w.index + 1) % count]!.prevEnd : outerEndAt((w.index + 1) % count, w.end, outwardOf(w));
  const openings: readonly RoomOpening[] = room.openings ?? [];
  const walls: WallMesh[] = wallList.map((w) => {
    const [sx, sz] = w.start;
    const [ex, ez] = w.end;
    const [nx, nz] = w.inwardNormal;
    const wT = thicknessOfWall(w.index);
    const outerStart = outerStartOf(w);
    const outerEnd = outerEndOf(w);
    const outerLength = Math.hypot(outerEnd[0] - outerStart[0], outerEnd[1] - outerStart[1]);
    const [osx, osz] = outerStart;
    const [oex, oez] = outerEnd;
    const inwardNormal: V3 = [nx, 0, nz];
    const outwardNormal: V3 = [-nx, 0, -nz];
    const dir = w.dir;

    // u runs along the wall from its start vertex, matching how an opening's own `offset` is
    // measured; y is height. Both faces are parametrised the same way so a hole lines up between
    // them, even though the outer face's own length can differ slightly at a mitred corner.
    const pIn = (u: number, y: number): V3 => [sx + dir[0] * u, y, sz + dir[1] * u];
    // LV-8k: with a per-wall shell the outer face spans [outerFrom, outerTo] in the inner face's `u` (the projections of its two end points: square ends give
    // 0 and the wall's length, a reflex end is cut by the mitre plane), and a point of it is the PERPENDICULAR offset of the inner point at the clamped `u`
    // (jambs and holes line up next to a thick neighbour; a hole inside the slant has no width on the outer face, so the face never folds).
    const outerFrom = (osx - sx) * dir[0] + (osz - sz) * dir[1];
    const outerTo = (oex - sx) * dir[0] + (oez - sz) * dir[1];
    const pOut = (u: number, y: number): V3 => {
      if (perWall) {
        const c = Math.min(outerTo, Math.max(outerFrom, u));
        return [sx + dir[0] * c - nx * wT, y, sz + dir[1] * c - nz * wT];
      }
      const t = w.length > 0 ? u / w.length : 0;
      return [osx + (oex - osx) * t, y, osz + (oez - osz) * t];
    };
    const innerQuad = (u0: number, u1: number, y0: number, y1: number): MeshData =>
      facingQuad([pIn(u0, y0), pIn(u1, y0), pIn(u1, y1), pIn(u0, y1)], inwardNormal, [
        [u0, y0],
        [u1, y0],
        [u1, y1],
        [u0, y1],
      ]);
    const outerScale = perWall ? 1 : w.length > 0 ? outerLength / w.length : 0;
    const outerQuad = (u0: number, u1: number, y0: number, y1: number): MeshData =>
      facingQuad([pOut(u0, y0), pOut(u1, y0), pOut(u1, y1), pOut(u0, y1)], outwardNormal, [
        [u0 * outerScale, y0],
        [u1 * outerScale, y0],
        [u1 * outerScale, y1],
        [u0 * outerScale, y1],
      ]);
    // Jamb faces inside an opening, from the inner edge to the outer one, in the wall's own
    // material: a real opening has the thickness of the wall, it is not a paper cut-out.
    const sideReveal = (u: number, y0: number, y1: number, declared: V3): MeshData => {
      let normal = declared;
      if (perWall) {
        // LV-8k: inside the slant of a reflex end the jamb leans; its normal is the perpendicular of its own run, on the declared side.
        const a = pIn(u, y0);
        const b = pOut(u, y0);
        const run = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (run > 1e-9) {
          const side: V3 = [(b[2] - a[2]) / run, 0, -(b[0] - a[0]) / run];
          normal = dotV3(side, declared) >= 0 ? side : [-side[0], 0, -side[2]];
        }
      }
      return facingQuad([pIn(u, y0), pOut(u, y0), pOut(u, y1), pIn(u, y1)], normal, [
        [0, y0],
        [wT, y0],
        [wT, y1],
        [0, y1],
      ]);
    };
    const levelReveal = (u0: number, u1: number, y: number, normal: V3): MeshData =>
      facingQuad([pIn(u0, y), pIn(u1, y), pOut(u1, y), pOut(u0, y)], normal, [
        [u0, 0],
        [u1, 0],
        [u1, wT],
        [u0, wT],
      ]);

    const wallOpenings = openings
      .filter((o) => o.wallIndex === w.index)
      .slice()
      .sort((a, b) => a.offset - b.offset);
    // P3-3f: the intervals a shared body replaces (empty on the legacy path).
    // Clamped to the wall's own length and height; empty or inverted ones are dropped.
    const skips = (options.skipWallIntervals ?? [])
      .filter((k) => k.wallIndex === w.index)
      .map((k) => ({ ...k, u0: Math.max(0, k.u0), u1: Math.min(w.length, k.u1), y0: Math.max(0, k.y0), y1: Math.min(h, k.y1) }))
      .filter((k) => k.u1 - k.u0 > 1e-6 && k.y1 - k.y0 > 1e-6);
    /** True when a body replaces this whole opening (its jambs are the body's, not the wall's). */
    const bodyHas = (u0: number, u1: number, y0: number, y1: number) =>
      skips.some((k) => u0 >= k.u0 - 1e-6 && u1 <= k.u1 + 1e-6 && y0 >= k.y0 - 1e-6 && y1 <= k.y1 + 1e-6);
    const innerParts: MeshData[] = [];
    const outerParts: MeshData[] = [];
    const revealParts: MeshData[] = [];
    // The apertures as rectangles (clamped to the wall); degenerate ones are dropped.
    const holes: { u0: number; u1: number; y0: number; y1: number }[] = [];
    for (const o of wallOpenings) {
      const u0 = Math.max(0, Math.min(w.length, o.offset));
      const u1 = Math.max(u0, Math.min(w.length, o.offset + o.width));
      const y0 = Math.max(0, Math.min(h, o.sillHeight));
      const y1 = Math.max(y0, Math.min(h, o.sillHeight + o.height));
      if (u1 - u0 > 1e-6 && y1 - y0 > 1e-6) holes.push({ u0, u1, y0, y1 });
    }
    // E22g: only when two apertures share part of the wall's length (stacked or overlapping) is the 2-D cell grid needed; every other
    // wall (all of the room editor's) keeps the sequential path below, so its geometry is unchanged.
    const stacked = holes.some((a, i) => holes.some((b, j) => j > i && Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0) > 1e-6));
    /** The wall's face as a grid of the rectangles that are free of `blocked` (they may overlap each other). */
    const freeGrid = (blocked: readonly { u0: number; u1: number; y0: number; y1: number }[], quad: (u0: number, u1: number, y0: number, y1: number) => MeshData): MeshData => {
      const cuts = [...new Set([0, w.length, ...blocked.flatMap((b) => [b.u0, b.u1])])].sort((a, b) => a - b);
      const grid: MeshData[] = [];
      for (let i = 0; i + 1 < cuts.length; i++) {
        const ua = cuts[i]!, ub = cuts[i + 1]!;
        if (ub - ua < 1e-6) continue;
        const mid = (ua + ub) / 2;
        const spans = blocked.filter((b) => b.u0 <= mid && mid <= b.u1).sort((a, b) => a.y0 - b.y0);
        let from = 0;
        for (const b of spans) {
          if (b.y0 > from + 1e-6) grid.push(quad(ua, ub, from, b.y0));
          from = Math.max(from, b.y1);
        }
        if (from < h - 1e-6) grid.push(quad(ua, ub, from, h));
      }
      return grid.length ? mergeMeshData(grid) : EMPTY_MESH;
    };
    let inner: MeshData;
    let outer: MeshData;
    if (!stacked) {
      let cursor = 0;
      for (const o of wallOpenings) {
        const u0 = Math.max(cursor, Math.min(w.length, o.offset));
        const u1 = Math.max(u0, Math.min(w.length, o.offset + o.width));
        if (u1 <= u0) continue; // degenerate/out-of-range; the app validates fit before it gets here
        const y0 = Math.max(0, Math.min(h, o.sillHeight));
        const y1 = Math.max(y0, Math.min(h, o.sillHeight + o.height));
        if (u0 > cursor + 1e-6) {
          innerParts.push(innerQuad(cursor, u0, 0, h));
          outerParts.push(outerQuad(cursor, u0, 0, h));
        }
        if (y1 > y0) {
          if (y0 > 1e-6) {
            innerParts.push(innerQuad(u0, u1, 0, y0));
            outerParts.push(outerQuad(u0, u1, 0, y0));
            if (!bodyHas(u0, u1, y0, y1)) revealParts.push(levelReveal(u0, u1, y0, [0, 1, 0]));
          }
          if (y1 < h - 1e-6) {
            innerParts.push(innerQuad(u0, u1, y1, h));
            outerParts.push(outerQuad(u0, u1, y1, h));
            if (!bodyHas(u0, u1, y0, y1)) revealParts.push(levelReveal(u0, u1, y1, [0, -1, 0]));
          }
          if (!bodyHas(u0, u1, y0, y1)) {
            revealParts.push(
              sideReveal(u0, y0, y1, [dir[0], 0, dir[1]]),
              sideReveal(u1, y0, y1, [-dir[0], 0, -dir[1]]),
            );
          }
        } else {
          // Zero-height opening (sillHeight === offset+height, an invalid/degenerate document):
          // leave the wall solid there rather than cut nothing-into-nothing.
          innerParts.push(innerQuad(u0, u1, 0, h));
          outerParts.push(outerQuad(u0, u1, 0, h));
        }
        cursor = u1;
      }
      if (cursor < w.length - 1e-6) {
        innerParts.push(innerQuad(cursor, w.length, 0, h));
        outerParts.push(outerQuad(cursor, w.length, 0, h));
      }
      const noOpenings = wallOpenings.length === 0;
      inner = noOpenings ? innerQuad(0, w.length, 0, h) : innerParts.length ? mergeMeshData(innerParts) : EMPTY_MESH;
      outer = noOpenings ? outerQuad(0, w.length, 0, h) : outerParts.length ? mergeMeshData(outerParts) : EMPTY_MESH;
    } else {
      const us = [...new Set([0, w.length, ...holes.flatMap((o) => [o.u0, o.u1])])].sort((a, b) => a - b);
      const ys = [...new Set([0, h, ...holes.flatMap((o) => [o.y0, o.y1])])].sort((a, b) => a - b);
      const isHole = (u: number, y: number) => holes.some((o) => u > o.u0 && u < o.u1 && y > o.y0 && y < o.y1);
      for (let i = 0; i + 1 < us.length; i++) {
        const u0 = us[i]!, u1 = us[i + 1]!, um = (u0 + u1) / 2;
        // Solid cells of one column that touch vertically are one quad.
        let runFrom: number | null = null;
        const flush = (to: number) => {
          if (runFrom === null) return;
          innerParts.push(innerQuad(u0, u1, runFrom, to));
          outerParts.push(outerQuad(u0, u1, runFrom, to));
          runFrom = null;
        };
        for (let j = 0; j + 1 < ys.length; j++) {
          const y0 = ys[j]!, y1 = ys[j + 1]!, ym = (y0 + y1) / 2;
          if (!isHole(um, ym)) {
            if (runFrom === null) runFrom = y0;
            continue;
          }
          flush(y0);
          if (bodyHas(u0, u1, y0, y1)) continue;
          if (u0 > 1e-6 && !isHole((us[i - 1]! + u0) / 2, ym)) revealParts.push(sideReveal(u0, y0, y1, [dir[0], 0, dir[1]]));
          if (u1 < w.length - 1e-6 && !isHole((u1 + us[i + 2]!) / 2, ym)) revealParts.push(sideReveal(u1, y0, y1, [-dir[0], 0, -dir[1]]));
          if (y0 > 1e-6 && !isHole(um, (ys[j - 1]! + y0) / 2)) revealParts.push(levelReveal(u0, u1, y0, [0, 1, 0]));
          if (y1 < h - 1e-6 && !isHole(um, (y1 + ys[j + 2]!) / 2)) revealParts.push(levelReveal(u0, u1, y1, [0, -1, 0]));
        }
        flush(ys[ys.length - 1]!);
      }
      inner = innerParts.length ? mergeMeshData(innerParts) : EMPTY_MESH;
      outer = outerParts.length ? mergeMeshData(outerParts) : EMPTY_MESH;
    }
    let reveals = revealParts.length ? mergeMeshData(revealParts) : EMPTY_MESH;
    let cap: MeshData = {
      positions: new Float32Array([sx, h, sz, ex, h, ez, oex, h, oez, osx, h, osz]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, w.length, 0, w.length, wT, 0, wT]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    if (skips.length > 0) {
      // The outer face is rebuilt as a grid of free rectangles: the openings' holes and the body's rectangles are blocked, whatever
      // they overlap (a door inside a replaced interval is the normal case, which the opening loop above does not allow).
      outer = freeGrid([...skips, ...holes], outerQuad);
      // The inner face stays under the body, with the same grid logic: unioned openings (a body's, the hall's inferred one) may overlap
      // the room's own, which the sequential loop above does not allow.
      if (holes.length > 0) inner = freeGrid(holes, innerQuad);
    }
    // LV-8f-2: blind niches. The inner face gets a hole per niche (the same free-rectangle grid as the stacked openings), the four sides of the
    // recess go into `reveals` (the wall's own colour) and the back face is returned apart (`nicheBacks`) so it can take the niche's finish.
    // No niche on this wall: nothing below runs and the output is the legacy one.
    const nicheBacks: { zoneId: string; mesh: MeshData }[] = [];
    // LV-8k: a niche is cut inside THIS wall's own body (`wT`); with a per-wall shell, at a reflex end the wall's body is cut by the mitre plane
    // (inner corner to the meeting point), so a niche's span is drawn back from it in proportion to its depth: its back never leaves the body.
    const startSlant = perWall && perWall.joins[w.index]!.kind === 'REFLEX' ? Math.max(0, (osx - sx) * dir[0] + (osz - sz) * dir[1]) : 0;
    const endSlant = perWall && perWall.joins[(w.index + 1) % count]!.kind === 'REFLEX' ? Math.max(0, -((oex - ex) * dir[0] + (oez - ez) * dir[1])) : 0;
    const wallNiches = (options.niches ?? [])
      .filter((k) => k.wallIndex === w.index)
      .map((k) => {
        const depth = Math.max(0, Math.min(k.depth, wT));
        const u0 = Math.max(0, k.u0, startSlant * (depth / wT));
        const u1 = Math.min(w.length, k.u1, w.length - endSlant * (depth / wT));
        return { ...k, u0, u1, y0: Math.max(0, k.y0), y1: Math.min(h, k.y1), depth };
      })
      .filter((k) => k.u1 - k.u0 > 1e-6 && k.y1 - k.y0 > 1e-6 && k.depth > 1e-6);
    if (wallNiches.length > 0) {
      inner = freeGrid([...holes, ...wallNiches], innerQuad);
      const nicheParts: MeshData[] = reveals === EMPTY_MESH ? [] : [reveals];
      for (const n of wallNiches) {
        const pDeep = (u: number, y: number): V3 => {
          const p = pIn(u, y);
          return [p[0] - nx * n.depth, y, p[2] - nz * n.depth];
        };
        const side = (u: number, normal: V3): MeshData =>
          facingQuad([pIn(u, n.y0), pDeep(u, n.y0), pDeep(u, n.y1), pIn(u, n.y1)], normal, [[0, n.y0], [n.depth, n.y0], [n.depth, n.y1], [0, n.y1]]);
        const level = (y: number, normal: V3): MeshData =>
          facingQuad([pIn(n.u0, y), pIn(n.u1, y), pDeep(n.u1, y), pDeep(n.u0, y)], normal, [[n.u0, 0], [n.u1, 0], [n.u1, n.depth], [n.u0, n.depth]]);
        nicheParts.push(side(n.u0, [dir[0], 0, dir[1]]), side(n.u1, [-dir[0], 0, -dir[1]]), level(n.y0, [0, 1, 0]), level(n.y1, [0, -1, 0]));
        nicheBacks.push({
          zoneId: n.zoneId,
          mesh: facingQuad([pDeep(n.u0, n.y0), pDeep(n.u1, n.y0), pDeep(n.u1, n.y1), pDeep(n.u0, n.y1)], inwardNormal, [[n.u0, n.y0], [n.u1, n.y0], [n.u1, n.y1], [n.u0, n.y1]]),
        });
      }
      reveals = mergeMeshData(nicheParts);
    }
    {
      // A replaced interval reaching the top removes the wall cap; in the stacked path (E22g) so does an aperture that reaches it.
      const topSkips = (stacked ? [...skips, ...holes] : skips).filter((k) => k.y1 >= h - 1e-6).map((k) => [k.u0, k.u1] as const).sort((a, b) => a[0] - b[0]);
      if (topSkips.length > 0) {
        const pieces: MeshData[] = [];
        let from = 0;
        const piece = (c0: number, c1: number) => {
          if (c1 - c0 < 1e-6) return;
          const a = pIn(c0, h), b = pIn(c1, h), c = pOut(c1, h), d = pOut(c0, h);
          pieces.push({
            positions: new Float32Array([...a, ...b, ...c, ...d]),
            normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
            uvs: new Float32Array([c0, 0, c1, 0, c1, wT, c0, wT]),
            indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          });
        };
        for (const [a, b] of topSkips) {
          piece(from, a);
          from = Math.max(from, b);
        }
        piece(from, w.length);
        cap = pieces.length ? mergeMeshData(pieces) : EMPTY_MESH;
      }
    }
    const startCap = crossSection([sx, sz], outerStart, h, [-w.dir[0], -w.dir[1]]);
    const endCap = crossSection([ex, ez], outerEnd, h, w.dir);
    const { positions, normals, uvs, indices } = inner;
    return {
      wallIndex: w.index,
      length: w.length,
      positions,
      normals,
      uvs,
      indices,
      outer,
      cap,
      startCap,
      endCap,
      reveals,
      ...(nicheBacks.length ? { nicheBacks } : {}),
    };
  });
  // Task 44: the roof over each wall body. With the corner pieces it is the slab's rim over the wall
  // bodies. 61-G: a closed box like the floor bands (an underside at h), so a band whose wall fades
  // never shows an open bottom from below; it fades with its wall again (reverses 57-C).
  const roofBands: RoofSlabBand[] = wallList.map((w) => {
    const out = outwardOf(w);
    const outerStart = outerStartOf(w);
    const outerEnd = outerEndOf(w);
    return {
      wallIndex: w.index,
      mesh: mergeMeshData([
        roofQuad(w.start, w.end, outerEnd, outerStart, roofY),
        floorQuad(w.start, w.end, outerEnd, outerStart, h),
        sideStrip(w.start, w.end, h, roofY, w.inwardNormal),
      ]),
      side: mergeMeshData([
        sideStrip(outerStart, outerEnd, h, roofY, out),
        crossSection(w.start, outerStart, roofY, [-w.dir[0], -w.dir[1]], h),
        crossSection(w.end, outerEnd, roofY, w.dir, h),
      ]),
    };
  });
  // Task 45: the floor slab under each wall body — the floor's counterpart of the roof bands.
  const floorY = -wallThickness;
  const floorBands: FloorBand[] = wallList.map((w) => {
    const out = outwardOf(w);
    const outerStart = outerStartOf(w);
    const outerEnd = outerEndOf(w);
    return {
      wallIndex: w.index,
      mesh: mergeMeshData([
        roofQuad(w.start, w.end, outerEnd, outerStart, 0),
        floorQuad(w.start, w.end, outerEnd, outerStart, floorY),
      ]),
      side: mergeMeshData([
        sideStrip(outerStart, outerEnd, floorY, 0, out),
        crossSection(w.start, outerStart, 0, [-w.dir[0], -w.dir[1]], floorY),
        crossSection(w.end, outerEnd, 0, w.dir, floorY),
      ]),
    };
  });
  const corners: CornerMesh[] = [];
  wallList.forEach((next, v) => {
    const join = perWall?.joins[v];
    // LV-8k: a collinear step (different thickness, same line) needs no block: the thicker wall's own end faces are the step face.
    if (join ? join.kind !== 'CONVEX' : !convex[v]) return;
    const prev = wallList[(v - 1 + count) % count]!;
    const corner = poly[v]!;
    const prevOut = outwardOf(prev);
    const nextOut = outwardOf(next);
    const prevEdge: Vec2 = join
      ? join.prevEnd
      : [corner[0] + prevOut[0] * wallThickness, corner[1] + prevOut[1] * wallThickness];
    const nextEdge: Vec2 = join
      ? join.nextStart
      : [corner[0] + nextOut[0] * wallThickness, corner[1] + nextOut[1] * wallThickness];
    const tip = join ? join.tip : outerPolygon[v]!;
    // LV-8k: the outer faces of the block face along the perpendicular of their own run (a chord is not parallel to a wall).
    const prevFace = join ? faceOutward(prevEdge, tip, prevOut) : prevOut;
    const nextFace = join ? faceOutward(tip, nextEdge, nextOut) : nextOut;
    corners.push({
      vertexIndex: v,
      prevWall: prev.index,
      nextWall: next.index,
      prev: wedge(corner, prevEdge, tip, h, prevFace),
      next: wedge(corner, tip, nextEdge, h, nextFace),
      roof: mergeMeshData([
        roofQuad(corner, prevEdge, tip, nextEdge, roofY),
        floorQuad(corner, prevEdge, tip, nextEdge, h),
      ]),
      roofPrevSide: sideStrip(prevEdge, tip, h, roofY, prevFace),
      roofNextSide: sideStrip(tip, nextEdge, h, roofY, nextFace),
      floor: mergeMeshData([
        roofQuad(corner, prevEdge, tip, nextEdge, 0),
        floorQuad(corner, prevEdge, tip, nextEdge, -wallThickness),
      ]),
      floorPrevSide: sideStrip(prevEdge, tip, -wallThickness, 0, prevFace),
      floorNextSide: sideStrip(tip, nextEdge, -wallThickness, 0, nextFace),
    });
  });
  const area =
    Math.abs(
      poly.reduce((s, [x1, z1], i) => {
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        return s + x1 * z2 - x2 * z1;
      }, 0),
    ) / 2;
  const raisedTops: MeshData[] = [];
  const raisedRisers: MeshData[] = [];
  for (const raised of room.raisedAreas ?? []) {
    const holes = raisedHoles(raised);
    raisedTops.push(
      holes.length > 0
        ? planeMeshWithHoles(raisedOutline(raised), holes, raised.elevation, true)
        : planeMesh(raisedOutline(raised), raised.elevation, true),
    );
  }
  // Omit only the portions of each edge that coincide with a room wall.
  for (const r of raisedRiserSegments(poly, room.raisedAreas ?? [])) {
    raisedRisers.push(riserMesh(r.start, r.dir, r.from, r.to, r.elevation, r.yLow ?? 0));
  }
  // LV-8c: close each platform against the walls it touches (the risers above omit those portions).
  const raisedWallCaps: MeshData[] = skipSharedCapIntervals(poly, raisedWallCapSegments(poly, room.raisedAreas ?? []), options.skipWallIntervals ?? []).map((c) =>
    wallCapMesh({
      points: [
        [c.start[0] + c.dir[0] * c.from, 0, c.start[1] + c.dir[1] * c.from],
        [c.start[0] + c.dir[0] * c.to, 0, c.start[1] + c.dir[1] * c.to],
        [c.start[0] + c.dir[0] * c.to, c.elevation, c.start[1] + c.dir[1] * c.to],
        [c.start[0] + c.dir[0] * c.from, c.elevation, c.start[1] + c.dir[1] * c.from],
      ],
      normal: [-c.dir[1], c.dir[0]],
    }),
  );
  const droppedCeilingTops: MeshData[] = [];
  const droppedCeilingRisers: MeshData[] = [];
  const droppedCeilingWallCapMeshes: MeshData[] = [];
  const slabTops: MeshData[] = [];
  // LV-5e-m1b: the ceiling tops come from the shared face list (`ceilingFaces`), so heights read by
  // validation and the meshes cannot drift apart. Only the risers are built here.
  // CV2-23 C0b: mesh only, so this derived room deliberately carries no `ceilingMembers` (members are not drawn here).
  const lowered = ceilingFaces({
    floorPolygon: poly,
    ceilingHeight: h,
    ceilingAreas: room.ceilingAreas ?? [],
    ceilingFrame: room.ceilingFrame,
  });
  const faceMesh = (f: CeilingFace) =>
    f.kind === 'FLAT' ? planeMesh(f.outline, f.y[0]!, false) : polygonMesh(f.outline, f.y);
  // LV-8b step 2: a ring's faces are its region triangles (`ceilingRings.ts`); its soffit is ONE mesh built with earcut hole
  // indices (like a platform ring), emitted at the ring's first face. Rooms without ceiling holes never enter this branch.
  const ringAreas = new Map((room.ceilingAreas ?? []).filter(hasCeilingHoles).map((a) => [a.id, a] as const));
  const ringDone = new Set<string>();
  for (const f of lowered) {
    if (f.source !== 'AREA' || f.wholeRoom) continue;
    const ring = f.areaId === undefined ? undefined : ringAreas.get(f.areaId);
    if (ring) {
      if (!ringDone.has(ring.id)) {
        ringDone.add(ring.id);
        const region = ceilingAreaRegion(ring);
        droppedCeilingTops.push(planeMeshWithHoles(region.outline, region.holes, h - ring.elevation, false));
      }
      continue;
    }
    droppedCeilingTops.push(faceMesh(f));
  }
  for (const dropped of room.ceilingAreas ?? []) {
    for (const cap of droppedCeilingWallCaps(poly, dropped, h)) droppedCeilingWallCapMeshes.push(wallCapMesh(cap));
    if (hasCeilingHoles(dropped)) {
      // A ring is flat. Outer risers as for any dropped area; hole risers run from the soffit up to the surrounding ceiling with
      // their normal INTO the hole (the clockwise hole ring keeps the area on the left, `riserMesh` faces right).
      const droppedY = h - dropped.elevation;
      const region = ceilingAreaRegion(dropped);
      for (const edge of freeEdgeIntervals(poly, region.outline)) {
        for (const interval of edge.free) {
          droppedCeilingRisers.push(riserMesh(edge.start, edge.dir, interval.from, interval.to, h, droppedY));
        }
      }
      for (const hole of region.holes) {
        for (let i = 0; i < hole.length; i++) {
          const start = hole[i]!;
          const end = hole[(i + 1) % hole.length]!;
          const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
          if (length < 1e-9) continue;
          droppedCeilingRisers.push(riserMesh(start, [(end[0] - start[0]) / length, (end[1] - start[1]) / length], 0, length, h, droppedY));
        }
      }
      continue;
    }
    const corners = ensureCounterClockwise(ceilingAreaOutline(dropped));
    const droppedY = h - dropped.elevation;
    // LV-5e: a valid CHAMFER replaces the vertical risers by inclined faces; an invalid one falls
    // back to the legacy geometry (validateCeilingAreas reports it).
    const chamfer =
      dropped.transition?.kind === 'CHAMFER'
        ? chamferGeometry(poly, dropped, dropped.transition.run)
        : null;
    if (chamfer?.ok) continue;
    // LV-5e-m1c: a valid FULL split is one inclined plane; no riser along the cut.
    const full =
      dropped.transition?.kind === 'FULL' ? fullSplitGeometry(poly, dropped, h) : null;
    if (full?.ok) {
      const edges = freeEdgeIntervals(poly, full.outline);
      edges.forEach((edge, i) => {
        if (full.onCut[i]) return;
        for (const interval of edge.free) {
          droppedCeilingRisers.push(riserMesh(edge.start, edge.dir, interval.from, interval.to, h, droppedY));
        }
      });
      continue;
    }
    // LV-8d-3: a slab (a valid `thickness`) has a fascia of its own height on every free edge instead of the riser up to the ceiling,
    // and a top face at the slab's top; it never reaches the other branches above (a slope, a split or holes refuse a thickness).
    const slab = areaSlabThickness(dropped);
    if (slab !== undefined) slabTops.push(planeMesh(corners, droppedY + slab, true));
    for (const edge of freeEdgeIntervals(poly, corners)) {
      for (const interval of edge.free) {
        droppedCeilingRisers.push(riserMesh(edge.start, edge.dir, interval.from, interval.to, slab !== undefined ? droppedY + slab : h, droppedY));
      }
    }
  }
  const ceilingFrameTops: FrameTopMesh[] = [];
  const ceilingFrameRisers: MeshData[] = [];
  // LV-8d: a frame with a profile is built from its exact rings; one that cannot be used (invalid, or the outline was edited
  // afterwards) falls back to the legacy flat band, the same fallback `ceilingFaces` uses, so faces and risers stay in step.
  let frame: CeilingFrame | undefined = room.ceilingFrame;
  const profileGeo = frame && hasFrameProfile(frame) ? frameProfileGeometry(poly, frame) : null;
  if (profileGeo?.ok) {
    for (const f of lowered) {
      if (f.source === 'FRAME' && !f.wholeRoom) {
        const top: FrameTopMesh = faceMesh(f);
        if (f.ring !== undefined) top.ring = f.ring;
        ceilingFrameTops.push(top);
      }
    }
    const faceRing = (ring: readonly Vec2[], facing: 'OUTWARD' | 'INWARD', top: number, bottom: number) => {
      // riserMesh's normal is on the right of travel: outward on a counter-clockwise ring, inward on the reversed one.
      const path = facing === 'OUTWARD' ? [...ring] : [...ring].reverse();
      for (let i = 0; i < path.length; i++) {
        const start = path[i]!;
        const end = path[(i + 1) % path.length]!;
        const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
        ceilingFrameRisers.push(riserMesh(start, [(end[0] - start[0]) / length, (end[1] - start[1]) / length], 0, length, top, bottom));
      }
    };
    for (const riser of frameRisers(profileGeo)) faceRing(riser.ring, riser.facing, h - riser.topDrop, h - riser.bottomDrop);
    // LV-8d-3: the top of a cove's lip, one quad per wall between the ledge's ring and the open ring, at the lip's top level.
    const lip = frameBands(profileGeo).find((b) => b.thickness !== undefined);
    if (lip) {
      const n = lip.outer.length;
      const y = h - lip.dropInner + lip.thickness!;
      for (let i = 0; i < n; i++) slabTops.push(planeMesh([lip.outer[i]!, lip.outer[(i + 1) % n]!, lip.inner[(i + 1) % n]!, lip.inner[i]!], y, true));
    }
    // The wall-side lip only when the profile starts with a vertical entry; a sloped start meets the wall line at the full height.
    const lipDrop = frameLipDrop(profileGeo);
    if (lipDrop !== null) faceRing(offsetPolygon(poly, -CEILING_FRAME_LIP_INSET), 'INWARD', h, h - lipDrop);
  } else if (frame && hasFrameProfile(frame)) {
    frame = legacyFrameOf(frame) ?? undefined;
  }
  if (frame && !profileGeo?.ok) {
    // LV-5e-m1c: with a transition the open centre is the exact (uncapped) inset; if that is invalid
    // the legacy frame is built (validateCeilingAreas reports it).
    const exact = frame.transition
      ? ceilingFrameTransitionGeometry(poly, frame)
      : null;
    const open = exact?.ok ? exact.open : ceilingFrameOpenPolygon(poly, frame);
    if (open) {
      const frameY = h - frame.elevation;
      // The ring's top (one quad per wall, flat or inclined) is built from the shared faces above.
      for (const f of lowered) if (f.source === 'FRAME' && !f.wholeRoom) ceilingFrameTops.push(faceMesh(f));
      // The open centre's own edge, wound the opposite way so `riserMesh`'s "outward" normal faces
      // inward, toward the centre, where it is actually seen from (same trick as a dropped area's
      // own frame border used to, before task 15's whole-room redesign). A transition replaces it.
      const innerReversed = exact?.ok ? [] : [...open].reverse();
      for (let i = 0; i < innerReversed.length; i++) {
        const start = innerReversed[i]!;
        const end = innerReversed[(i + 1) % innerReversed.length]!;
        const dx = end[0] - start[0];
        const dz = end[1] - start[1];
        const length = Math.hypot(dx, dz);
        const dir: Vec2 = [dx / length, dz / length];
        ceilingFrameRisers.push(riserMesh(start, dir, 0, length, h, frameY));
      }
      // The border's own outer edge, as a thin decorative "lip" just inside the wall line — same
      // reversed-winding trick as the inner riser above, so it also faces into the room.
      const lip = offsetPolygon(poly, -CEILING_FRAME_LIP_INSET);
      const lipReversed = [...lip].reverse();
      for (let i = 0; i < lipReversed.length; i++) {
        const start = lipReversed[i]!;
        const end = lipReversed[(i + 1) % lipReversed.length]!;
        const dx = end[0] - start[0];
        const dz = end[1] - start[1];
        const length = Math.hypot(dx, dz);
        const dir: Vec2 = [dx / length, dz / length];
        ceilingFrameRisers.push(riserMesh(start, dir, 0, length, h, frameY));
      }
    }
  }
  return {
    floor: planeMesh(poly, 0, true),
    floorBottom: planeMesh(poly, -wallThickness, false),
    floorEdge: mergeMeshData(wallList.map((w) => edgeStrip(w, -wallThickness, 0))),
    ceiling: planeMesh(poly, h, false),
    ceilingTop: mergeMeshData([
      planeMesh(poly, roofY, true),
      ...wallList.map((w) => sideStrip(w.start, w.end, h, roofY, outwardOf(w))),
    ]),
    ceilingEdge: mergeMeshData(wallList.map((w) => edgeStrip(w, h, roofY))),
    roofBands,
    floorBands,
    walls,
    corners,
    raisedTops,
    raisedRisers,
    raisedWallCaps,
    droppedCeilingTops,
    droppedCeilingRisers,
    droppedCeilingWallCaps: droppedCeilingWallCapMeshes,
    ceilingFrameTops,
    ceilingFrameRisers,
    slabTops,
    structures: (room.structures ?? []).map((s) =>
      structureMesh(
        s,
        h,
        (room.structureOpenings ?? []).filter((o) => o.structureId === s.id),
      ),
    ),
    area,
    perimeter: walls.reduce((s, w) => s + w.length, 0),
  };
}

/**
 * A shared body replaces a stretch of the room's own wall (`skipWallIntervals`); a platform cap on that stretch would stand inside the
 * body, so the cap pieces over it (where the skip spans the cap's whole height) are cut out. No skips: the input, same array.
 */
function skipSharedCapIntervals(
  poly: readonly Vec2[],
  segments: ReturnType<typeof raisedWallCapSegments>,
  skips: readonly WallSkip[],
): ReturnType<typeof raisedWallCapSegments> {
  if (skips.length === 0 || segments.length === 0) return segments;
  const walls = wallsOf(poly);
  const out: ReturnType<typeof raisedWallCapSegments> = [];
  for (const c of segments) {
    const mid: Vec2 = [c.start[0] + c.dir[0] * (c.from + c.to) / 2, c.start[1] + c.dir[1] * (c.from + c.to) / 2];
    const w = walls.find((q) => {
      const rx = mid[0] - q.start[0], rz = mid[1] - q.start[1];
      const along = rx * q.dir[0] + rz * q.dir[1];
      return Math.abs(rx * q.dir[1] - rz * q.dir[0]) < 1e-6 && Math.abs(Math.abs(c.dir[0] * q.dir[0] + c.dir[1] * q.dir[1]) - 1) < 1e-6 && along > -1e-6 && along < q.length + 1e-6;
    });
    const mine = w
      ? skips.filter((k) => k.wallIndex === w.index && k.y0 <= 1e-6 && k.y1 >= c.elevation - 1e-6 && k.u1 - k.u0 > 1e-6)
      : [];
    if (!w || mine.length === 0) {
      out.push(c);
      continue;
    }
    // Wall coordinate u of the cap's parameter t is u0 + sign * t.
    const sign = c.dir[0] * w.dir[0] + c.dir[1] * w.dir[1] > 0 ? 1 : -1;
    const uAt0 = (c.start[0] - w.start[0]) * w.dir[0] + (c.start[1] - w.start[1]) * w.dir[1];
    let pieces: [number, number][] = [[c.from, c.to]];
    for (const k of mine) {
      const t0 = sign > 0 ? k.u0 - uAt0 : uAt0 - k.u1;
      const t1 = sign > 0 ? k.u1 - uAt0 : uAt0 - k.u0;
      pieces = pieces.flatMap(([a, b]): [number, number][] => {
        const r: [number, number][] = [];
        if (Math.min(b, t0) - a > 1e-6) r.push([a, Math.min(b, t0)]);
        if (b - Math.max(a, t1) > 1e-6) r.push([Math.max(a, t1), b]);
        return Math.max(a, t0) < Math.min(b, t1) ? r : [[a, b]];
      });
    }
    for (const [a, b] of pieces) out.push({ ...c, from: a, to: b });
  }
  return out;
}

/**
 * A column / interior wall body from the floor to height `h`. A rectangle gets one flat quad per
 * side; a round column gets smooth (radial) normals so the cylinder shades round, not faceted.
 * P3-2g-i: a hanging wall (`drop`) spans `h − drop` to `h` and has no openings; its downward-facing
 * underside is merged into `sides`, so it takes the wall finish.
 */
export function structureMesh(
  structure: RoomStructure,
  h: number,
  openings: readonly Pick<StructureOpening, 'offset' | 'width' | 'sillHeight' | 'height'>[] = [],
): StructureMesh {
  const outline = structureCorners(structure);
  const n = outline.length;
  const parts: MeshData[] = [];
  const hanging = isHangingWall(structure);
  const y0 = structureBottom(structure, h);
  // Task 50-E: an interior wall's doors/windows are cut through both long faces (outline edges 0
  // and 2, at local z = ∓depth/2). Each hole is lined with jamb faces across the wall's thickness,
  // as in extrudeRoom. Columns never carry openings.
  const holes =
    structure.kind === 'WALL' && structure.shape === 'RECT' && !hanging
      ? openings
          .map((o) => ({
            u0: Math.max(0, o.offset),
            u1: Math.min(structure.width, o.offset + o.width),
            y0: Math.max(0, Math.min(h, o.sillHeight)),
            y1: Math.max(0, Math.min(h, o.sillHeight + o.height)),
          }))
          .filter((o) => o.u1 > o.u0 + 1e-6 && o.y1 > o.y0 + 1e-6)
          .sort((a, b) => a.u0 - b.u0)
      : [];
  let u = 0;
  const radial = (p: Vec2): V3 => {
    const dx = p[0] - structure.x;
    const dz = p[1] - structure.z;
    const len = Math.hypot(dx, dz) || 1;
    return [dx / len, 0, dz / len];
  };
  for (let i = 0; i < n; i++) {
    const a = outline[i]!;
    const b = outline[(i + 1) % n]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-9) continue;
    // The outline runs counter-clockwise, so the outside lies to the right of each edge.
    const outward: V3 = [(b[1] - a[1]) / length, 0, -(b[0] - a[0]) / length];
    if (holes.length > 0 && (i === 0 || i === 2)) {
      // Edge 0 runs from the axis start (local −X) forward; edge 2 runs back from the far end.
      const along = (t: number) => (i === 0 ? t : length - t);
      const at = (t: number, y: number): V3 => {
        const k = along(t) / length;
        return [a[0] + (b[0] - a[0]) * k, y, a[1] + (b[1] - a[1]) * k];
      };
      const quadAt = (t0: number, t1: number, y0: number, y1: number): MeshData => {
        const [s0, s1] = i === 0 ? [t0, t1] : [t1, t0];
        return facingQuad([at(s0, y0), at(s1, y0), at(s1, y1), at(s0, y1)], outward, [
          [u + along(s0), y0],
          [u + along(s1), y0],
          [u + along(s1), y1],
          [u + along(s0), y1],
        ]);
      };
      const cuts = [...new Set([0, length, ...holes.flatMap((hole) => [hole.u0, hole.u1])])].sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const left = cuts[k]!, right = cuts[k + 1]!, mid = (left + right) / 2;
        const spans = holes.filter((hole) => hole.u0 < mid && mid < hole.u1).sort((a, b) => a.y0 - b.y0);
        let bottom = 0;
        for (const hole of spans) {
          if (hole.y0 > bottom + 1e-6) parts.push(quadAt(left, right, bottom, hole.y0));
          bottom = Math.max(bottom, hole.y1);
        }
        if (bottom < h - 1e-6) parts.push(quadAt(left, right, bottom, h));
      }
      u += length;
      continue;
    }
    const quad = facingQuad(
      [
        [a[0], y0, a[1]],
        [b[0], y0, b[1]],
        [b[0], h, b[1]],
        [a[0], h, a[1]],
      ],
      outward,
      [
        [u, y0],
        [u + length, y0],
        [u + length, h],
        [u, h],
      ],
    );
    if (structure.shape === 'ROUND') {
      quad.normals.set([...radial(a), ...radial(b), ...radial(b), ...radial(a)]);
    }
    parts.push(quad);
    u += length;
  }
  if (holes.length > 0) parts.push(...structureOpeningReveals(structure, holes, h));
  if (hanging) parts.push(planeMesh(outline, y0, false));
  return { id: structure.id, sides: mergeMeshData(parts), top: planeMesh(outline, h, true) };
}

/** The jamb, sill and head faces lining each hole through an interior wall (task 50-E). */
function structureOpeningReveals(
  structure: RoomStructure,
  holes: readonly { u0: number; u1: number; y0: number; y1: number }[],
  h: number,
): MeshData[] {
  const dir: Vec2 = [Math.cos(structure.rotationY), -Math.sin(structure.rotationY)];
  const normal: Vec2 = [Math.sin(structure.rotationY), Math.cos(structure.rotationY)];
  const half = structure.depth / 2;
  const start: Vec2 = [
    structure.x - (dir[0] * structure.width) / 2,
    structure.z - (dir[1] * structure.width) / 2,
  ];
  const p = (t: number, side: number, y: number): V3 => [
    start[0] + dir[0] * t + normal[0] * side,
    y,
    start[1] + dir[1] * t + normal[1] * side,
  ];
  const thick = structure.depth;
  const parts: MeshData[] = [];
  for (const { u0, u1, y0, y1 } of holes) {
    const jamb = (t: number, facing: V3) =>
      facingQuad([p(t, -half, y0), p(t, half, y0), p(t, half, y1), p(t, -half, y1)], facing, [
        [0, y0],
        [thick, y0],
        [thick, y1],
        [0, y1],
      ]);
    const level = (y: number, facing: V3) =>
      facingQuad([p(u0, -half, y), p(u1, -half, y), p(u1, half, y), p(u0, half, y)], facing, [
        [u0, 0],
        [u1, 0],
        [u1, thick],
        [u0, thick],
      ]);
    parts.push(jamb(u0, [dir[0], 0, dir[1]]), jamb(u1, [-dir[0], 0, -dir[1]]));
    if (y0 > 1e-6) parts.push(level(y0, UP));
    if (y1 < h - 1e-6) parts.push(level(y1, DOWN));
  }
  return parts;
}

/**
 * The vertical quad from an inner wall corner to its outer (mitre) corner, wound so that its front
 * face looks along `outward` (a direction in the floor plane pointing away from the wall body).
 */
function crossSection(
  inner: Vec2,
  outer: Vec2,
  height: number,
  outward: Vec2,
  base = 0,
): MeshData {
  const positions = new Float32Array([
    inner[0], base, inner[1],
    inner[0], height, inner[1],
    outer[0], height, outer[1],
    outer[0], base, outer[1],
  ]);
  // Normal of triangle (0, 1, 2): (0, h, 0) × (dx, h, dz) = (h·dz, 0, -h·dx), horizontal.
  const dx = outer[0] - inner[0];
  const dz = outer[1] - inner[1];
  const facing = dz * outward[0] - dx * outward[1] >= 0;
  const length = Math.hypot(dx, dz) || 1;
  const nx = ((facing ? 1 : -1) * dz) / length;
  const nz = ((facing ? 1 : -1) * -dx) / length;
  return {
    positions,
    normals: new Float32Array([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz]),
    uvs: new Float32Array([0, 0, 0, height - base, length, height - base, length, 0]),
    indices: new Uint32Array(facing ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]),
  };
}

const UP: V3 = [0, 1, 0];
const DOWN: V3 = [0, -1, 0];

/** LV-8k: the plan normal on the right of the run a → b (outward on a counter-clockwise outline), or `fallback` for a zero-length run. */
function faceOutward(a: Vec2, b: Vec2, fallback: Vec2): Vec2 {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  return length > 1e-9 ? [dz / length, -dx / length] : fallback;
}

/** A flat, upward-facing quad over the footprint a → b → c → d at height `y` (a roof piece's top). */
function roofQuad(a: Vec2, b: Vec2, c: Vec2, d: Vec2, y: number): MeshData {
  return facingQuad([[a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [d[0], y, d[1]]], UP, [
    a,
    b,
    c,
    d,
  ]);
}

/** A flat, downward-facing quad over the footprint a → b → c → d at height `y` (a slab's underside). */
function floorQuad(a: Vec2, b: Vec2, c: Vec2, d: Vec2, y: number): MeshData {
  return facingQuad([[a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [d[0], y, d[1]]], DOWN, [
    a,
    b,
    c,
    d,
  ]);
}

/** A vertical strip over the segment a → b between `y0` and `y1`, facing `outward`. */
function sideStrip(a: Vec2, b: Vec2, y0: number, y1: number, outward: Vec2): MeshData {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return facingQuad(
    [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]],
    [outward[0], 0, outward[1]],
    [
      [0, y0],
      [length, y0],
      [length, y1],
      [0, y1],
    ],
  );
}

/**
 * One half of a corner block: the triangle a → b → c on top (a is the inner corner) and the
 * vertical outer face over the edge b → c, which lies in the plane of the wall it continues and faces
 * `outward`. Both are wound to face the way their normals say.
 */
function wedge(a: Vec2, b: Vec2, c: Vec2, height: number, outward: Vec2): MeshData {
  const topUp = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0;
  const dx = c[0] - b[0];
  const dz = c[1] - b[1];
  const sideOut = -dz * outward[0] + dx * outward[1] >= 0;
  const length = Math.hypot(dx, dz);
  return {
    positions: new Float32Array([
      a[0], height, a[1],
      b[0], height, b[1],
      c[0], height, c[1],
      b[0], 0, b[1],
      c[0], 0, c[1],
      c[0], height, c[1],
      b[0], height, b[1],
    ]),
    normals: new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0,
      outward[0], 0, outward[1], outward[0], 0, outward[1],
      outward[0], 0, outward[1], outward[0], 0, outward[1],
    ]),
    uvs: new Float32Array([
      a[0], a[1], b[0], b[1], c[0], c[1],
      0, 0, length, 0, length, height, 0, height,
    ]),
    indices: new Uint32Array([
      ...(topUp ? [0, 1, 2] : [0, 2, 1]),
      ...(sideOut ? [3, 4, 5, 3, 5, 6] : [3, 5, 4, 3, 6, 5]),
    ]),
  };
}

/**
 * Vertical quad along a wall segment's own line, between two heights, facing away from the room
 * interior. Used for the floor/ceiling slab edge (task 14) — the floor edge on the room's authored
 * `floorPolygon` (`wallsOf(poly)`, same line as `floor`'s own footprint), the ceiling edge on
 * `outerPolygon` (`wallsOf(outerPolygon)`, flush with the wall's outer face and `cap` instead, so it
 * doesn't sit recessed under the wall top and read as a ledge). Either way, the two side-by-side
 * quads from neighbouring walls share that polygon's own vertex between them, so consecutive strips
 * meet exactly with no corner wedge needed (unlike the wall body's own outer face, which is a
 * *different*, mitred offset at convex corners and does need one).
 */
function edgeStrip(
  wall: { start: Vec2; dir: Vec2; length: number; inwardNormal: Vec2 },
  y0: number,
  y1: number,
): MeshData {
  const [sx, sz] = wall.start;
  const [dx, dz] = wall.dir;
  const [nx, nz] = wall.inwardNormal;
  const outward: V3 = [-nx, 0, -nz];
  const p = (u: number, y: number): V3 => [sx + dx * u, y, sz + dz * u];
  return facingQuad([p(0, y0), p(wall.length, y0), p(wall.length, y1), p(0, y1)], outward, [
    [0, y0],
    [wall.length, y0],
    [wall.length, y1],
    [0, y1],
  ]);
}

export interface BaseboardStrip {
  wallIndex: number;
  mesh: MeshData;
}

export interface BaseboardCorner {
  vertexIndex: number;
  prevWall: number;
  nextWall: number;
  mesh: MeshData;
}

export interface BaseboardGeometry {
  strips: BaseboardStrip[];
  corners: BaseboardCorner[];
}

/**
 * Thin strips along the base of every wall's inner face (task 13) — a scene-level choice
 * (`scene.baseboard`), not room geometry, so unlike `raisedTops`/`raisedRisers` this is not part of
 * `extrudeRoom`'s own output; the caller runs it only when a baseboard is actually on. Cut wherever
 * an opening reaches the floor (`sillHeight` ≈ 0 — doors, and true wall openings with no leaf), left
 * solid under windows (`sillHeight` > 0), using the same cursor-over-sorted-spans technique as the
 * per-wall opening cut above and the raised-area risers below.
 */
export function baseboardStrips(
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'openings'>>,
  height: number,
  thickness = DEFAULT_BASEBOARD_THICKNESS,
): BaseboardStrip[] {
  return baseboardGeometry(room, height, thickness).strips;
}

/** Per-wall strips and independently fading corner posts. */
export function baseboardGeometry(
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'openings'>>,
  height: number,
  thickness = DEFAULT_BASEBOARD_THICKNESS,
): BaseboardGeometry {
  const poly = ensureCounterClockwise(room.floorPolygon);
  const wallList = wallsOf(poly);
  const openings = room.openings ?? [];
  const runs = wallList.map((w) => {
    const floorCuts = openings
      .filter((o) => o.wallIndex === w.index && o.sillHeight <= 1e-6)
      .map((o) => ({
        from: Math.max(0, Math.min(w.length, o.offset)),
        to: Math.max(0, Math.min(w.length, o.offset + o.width)),
      }))
      .filter((span) => span.to > span.from + 1e-6)
      .sort((a, b) => a.from - b.from);
    const visible: { from: number; to: number }[] = [];
    let cursor = 0;
    for (const cut of floorCuts) {
      if (cut.from > cursor + 1e-6) visible.push({ from: cursor, to: cut.from });
      cursor = Math.max(cursor, cut.to);
    }
    if (w.length > cursor + 1e-6) visible.push({ from: cursor, to: w.length });
    return visible;
  });
  const strips: BaseboardStrip[] = [];
  const corners: BaseboardCorner[] = [];
  wallList.forEach((wall, vertexIndex) => {
    const previous = wallList[(vertexIndex - 1 + wallList.length) % wallList.length]!;
    const hasPrevious = runs[previous.index]!.some((run) => previous.length - run.to <= 1e-6);
    const hasNext = runs[wall.index]!.some((run) => run.from <= 1e-6);
    const turn = previous.dir[0] * wall.dir[1] - previous.dir[1] * wall.dir[0];
    if (!hasPrevious || !hasNext || turn >= -1e-9) return;
    corners.push({
      vertexIndex,
      prevWall: previous.index,
      nextWall: wall.index,
      mesh: baseboardCorner(poly[vertexIndex]!, previous.inwardNormal, wall.inwardNormal, height, thickness),
    });
  });
  for (const w of wallList) {
    const segments = runs[w.index]!.map(({ from, to }) =>
      baseboardSegment(w, from, to, height, thickness));
    if (segments.length) strips.push({ wallIndex: w.index, mesh: mergeMeshData(segments) });
  }
  return { strips, corners };
}

export interface StructureBaseboard {
  structureId: string;
  mesh: MeshData;
}

/**
 * 53-B: the baseboard around every column and interior wall, the same strip as the room walls'
 * (`baseboardGeometry`). It runs round the structure's outline offset by `thickness`, so the
 * corners mitre like the room's. It is cut at floor-level openings in an interior wall (50-E),
 * where another structure meets it, and where it would leave the room (an attached interior
 * wall's end against its room wall).
 */
export function structureBaseboards(
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'structures' | 'structureOpenings'>>,
  height: number,
  thickness = DEFAULT_BASEBOARD_THICKNESS,
): StructureBaseboard[] {
  const structures = room.structures ?? [];
  const poly = ensureCounterClockwise(room.floorPolygon);
  return structures.flatMap((s) => {
    // A hanging wall does not reach the floor (P3-2g-i), so it has no baseboard.
    if (isHangingWall(s)) return [];
    const inner = structureCorners(s);
    const outer = offsetPolygon(inner, thickness);
    const n = inner.length;
    const doors = (room.structureOpenings ?? []).filter(
      (o) => o.structureId === s.id && o.sillHeight <= 1e-6,
    );
    const parts: MeshData[] = [];
    for (let i = 0; i < n; i++) {
      const a = inner[i]!;
      const b = inner[(i + 1) % n]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 1e-9) continue;
      const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const out: Vec2 = [dir[1], -dir[0]];
      const at = (t: number, side: number): Vec2 => [a[0] + dir[0] * t + out[0] * side, a[1] + dir[1] * t + out[1] * side];
      // An edge whose strip would sit outside the room is flush against a room wall: skip it.
      if (!pointInPolygon(at(length / 2, thickness / 2), poly)) continue;
      const cuts: { from: number; to: number }[] = [];
      // Interior wall doors cut its two long faces (edge 0 runs from the axis start, edge 2 back).
      if (s.kind === 'WALL' && s.shape === 'RECT' && (i === 0 || i === 2))
        for (const o of doors) {
          const u0 = Math.max(0, o.offset);
          const u1 = Math.min(length, o.offset + o.width);
          if (u1 > u0) cuts.push(i === 0 ? { from: u0, to: u1 } : { from: length - u1, to: length - u0 });
        }
      // Where another structure meets this face, the strip would run inside it.
      // Counter-clockwise, as clipConvex needs: `out` lies to the right of `dir`.
      const band = [a, at(0, thickness), at(length, thickness), b];
      for (const other of structures) {
        if (other.id === s.id || isHangingWall(other)) continue;
        const shared = clipConvex(structureCorners(other), band);
        if (shared.length < 3) continue;
        const along = shared.map(([x, z]) => (x - a[0]) * dir[0] + (z - a[1]) * dir[1]);
        cuts.push({ from: Math.max(0, Math.min(...along)), to: Math.min(length, Math.max(...along)) });
      }
      cuts.sort((x, y) => x.from - y.from);
      const spans: { from: number; to: number }[] = [];
      let cursor = 0;
      for (const cut of cuts) {
        if (cut.from > cursor + 1e-6) spans.push({ from: cursor, to: cut.from });
        cursor = Math.max(cursor, cut.to);
      }
      if (length > cursor + 1e-6) spans.push({ from: cursor, to: length });
      // The outer line meets the neighbours' at the mitred corners, so a full strip joins up.
      const outerAt = (t: number): Vec2 =>
        t <= 1e-6 ? outer[i]! : t >= length - 1e-6 ? outer[(i + 1) % n]! : at(t, thickness);
      const v = (p: Vec2, y: number): V3 => [p[0], y, p[1]];
      const normal: V3 = [out[0], 0, out[1]];
      for (const { from, to } of spans) {
        const [p0, p1, q0, q1] = [at(from, 0), at(to, 0), outerAt(from), outerAt(to)];
        parts.push(
          facingQuad([v(q0, 0), v(q1, 0), v(q1, height), v(q0, height)], normal, [
            [from, 0],
            [to, 0],
            [to, height],
            [from, height],
          ]),
          facingQuad([v(p0, height), v(p1, height), v(q1, height), v(q0, height)], UP, [
            [from, 0],
            [to, 0],
            [to, thickness],
            [from, thickness],
          ]),
        );
        const cap = (p: Vec2, q: Vec2, facing: V3) =>
          facingQuad([v(p, 0), v(q, 0), v(q, height), v(p, height)], facing, [
            [0, 0],
            [thickness, 0],
            [thickness, height],
            [0, height],
          ]);
        if (from > 1e-6) parts.push(cap(p0, q0, [-dir[0], 0, -dir[1]]));
        if (to < length - 1e-6) parts.push(cap(p1, q1, [dir[0], 0, dir[1]]));
      }
    }
    return parts.length ? [{ structureId: s.id, mesh: mergeMeshData(parts) }] : [];
  });
}

/** One square-ended run, including door cuts. UV `u` stays in wall-local metres. */
function baseboardSegment(
  wall: { start: Vec2; dir: Vec2; inwardNormal: Vec2 },
  from: number,
  to: number,
  height: number,
  thickness: number,
): MeshData {
  const [sx, sz] = wall.start;
  const [dx, dz] = wall.dir;
  const [nx, nz] = wall.inwardNormal;
  const p = (u: number, y: number, depth: number): V3 => [
    sx + dx * u + nx * depth,
    y,
    sz + dz * u + nz * depth,
  ];
  const front = facingQuad(
    [
      p(from, 0, thickness),
      p(to, 0, thickness),
      p(to, height, thickness),
      p(from, height, thickness),
    ],
    [nx, 0, nz],
    [
      [from, 0],
      [to, 0],
      [to, height],
      [from, height],
    ],
  );
  const top = facingQuad(
    [
      p(from, height, 0),
      p(to, height, 0),
      p(to, height, thickness),
      p(from, height, thickness),
    ],
    [0, 1, 0],
    [
      [from, 0],
      [to, 0],
      [to, thickness],
      [from, thickness],
    ],
  );
  const parts = [front, top];
  const endCap = (u: number, normal: V3): MeshData =>
    facingQuad(
      [
        p(u, 0, 0),
        p(u, 0, thickness),
        p(u, height, thickness),
        p(u, height, 0),
      ],
      normal,
      [[0, 0], [thickness, 0], [thickness, height], [0, height]],
    );
  parts.push(endCap(from, [-dx, 0, -dz]), endCap(to, [dx, 0, dz]));
  return mergeMeshData(parts);
}

/** The independent box between square-ended strips at a joined reflex right-angle corner. */
function baseboardCorner(vertex: Vec2, prevInward: Vec2, nextInward: Vec2, height: number, thickness: number): MeshData {
  const [x, z] = vertex;
  const base: Vec2[] = [
    [x, z],
    [x + prevInward[0] * thickness, z + prevInward[1] * thickness],
    [x + (prevInward[0] + nextInward[0]) * thickness, z + (prevInward[1] + nextInward[1]) * thickness],
    [x + nextInward[0] * thickness, z + nextInward[1] * thickness],
  ];
  const p = (point: Vec2, y: number): V3 => [point[0], y, point[1]];
  const orientation = prevInward[0] * nextInward[1] - prevInward[1] * nextInward[0] > 0 ? 1 : -1;
  const faces: MeshData[] = [];
  for (let i = 0; i < 4; i++) {
    const a = base[i]!;
    const b = base[(i + 1) % 4]!;
    const edgeX = b[0] - a[0];
    const edgeZ = b[1] - a[1];
    const length = Math.hypot(edgeX, edgeZ);
    faces.push(facingQuad(
      [p(a, 0), p(b, 0), p(b, height), p(a, height)],
      [orientation * edgeZ / length, 0, -orientation * edgeX / length],
      [[0, 0], [length, 0], [length, height], [0, height]],
    ));
  }
  faces.push(facingQuad(
    [p(base[0]!, height), p(base[1]!, height), p(base[2]!, height), p(base[3]!, height)],
    [0, 1, 0],
    [[0, 0], [thickness, 0], [thickness, thickness], [0, thickness]],
  ));
  faces.push(facingQuad(
    [p(base[0]!, 0), p(base[1]!, 0), p(base[2]!, 0), p(base[3]!, 0)],
    [0, -1, 0],
    [[0, 0], [thickness, 0], [thickness, thickness], [0, thickness]],
  ));
  return mergeMeshData(faces);
}

/**
 * LV-8c: one wall-cap quad as mesh data: two triangles wound so the front face looks along `normal` (into the room),
 * uv = metres along the wall x metres of height.
 */
export function wallCapMesh(cap: WallCapQuad): MeshData {
  const [p0, p1, p2, p3] = cap.points;
  const nx = cap.normal[0];
  const nz = cap.normal[1];
  // Newell normal of the loop (robust when one triangle is degenerate); flip the loop when it looks away from `normal`.
  let faces = 0;
  for (let i = 0; i < 4; i++) {
    const a = cap.points[i]!;
    const b = cap.points[(i + 1) % 4]!;
    faces += (a[1] - b[1]) * (a[2] + b[2]) * nx + (a[0] - b[0]) * (a[1] + b[1]) * nz;
  }
  const flip = faces < 0;
  const tx = nz;
  const tz = -nx;
  const pts = [p0, p1, p2, p3];
  return {
    positions: new Float32Array(pts.flatMap((p) => p)),
    normals: new Float32Array(pts.flatMap(() => [nx, 0, nz])),
    uvs: new Float32Array(pts.flatMap((p) => [(p[0] - p0[0]) * tx + (p[2] - p0[2]) * tz, p[1]])),
    indices: new Uint32Array(flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]),
  };
}

/**
 * A vertical strip from `y0` up to `y1` along a rectangle edge, facing outward. `y0` defaults to 0
 * for a raised floor's own riser (ground up to the platform); a dropped ceiling's riser (task 15)
 * passes `y0` explicitly, since it hangs from the full ceiling height down to the dropped one rather
 * than starting at the floor.
 */
export function riserMesh(
  start: Vec2,
  dir: Vec2,
  from: number,
  to: number,
  y1: number,
  y0 = 0,
): MeshData {
  const x0 = start[0] + dir[0] * from;
  const z0 = start[1] + dir[1] * from;
  const x1 = start[0] + dir[0] * to;
  const z1 = start[1] + dir[1] * to;
  const normal: Vec2 = [dir[1], -dir[0]]; // outward from the raised/dropped rectangle
  const stripHeight = y1 - y0;
  return {
    positions: new Float32Array([x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0]),
    normals: new Float32Array([
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
    ]),
    uvs: new Float32Array([from, 0, to, 0, to, stripHeight, from, stripHeight]),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
  };
}
