import earcut from 'earcut';
import pc from 'polygon-clipping';
import { homeToSpace, type Vec2 } from '@keyif/scene-schema';
import { riserMesh, wallCapMesh, WALL_THICKNESS, type MeshData } from './extrude';
import { raisedRiserSegments, raisedWallCapSegments } from './floorProfile';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise } from './polygon';
import { raisedOutline } from './raisedAreas';
import { isHangingWall, structureCorners } from './structures';
import type { StairLayout } from './stairs';
import type { HomePlanSpace } from './homePlan';

/**
 * P3-6d: the stairwell opening in the upper floor, derived from the stair (nothing stored), and the floor cut it makes.
 *
 * Constants. `STAIRWELL_SLAB` (slab + screed, conservative) is only used for the clearance. The cut edge drawn in the
 * dollhouse uses the existing slab thickness `WALL_THICKNESS` (0.10), like `floorEdge`.
 *
 * Third-party geometry: `polygon-clipping` (MIT) for union / intersection / difference of the concave polygons and
 * `earcut` (ISC) for triangulating polygons with holes.
 */
export const STAIRWELL_SLAB = 0.2;
/** Clear height wanted from a tread's nosing line to the underside of the upper slab, metres. */
export const STAIRWELL_HEADROOM = 2.1;
/** The opening starts this far before the first tread that is under the limit (against the walking direction). */
export const STAIRWELL_MARGIN = 0.05;
/** An opening edge this close inside a wall snaps to that wall. */
export const STAIRWELL_SNAP = 0.02;
/** Overlap with a wall body or a structure under this area (m²) is ignored. */
export const STAIRWELL_OVERLAP_MIN_AREA = 1e-3;
/**
 * The opening is built in the stair's own frame (first flight along +x), where every tread, landing and filler edge is axis aligned, and
 * all pieces are snapped to this grid (metres, 0.1 micrometre) before the union: after the rigid motion into the home frame the same
 * edge differs by ~1e-14, and `polygon-clipping` turns such near-coincident edges into slivers, holes, spikes or a second ring. The grid is
 * far below anything drawn (a millimetre) and far above the float noise of a home 100 m from the origin.
 */
export const STAIRWELL_GRID = 1e-7;
/** Cleaning of the outline: a vertex whose two edges turn by less than this (radians, sine of the angle) lies on a straight line and is removed. */
export const STAIRWELL_COLLINEAR_ANGLE = 1e-5;
/** Cleaning of the outline: a vertex closer than this (metres, 1 mm) to the kept one before it is a repeat and is removed. */
export const STAIRWELL_MIN_EDGE = 1e-3;

export interface StairwellOptions {
  slab?: number;
  headroom?: number;
  margin?: number;
  /** P3-6e R8: rings (home frame) taken out of the opening, the well of an INFILL FULL (`StairWellGeometry.exclude`). */
  exclude?: readonly (readonly Vec2[])[];
}

type Ring = [number, number][];
type Poly = Ring[];
type MP = Poly[];

const EPS = 1e-9;

/** Dev-only diagnostic for the fallbacks that keep the home drawable (the geometry is left uncut). */
export function stairwellWarn(msg: string, err?: unknown): void {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'production') return;
  console.warn(`[stairwell] ${msg}`, err ?? '');
}

/** Axis-aligned box [minX, minZ, maxX, maxZ] of points. */
export type Box = [number, number, number, number];
export function boxOf(points: readonly (readonly number[])[]): Box | null {
  if (points.length === 0) return null;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of points) {
    if (p[0]! < x0) x0 = p[0]!;
    if (p[0]! > x1) x1 = p[0]!;
    if (p[1]! < z0) z0 = p[1]!;
    if (p[1]! > z1) z1 = p[1]!;
  }
  return [x0, z0, x1, z1];
}
/** True when the boxes are further apart than `margin` (metres), so no clipping work is needed. */
export function boxesApart(a: Box | null, b: Box | null, margin = 0.1): boolean {
  if (!a || !b) return true;
  return a[0] > b[2] + margin || b[0] > a[2] + margin || a[1] > b[3] + margin || b[1] > a[3] + margin;
}
/** The home-frame box of a room's polygon. */
export function roomBox(space: Pick<HomePlanSpace, 'x' | 'z' | 'rotationY'> & { room: { floorPolygon: readonly Vec2[] } }): Box | null {
  const c = Math.cos(space.rotationY);
  const sn = Math.sin(space.rotationY);
  return boxOf(space.room.floorPolygon.map((p) => [space.x + p[0] * c + p[1] * sn, space.z - p[0] * sn + p[1] * c]));
}

const toRing = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [x, z] as [number, number]);
const openRing = (r: readonly Vec2[]): Vec2[] => {
  const a = r[0];
  const b = r[r.length - 1];
  const out = r.map(([x, z]) => [x, z] as Vec2);
  if (a && b && r.length > 1 && Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) out.pop();
  return out;
};

function ringArea(r: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const [x1, z1] = r[i]!;
    const [x2, z2] = r[(i + 1) % r.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
}
/** Area of a multi-polygon (outer rings minus holes). */
function mpArea(mp: MP): number {
  let a = 0;
  for (const poly of mp) poly.forEach((r, i) => (a += (i === 0 ? 1 : -1) * Math.abs(ringArea(openRing(r)))));
  return a;
}

/** The part of a flight / landing polygon whose forward edge sits at the smallest projection along `dir` moves back. */
function extendBack(polygon: readonly Vec2[], dir: Vec2, by: number): Vec2[] {
  const proj = polygon.map((p) => p[0] * dir[0] + p[1] * dir[1]);
  const min = Math.min(...proj);
  return polygon.map((p, i) => (proj[i]! - min < 1e-6 ? ([p[0] - dir[0] * by, p[1] - dir[1] * by] as Vec2) : ([p[0], p[1]] as Vec2)));
}

/**
 * Home-frame polygons (counter-clockwise rings) of the opening a stair makes in the upper floor at height `upperY`.
 * Every tread, flat and MID landing whose walking surface is below `upperY` and less than `headroom` under the
 * underside of the slab (`upperY - slab - y < headroom`) is part of it; the TOP landing sits at `upperY` and is never
 * cut, the last tread (inside the slab) is. The first included surface of a flight gets `margin` extra against the
 * walking direction. The pieces are merged with a union. Holes of the union (none for the supported stair types) are
 * dropped, so the result is a list of outer rings only.
 */
export function stairwellOpening(layout: StairLayout, upperY: number, opts: StairwellOptions = {}): Vec2[][] {
  const slab = opts.slab ?? STAIRWELL_SLAB;
  const headroom = opts.headroom ?? STAIRWELL_HEADROOM;
  const margin = opts.margin ?? STAIRWELL_MARGIN;
  if (!Number.isFinite(upperY)) return [];
  const under = (y: number) => y < upperY - EPS && upperY - slab - y < headroom;
  const pieces: Poly[] = [];
  for (const f of layout.flights) {
    let prevIncluded = false;
    for (const t of f.treads) {
      const inc = under(t.y);
      if (inc) pieces.push([toRing(prevIncluded || margin <= 0 ? t.polygon : extendBack(t.polygon, f.dir, margin))]);
      prevIncluded = inc;
    }
  }
  for (const l of layout.landings) {
    if ((l.kind === 'MID' || l.kind === 'FLAT') && under(l.y)) pieces.push([toRing(l.polygon)]);
  }
  // P3-6e: winders join the union under the same headroom rule, with their core (pivot + chord) so no hole stays inside.
  for (const wd of layout.winders) {
    if (!under(wd.y)) continue;
    pieces.push([toRing(wd.polygon)]);
    // Radial wedges: the pie between the pole / well centre and the inner arc (exact shared points, no sliver at the arc).
    pieces.push([toRing(ensureCounterClockwise(wd.innerArc ? [wd.pivot, ...wd.innerArc] : [wd.pivot, wd.inner[0], wd.inner[1]]))]);
  }
  if (pieces.length === 0) return [];
  // U stair: fill the flight gap over the span where both flights are cut, so no floor sliver stays between them.
  if (layout.flights.length === 2) {
    const [f1, f2] = layout.flights as [StairLayout['flights'][number], StairLayout['flights'][number]];
    const d = f1.dir;
    const dot = d[0] * f2.dir[0] + d[1] * f2.dir[1];
    if (dot < -0.999) {
      const pts = (f: typeof f1) => f.treads.filter((t) => under(t.y)).flatMap((t) => t.polygon);
      const a = pts(f1);
      const b = pts(f2);
      if (a.length && b.length) {
        const al = (q: readonly Vec2[]) => q.map((p) => p[0] * d[0] + p[1] * d[1]);
        const la = (q: readonly Vec2[]) => q.map((p) => p[0] * f1.perp[0] + p[1] * f1.perp[1]);
        const u0 = Math.max(Math.min(...al(a)), Math.min(...al(b)));
        const u1 = Math.min(Math.max(...al(a)), Math.max(...al(b)));
        const [aMin, aMax, bMin, bMax] = [Math.min(...la(a)), Math.max(...la(a)), Math.min(...la(b)), Math.max(...la(b))];
        const [v0, v1] = aMax <= bMin ? [aMax, bMin] : [bMax, aMin];
        if (u1 - u0 > 1e-6 && v1 - v0 > 1e-6) {
          const at = (u: number, v: number): [number, number] => [u * d[0] + v * f1.perp[0], u * d[1] + v * f1.perp[1]];
          pieces.push([[at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)]]);
        }
      }
    }
  }
  // The union, the well exclusion and the cleaning run in the stair's own frame; the cleaned rings are turned back at the end.
  const frame = stairFrameAngle(layout);
  const toLocal = (r: Ring): Ring => snapRingToGrid(rotateRing(r, -frame), STAIRWELL_GRID);
  const local = pieces.map((p): Poly => p.map(toLocal));
  let merged: MP;
  try {
    merged = pc.union(local[0]!, ...local.slice(1));
  } catch (e) {
    // Last resort: the pieces on a coarser grid (an unusual stair whose edges are not exact even in its own frame).
    let retry: MP | null = null;
    for (const q of [1e-6, 1e-5]) {
      try {
        const sp = local.map((p): Poly => p.map((r) => snapRingToGrid(r, q)));
        retry = pc.union(sp[0]!, ...sp.slice(1));
        break;
      } catch {
        /* next grid */
      }
    }
    if (!retry) {
      stairwellWarn('opening union failed; the pieces are returned unmerged', e);
      return pieces.map((p) => ensureCounterClockwise(openRing(p[0]!)));
    }
    merged = retry;
  }
  if (opts.exclude && opts.exclude.length > 0) {
    // The well's edges and the opening's edges are equal only to ~1e-14 when the well is not exactly in the stair's frame; the well is
    // snapped to the same grid, then to a coarser one as a retry.
    const exclude = opts.exclude.map((r) => rotateRing(toRing(r), -frame));
    for (const q of [STAIRWELL_GRID, 1e-6]) {
      try {
        merged = pc.difference(merged.map((poly) => poly.map((r) => snapRingToGrid(r, q))), ...exclude.map((r): Poly => [snapRingToGrid(r, q)]));
        break;
      } catch (e) {
        if (q === 1e-6) stairwellWarn('well exclusion failed; the opening keeps the well', e);
      }
    }
  }
  // Holes of the union (rings after the first of each polygon) are dropped on purpose: none exist for STRAIGHT / L / U.
  return merged
    .map((p) => cleanOpeningRing(openRing(p[0]!)))
    .filter((r) => r.length >= 3 && Math.abs(ringArea(r)) > 1e-6)
    .map((r) => ensureCounterClockwise(rotateRing(r, frame).map((p) => [p[0], p[1]] as Vec2)));
}

/** The direction (radians) of the stair's own x axis: the first flight's walking direction, the radial start angle, else 0. */
function stairFrameAngle(layout: StairLayout): number {
  const f = layout.flights[0];
  if (f) return Math.atan2(f.dir[1], f.dir[0]);
  return layout.radial?.startAngle ?? 0;
}

/** Rotation about the origin by `angle`; exactly the identity for 0 (cos 1, sin 0), so an axis-aligned stair is not perturbed. */
function rotateRing<T extends readonly number[]>(r: readonly T[], angle: number): [number, number][] {
  if (angle === 0) return r.map((p) => [p[0]!, p[1]!] as [number, number]);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return r.map((p) => [p[0]! * c - p[1]! * s, p[0]! * s + p[1]! * c] as [number, number]);
}

/** Snaps to the grid via a multiply / divide by the inverse, so grid values print as the nearest decimal (0.35, not 0.35000000000000003). */
function snapRingToGrid(r: Ring, grid: number): Ring {
  const k = Math.round(1 / grid);
  return r.map(([x, z]) => [Math.round(x * k) / k + 0, Math.round(z * k) / k + 0] as [number, number]);
}

/**
 * Removes from a ring, until nothing changes: a vertex within `STAIRWELL_MIN_EDGE` of the one kept before it (a repeat), a vertex whose
 * two edges turn by less than `STAIRWELL_COLLINEAR_ANGLE` (it lies on a straight line: every tread edge on a straight side), and a spike
 * (an edge that runs back over the one before it, zero width). Each removal moves the outline by at most 1 mm (the minimum edge) or by about 1e-5 of an edge length (the collinear test).
 */
export function cleanOpeningRing(ring: readonly Vec2[] | Ring): Ring {
  const r: Ring = ring.map((p) => [p[0]!, p[1]!] as [number, number]);
  for (let guard = 0; guard < 1000 && r.length >= 3; guard++) {
    let changed = false;
    for (let i = 0; i < r.length && r.length >= 3; i++) {
      const p = r[i]!;
      const a = r[(i + r.length - 1) % r.length]!;
      const b = r[(i + 1) % r.length]!;
      const lu = Math.hypot(p[0] - a[0], p[1] - a[1]);
      const lv = Math.hypot(b[0] - p[0], b[1] - p[1]);
      let drop = lu < STAIRWELL_MIN_EDGE;
      if (!drop && lv >= STAIRWELL_MIN_EDGE) {
        const cross = ((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) / (lu * lv);
        drop = Math.abs(cross) < STAIRWELL_COLLINEAR_ANGLE; // straight on, or a spike that turns back
      }
      if (drop) {
        r.splice(i, 1);
        i--;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return r;
}

// ---- room-frame helpers --------------------------------------------------------------------------------------------

type RoomLike = Pick<HomePlanSpace, 'x' | 'z' | 'rotationY'> & {
  room: Pick<HomePlanSpace['room'], 'floorPolygon' | 'structures'>;
};

const toRoomFrame = (space: RoomLike, rings: readonly (readonly Vec2[])[]): Poly[] =>
  rings.map((r) => [toRing(r.map((p) => homeToSpace({ x: space.x, z: space.z, rotationY: space.rotationY, elevation: 0 }, p) as Vec2))]);

/**
 * Opening rings (home frame) that overlap this room's wall body (the ring between 2 cm and the slab thickness
 * outside the inner face) or a floor-standing structure by more than 1e-3 m²; returns the overlap area (m²), 0 if none.
 */
export function stairwellObstruction(opening: readonly (readonly Vec2[])[], space: RoomLike): number {
  if (opening.length === 0) return 0;
  if (boxesApart(boxOf(opening.flat()), roomBox(space))) return 0;
  try {
    const poly = ensureCounterClockwise(space.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
    const O = toRoomFrame(space, opening);
    const body = pc.difference([toRing(offsetPolygon(poly, WALL_THICKNESS))], [toRing(offsetPolygon(poly, STAIRWELL_SNAP))]);
    const openUnion = pc.union(O[0]!, ...O.slice(1));
    let total = mpArea(pc.intersection(openUnion, body));
    for (const s of space.room.structures ?? []) {
      if (isHangingWall(s)) continue;
      total += mpArea(pc.intersection(openUnion, [toRing(structureCorners(s))]));
    }
    return total > STAIRWELL_OVERLAP_MIN_AREA ? total : 0;
  } catch (e) {
    stairwellWarn('wall overlap check failed; no STAIRWELL_UNDER_WALL warning for this room', e);
    return 0;
  }
}

/**
 * Pulls every ring vertex within `STAIRWELL_SNAP` of a room wall onto that wall (so a sliver of floor cannot remain).
 * Vertices move independently, so a slanted opening edge with only one end near a wall is skewed by at most 2 cm.
 */
function snapRing(ring: readonly Vec2[], poly: readonly Vec2[]): Vec2[] {
  return ring.map((p0) => {
    let p = p0;
    // Project onto every wall within reach in turn, so a vertex near a corner lands exactly on the corner.
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-18) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
      const q: Vec2 = [a[0] + t * dx, a[1] + t * dz];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < STAIRWELL_SNAP) p = q;
    }
    return p;
  });
}

/** The opening (room frame) with its vertices snapped to the walls within 2 cm, clipped to the room polygon. */
function clipOpening(openRoom: readonly (readonly Vec2[])[], poly: readonly Vec2[], grid: number | null = null): MP {
  // On a retry grid the snapped vertices go back onto the grid: the projection onto a wall leaves them ~1e-16 off its line, and that
  // near-coincidence with the wall edge is what `polygon-clipping` cannot resolve.
  const snapped = openRoom.map((r): Poly => {
    const ring = toRing(snapRing(r, poly));
    return [grid === null ? ring : snapRingToGrid(ring, grid)];
  });
  return pc.intersection(pc.union(snapped[0]!, ...snapped.slice(1)), [toRing(poly)]);
}

function inMP(mp: MP, x: number, z: number): boolean {
  let inside = false;
  for (const poly of mp)
    for (const ring of poly) {
      const r = openRing(ring);
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, zi] = r[i]!;
        const [xj, zj] = r[j]!;
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
      }
    }
  return inside;
}

function distToMP(mp: MP, x: number, z: number): number {
  let best = Infinity;
  for (const poly of mp)
    for (const ring of poly) {
      const r = openRing(ring);
      for (let i = 0; i < r.length; i++) {
        const [ax, az] = r[i]!;
        const [bx, bz] = r[(i + 1) % r.length]!;
        const dx = bx - ax;
        const dz = bz - az;
        const l2 = dx * dx + dz * dz;
        const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
      }
    }
  return best;
}

/** Plane mesh (normal +Y when `up`, else -Y) of a multi-polygon with holes; UVs = x / z like the room floor. */
function planeFromMP(mp: MP, y: number, up: boolean): MeshData {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const poly of mp) {
    const flat: number[] = [];
    const holes: number[] = [];
    let count = 0;
    poly.forEach((ring, ri) => {
      const r = openRing(ring);
      if (ri > 0) holes.push(count);
      for (const [x, z] of r) flat.push(x, z);
      count += r.length;
    });
    const base = pos.length / 3;
    for (let i = 0; i < flat.length; i += 2) pos.push(flat[i]!, y, flat[i + 1]!);
    const tris = earcut(flat, holes.length ? holes : null, 2);
    for (let i = 0; i + 2 < tris.length; i += 3) {
      const a = tris[i]!;
      const b = tris[i + 1]!;
      const c = tris[i + 2]!;
      const cr = (flat[b * 2]! - flat[a * 2]!) * (flat[c * 2 + 1]! - flat[a * 2 + 1]!) - (flat[b * 2 + 1]! - flat[a * 2 + 1]!) * (flat[c * 2]! - flat[a * 2]!);
      if (Math.abs(cr) < 1e-14) continue;
      // CCW in (x, z) has a -Y triangle normal: swap for faces that look up (same as the room floor).
      const ccw = cr > 0;
      const flip = up ? ccw : !ccw;
      idx.push(base + a, base + (flip ? c : b), base + (flip ? b : c));
    }
  }
  const n = pos.length / 3;
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    normals[i * 3 + 1] = up ? 1 : -1;
    uvs[i * 2] = pos[i * 3]!;
    uvs[i * 2 + 1] = pos[i * 3 + 2]!;
  }
  return { positions: new Float32Array(pos), normals, uvs, indices: new Uint32Array(idx) };
}

const EMPTY_MESH = (): MeshData => ({ positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) });

/**
 * Vertical strips along the cut edges that lie inside the room, facing into the hole: from y 0 (from the platform's
 * elevation where the edge runs through a raised area) down to -thickness.
 */
function holeSides(remaining: MP, room: readonly Vec2[], raised: readonly { outline: Vec2[]; elevation: number }[], onWall = 1e-6): MeshData {
  const roomMP: MP = [[toRing(room)]];
  const raisedMP = raised.map((r) => ({ mp: [[toRing(r.outline)]] as MP, outline: r.outline, elevation: r.elevation }));
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const T = WALL_THICKNESS;
  const strip = (a: Vec2, b: Vec2, y0: number) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) return;
    const nx = (b[1] - a[1]) / len; // floor lies on the left of an outer (CCW) / hole (CW) ring: into the hole = right
    const nz = -(b[0] - a[0]) / len;
    const base = pos.length / 3;
    pos.push(a[0], y0, a[1], b[0], y0, b[1], b[0], -T, b[1], a[0], -T, a[1]);
    for (let k = 0; k < 4; k++) nor.push(nx, 0, nz);
    uv.push(0, y0, len, y0, len, -T, 0, -T);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (const poly of remaining)
    for (const ring of poly) {
      const r = openRing(ring);
      for (let i = 0; i < r.length; i++) {
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
        // Edges lying on a room wall have the wall body behind them: no strip.
        if (distToMP(roomMP, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2) < onWall) continue;
        // Split where the edge crosses a raised area's outline; inside one the strip starts at its elevation.
        const ts = new Set<number>([0, 1]);
        const ex = b[0] - a[0];
        const ez = b[1] - a[1];
        for (const rm of raisedMP)
          for (let k = 0; k < rm.outline.length; k++) {
            const c = rm.outline[k]!;
            const d = rm.outline[(k + 1) % rm.outline.length]!;
            const fx = d[0] - c[0];
            const fz = d[1] - c[1];
            const den = ex * fz - ez * fx;
            if (Math.abs(den) < 1e-12) continue;
            const t = ((c[0] - a[0]) * fz - (c[1] - a[1]) * fx) / den;
            const u = ((c[0] - a[0]) * ez - (c[1] - a[1]) * ex) / den;
            if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ts.add(t);
          }
        const sorted = [...ts].sort((x, y) => x - y);
        for (let k = 0; k + 1 < sorted.length; k++) {
          const t0 = sorted[k]!;
          const t1 = sorted[k + 1]!;
          const mx = a[0] + ex * (t0 + t1) / 2;
          const mz = a[1] + ez * (t0 + t1) / 2;
          let y0 = 0;
          for (const rm of raisedMP) if (inMP(rm.mp, mx, mz) && rm.elevation > y0) y0 = rm.elevation;
          strip([a[0] + ex * t0, a[1] + ez * t0], [a[0] + ex * t1, a[1] + ez * t1], y0);
        }
      }
    }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

export interface CutFloorInput {
  /** Room polygon, room frame. */
  floorPolygon: readonly Vec2[];
  /** Union of the stairwell openings in the room frame (rings, any winding). */
  opening: readonly (readonly Vec2[])[];
  raisedAreas: readonly {
    id: string;
    x: number;
    z: number;
    width: number;
    depth: number;
    elevation: number;
    polygon?: readonly Vec2[];
    /** LV-8a: a polygon counts with or without a split; `holes` are cut out of the top. */
    split?: unknown;
    holes?: readonly (readonly Vec2[])[];
  }[];
  raisedTops: readonly MeshData[];
  raisedRisers: readonly MeshData[];
  /** LV-8c: the platform's wall caps (`extrudeRoom().raisedWallCaps`); clipped where the opening reaches the wall. */
  raisedWallCaps?: readonly MeshData[];
}
export interface CutFloorResult {
  floor: MeshData;
  floorBottom: MeshData;
  floorHoleSides: MeshData;
  raisedTops: MeshData[];
  raisedRisers: MeshData[];
  raisedWallCaps?: MeshData[];
  /** Absent on a result: a failure is the `CutFloorFailure` of the same call, never a result with a flag. */
  failed?: undefined;
}
/**
 * Review 2 E1: the cut could not be computed on any grid although the opening may reach the room. The floor must then be left as it is
 * AND the caller must say so (the dev warning is not a report): `homeDollhouse` lists the room in `Dollhouse.floorCutFailures`.
 */
export interface CutFloorFailure {
  failed: true;
  reason: string;
}

/**
 * The retries of `cutRoomFloor` after the plain attempt, metres: the room polygon, the opening and the raised outlines are snapped to
 * the grid in the room's own frame (a gallery cut shares edges with the polygon; after the home -> room turn they differ by ~1e-16 and
 * `polygon-clipping` throws or leaves slivers), then a coarser one. The finest is far below anything drawn, the coarsest a tenth of a millimetre.
 */
export const CUT_FLOOR_GRIDS = [1e-7, 1e-6, 1e-5, 1e-4] as const;
/** A cut piece or a floor piece under this area (m2) on a retry grid is an artefact of the snapping and is dropped. */
const CUT_SLIVER_AREA = 1e-6;

/** A multi-polygon without the rings that the snapping collapsed to a sliver or a spike (retry grids only). */
function cleanMP(mp: MP): MP {
  const out: MP = [];
  for (const poly of mp) {
    const rings: Poly = [];
    poly.forEach((ring, i) => {
      const clean = cleanOpeningRing(openRing(ring));
      if (clean.length < 3 || Math.abs(ringArea(clean)) < CUT_SLIVER_AREA) {
        if (i === 0) rings.length = 0;
        return;
      }
      if (i === 0 || rings.length > 0) rings.push(clean);
    });
    if (rings.length > 0) out.push(rings);
  }
  return out;
}

interface FloorCut {
  poly: Vec2[];
  cut: MP;
  remaining: MP;
  outline: (area: CutFloorInput['raisedAreas'][number]) => Poly;
  onWall: number;
}

/**
 * One attempt (`grid` null: the plain one, exactly the original computation): the part of the opening inside the room and what is left
 * of the floor. Null when the opening misses the room. Throws when `polygon-clipping` throws or when the two parts do not add up to the
 * room (a result with a hole or a missing piece, which it can return without throwing).
 */
function floorCutOn(input: CutFloorInput, polyIn: Vec2[], grid: number | null): FloorCut | null {
  const poly = grid === null ? polyIn : polyIn.map(([x, z]) => snapRingToGrid([[x, z]], grid)[0]! as Vec2);
  const opening = grid === null ? input.opening : input.opening.map((r) => snapRingToGrid(toRing(r), grid));
  if (grid !== null && Math.abs(ringArea(poly)) < 1e-6) throw new Error('room collapsed on the grid');
  let cut = clipOpening(opening, poly, grid);
  if (mpArea(cut) < 1e-6) return null;
  let remaining = pc.difference([toRing(poly)], cut);
  if (grid !== null) {
    cut = cleanMP(cut);
    remaining = cleanMP(remaining);
  }
  const roomArea = Math.abs(ringArea(poly));
  const tol = 1e-5 + (grid ?? 0) * 8 * Math.sqrt(roomArea + 1);
  if (!Number.isFinite(roomArea) || Math.abs(roomArea - mpArea(cut) - mpArea(remaining)) > tol) throw new Error('the cut and the floor left do not add up to the room');
  const outline = (area: CutFloorInput['raisedAreas'][number]): Poly => {
    const o = toRing(raisedOutline(area as never)); // the same corners extrudeRoom uses
    return [grid === null ? o : snapRingToGrid(o, grid)];
  };
  return { poly, cut, remaining, outline, onWall: grid === null ? 1e-6 : Math.max(1e-6, grid * 2) };
}

/**
 * The cut of a room's floor parts by an opening already in the room frame; null when the opening misses the room.
 * Review 2 E1: the plain computation is tried first (byte-identical for every pose that works); when `polygon-clipping` throws or the
 * result does not add up, the cut is computed on a snapped grid in the room's own frame, on coarser grids in turn (`CUT_FLOOR_GRIDS`). Only when
 * every attempt failed the result is a `CutFloorFailure` (`failed: true`) and the caller keeps the floor and reports it.
 */
export function cutRoomFloor(input: CutFloorInput): CutFloorResult | CutFloorFailure | null {
  const poly = ensureCounterClockwise(input.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  if (input.opening.length === 0) return null;
  let firstError: unknown;
  for (const grid of [null, ...CUT_FLOOR_GRIDS]) {
    try {
      const found = floorCutOn(input, poly, grid);
      if (!found) return null;
      return buildFloorCut(input, found, poly);
    } catch (e) {
      firstError ??= e;
    }
  }
  const reason = firstError instanceof Error ? firstError.message : String(firstError);
  stairwellWarn(`floor cut failed on every grid; the floor stays uncut: ${reason}`);
  return { failed: true, reason };
}

/** The meshes of a floor cut: the floor and its underside, the hole sides, the raised tops, risers and wall caps. */
function buildFloorCut(input: CutFloorInput, found: FloorCut, poly: Vec2[]): CutFloorResult {
  const { cut, remaining } = found;
  // Raised areas: the platform tops and the risers.
  const raisedTops = input.raisedTops.map((m, i) => {
    const area = input.raisedAreas[i];
    if (!area) return m;
    const outline = found.outline(area);
    if (mpArea(pc.intersection(outline, cut)) < 1e-9) return m;
    return planeFromMP(pc.difference(outline, cut), area.elevation, true);
  });
  const segments = raisedRiserSegments(poly, input.raisedAreas as never);
  let raisedRisers: MeshData[] = [...input.raisedRisers];
  if (segments.length !== input.raisedRisers.length) {
    stairwellWarn(`raised riser count mismatch (${segments.length} vs ${input.raisedRisers.length}); risers left uncut`);
  } else {
    raisedRisers = segments.flatMap((s, i): MeshData[] => {
      const ts = new Set<number>([s.from, s.to]);
      for (const p of cut)
        for (const ring of p) {
          const r = openRing(ring);
          for (let k = 0; k < r.length; k++) {
            const a = r[k]!;
            const b = r[(k + 1) % r.length]!;
            // Intersection of the riser line (start + dir t) with the ring edge a -> b.
            const ex = b[0] - a[0];
            const ez = b[1] - a[1];
            const den = s.dir[0] * ez - s.dir[1] * ex;
            if (Math.abs(den) < 1e-12) continue;
            const qx = a[0] - s.start[0];
            const qz = a[1] - s.start[1];
            const t = (qx * ez - qz * ex) / den;
            const u = (qx * s.dir[1] - qz * s.dir[0]) / den;
            if (u >= -1e-9 && u <= 1 + 1e-9 && t > s.from + 1e-9 && t < s.to - 1e-9) ts.add(t);
          }
        }
      const sorted = [...ts].sort((x, y) => x - y);
      const keep: [number, number][] = [];
      let removed = false;
      for (let k = 0; k + 1 < sorted.length; k++) {
        const t0 = sorted[k]!;
        const t1 = sorted[k + 1]!;
        if (t1 - t0 < 1e-9) continue;
        const mt = (t0 + t1) / 2;
        const mx = s.start[0] + s.dir[0] * mt;
        const mz = s.start[1] + s.dir[1] * mt;
        if (inMP(cut, mx, mz) && distToMP(cut, mx, mz) > 1e-6) removed = true;
        else if (keep.length && Math.abs(keep[keep.length - 1]![1] - t0) < 1e-9) keep[keep.length - 1]![1] = t1;
        else keep.push([t0, t1]);
      }
      if (!removed) return [input.raisedRisers[i]!];
      return keep.map(([t0, t1]) => riserMesh(s.start, s.dir, t0, t1, s.elevation, s.yLow ?? 0));
    });
  }
  // LV-8c: a wall cap stands on the wall line; where the opening reaches that wall (just inside it) the cap is removed.
  let raisedWallCaps: MeshData[] | undefined;
  if (input.raisedWallCaps) {
    const capSegments = raisedWallCapSegments(poly, input.raisedAreas as never);
    if (capSegments.length !== input.raisedWallCaps.length) {
      stairwellWarn(`wall cap count mismatch (${capSegments.length} vs ${input.raisedWallCaps.length}); caps left uncut`);
    } else {
      raisedWallCaps = capSegments.flatMap((s, i): MeshData[] => {
        const ts = new Set<number>([s.from, s.to]);
        for (const p of cut)
          for (const ring of p)
            for (const v of openRing(ring)) {
              const t = (v[0] - s.start[0]) * s.dir[0] + (v[1] - s.start[1]) * s.dir[1];
              if (t > s.from + 1e-9 && t < s.to - 1e-9) ts.add(t);
            }
        const sorted = [...ts].sort((x, y) => x - y);
        const keep: [number, number][] = [];
        let removed = false;
        const inward: Vec2 = [-s.dir[1], s.dir[0]];
        for (let k = 0; k + 1 < sorted.length; k++) {
          const t0 = sorted[k]!;
          const t1 = sorted[k + 1]!;
          if (t1 - t0 < 1e-9) continue;
          const mt = (t0 + t1) / 2;
          const mx = s.start[0] + s.dir[0] * mt + inward[0] * 1e-4;
          const mz = s.start[1] + s.dir[1] * mt + inward[1] * 1e-4;
          if (inMP(cut, mx, mz)) removed = true;
          else if (keep.length && Math.abs(keep[keep.length - 1]![1] - t0) < 1e-9) keep[keep.length - 1]![1] = t1;
          else keep.push([t0, t1]);
        }
        if (!removed) return [input.raisedWallCaps![i]!];
        return keep.map(([t0, t1]) =>
          wallCapMesh({
            points: [
              [s.start[0] + s.dir[0] * t0, 0, s.start[1] + s.dir[1] * t0],
              [s.start[0] + s.dir[0] * t1, 0, s.start[1] + s.dir[1] * t1],
              [s.start[0] + s.dir[0] * t1, s.elevation, s.start[1] + s.dir[1] * t1],
              [s.start[0] + s.dir[0] * t0, s.elevation, s.start[1] + s.dir[1] * t0],
            ],
            normal: inward,
          }),
        );
      });
    }
  }
  const empty = mpArea(remaining) < 1e-9;
  return {
    floor: empty ? EMPTY_MESH() : planeFromMP(remaining, 0, true),
    floorBottom: empty ? EMPTY_MESH() : planeFromMP(remaining, -WALL_THICKNESS, false),
    floorHoleSides: holeSides(
      remaining,
      found.poly,
      input.raisedAreas.map((r) => ({ outline: raisedOutline(r as never), elevation: r.elevation })),
      found.onWall,
    ),
    raisedTops,
    raisedRisers,
    ...(raisedWallCaps ? { raisedWallCaps } : {}),
  };
}
