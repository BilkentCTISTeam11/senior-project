import earcut from 'earcut';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS, mergeMeshData, type MeshData } from './extrude';
import { isDollhouseDrawable, type DollhouseInput, type DollhouseRoomGeometry, type DollhouseSpace } from './homeDollhouse';
import { homeStairs, type HomeStair } from './homeStairs';
import { GARDEN_PLATE_LIFT, isGardenSpace, isOutdoorSpace } from './outdoorSpaces';
import { offsetPolygon } from './offset';
import {
  closeWithGaps,
  convexHull,
  differenceMulti,
    normalisePoly,
  offsetMulti,
  offsetRing,
  polyArea,
  unionMulti,
  type MultiPoly2,
} from './offsetRing';
import { ensureCounterClockwise, signedArea } from './polygon';
import type { SharedWallBody } from './sharedWalls';
import { sharedBodyMesh } from './sharedWallsView';

/**
 * P3-3e C2: the closed home as approximate massing (pure). Everything is in the home frame, metres, +Y up. NOT a survey:
 * the wall thickness is the engine constant `WALL_THICKNESS` and the roof is flat. Stage 1 of the overview draws the
 * shell on top of the baked rooms (`bakeHomeLevels`).
 *
 * Per level (ordered by floor elevation, then `sortOrder`; levels without a drawable indoor room get no outline, cap or gaps):
 * - `outline`: union of the placed indoor room polygons, each grown by `WALL_THICKNESS` (the walls' outer faces);
 * - `closed`: the outline closed over gaps narrower than `2 * SHELL_CLOSE` with holes under `SHELL_MIN_HOLE_AREA` filled;
 * - `gaps = closed - outline`: prisms with side faces only on the closed boundary;
 * - `cap`: the level's roof / terrace slab, `SHELL_CAP_THICKNESS` thick (top face and edge faces, no underside);
 * - `topUps`: faces closing the slit between a lower wall's top and the cap bottom on boundary edges;
 * - `windows` / `doors`: dark rectangles on outline walls, `SHELL_OPENING_PROUD` proud of the wall face;
 * - `outdoor`: slab and 1.10 m parapet of OUTDOOR spaces, which are not part of the outline.
 * Outdoor spaces: see `outdoorSpaces.ts` (`kind` OUTDOOR or `roomType` OUTDOOR / TERRACE / GARDEN). A GARDEN is drawn as a flat
 * plate on the ground (no slab edge, no parapet), never as a slab with a parapet.
 */
export const SHELL_CLOSE = 0.15;
/** Added to the closing distance so a gap of exactly `2 * SHELL_CLOSE` (wings 0.5 m apart leave 0.3 m between their walls) closes reliably. */
const CLOSE_MARGIN = 0.002;
export const SHELL_MIN_HOLE_AREA = 2;
export const SHELL_CAP_THICKNESS = 0.2;
export const SHELL_PARAPET_HEIGHT = 1.1;
export const SHELL_OPENING_PROUD = 0.01;
/** The upper outline is shrunk by this much before it is cut from the cap below, so the cap tucks under the upper walls. */
const UPPER_OVERLAP = 0.05;
/** Above this the room counts as reaching into the next level (double height, split stair halls). */
export const TALL_MARGIN = 0.05;
const GROUND_MARGIN = 3;
/**
 * Cap top faces sit this much above the wall tops they meet and the cap's edge faces this much outside the walls' outer
 * face, so no two faces of the shell and the baked rooms are coplanar (no z-fighting, no renderer polygon offset needed).
 * `capTopY` / `capBottomY` stay the logical heights; only the cap mesh is lifted.
 */
export const SHELL_CAP_LIFT = 0.003;
/** Rooms with a footprint under this (m2) are left out of the shell (zero-area or collinear polygons). */
const MIN_ROOM_AREA = 1e-4;

export { isGardenSpace, isOutdoorSpace, GARDEN_PLATE_LIFT } from './outdoorSpaces';

const finite = (n: number) => Number.isFinite(n);

/** Dev-only diagnostic for the fallbacks that keep the shell drawable. */
function shellWarn(msg: string, err?: unknown): void {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'production') return;
  console.warn(`[homeShell] ${msg}`, err ?? '');
}

// ───────────────────────────── level data ─────────────────────────────

type V3 = [number, number, number];

export interface RoomInfo {
  space: DollhouseSpace;
  /** Floor polygon in the home frame, counter-clockwise; index i = wall i of `wallsOf(ensureCounterClockwise(polygon))`. */
  poly: Vec2[];
  /** The polygon grown by the wall thickness: its edge i is wall i's outer face. */
  grown: Vec2[];
  y0: number;
  top: number;
  outdoor: boolean;
}

export function roomInfo(s: DollhouseSpace, levelElevation: number): RoomInfo {
  const ccw = ensureCounterClockwise(s.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const poly = ccw.map((p) => {
    const h = spaceToHome(s, levelElevation, p);
    return [h.x, h.z] as Vec2;
  });
  const y0 = levelElevation + s.elevation;
  return { space: s, poly, grown: offsetPolygon(poly, WALL_THICKNESS), y0, top: y0 + s.room.ceilingHeight, outdoor: isOutdoorSpace(s) };
}

/** A zero-area or collinear footprint cannot carry a wall ring; the shell leaves such rooms out. */
export const hasFootprint = (r: RoomInfo): boolean => Math.abs(signedArea(r.poly)) > MIN_ROOM_AREA;

export interface LevelOutline {
  /** Union of the grown room polygons (or the grown polygons as they are, possibly overlapping, when even that union failed). */
  outline: MultiPoly2;
  closed: MultiPoly2;
  gaps: MultiPoly2;
  /** True when a clipping step threw: the grow-only outline (no closing, no gaps), or after a failed union the biggest room as `closed`. */
  fallback: boolean;
}

/** True when no two non-adjacent edges of the ring properly cross (O(n^2); the caller keeps n small). */
function ringIsSimple(ring: readonly Vec2[]): boolean {
  const n = ring.length;
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!, q = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const r = ring[j]!, t = ring[(j + 1) % n]!;
      if (side(p, q, r) * side(p, q, t) < 0 && side(r, t, p) * side(r, t, q) < 0) return false;
    }
  }
  return true;
}

/**
 * One room's floor polygon grown by the wall thickness, cleaned (a slot narrower than twice the thickness fills in). A room
 * whose plain mitre offset is a simple ring with every edge still pointing the same way is used as it is (the common case,
 * and far cheaper); anything else goes through `offsetRing`, which is exact for notches and necks.
 */
function grownRoom(poly: readonly Vec2[]): MultiPoly2 {
  try {
    if (poly.length <= 120) {
      const mitre = offsetPolygon(poly, WALL_THICKNESS);
      const n = poly.length;
      const forward = poly.every((p, i) => {
        const q = poly[(i + 1) % n]!, a = mitre[i]!, b = mitre[(i + 1) % n]!;
        return (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) > 1e-9;
      });
      if (forward && ringIsSimple(mitre) && mitre.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1]))) {
        const clean = normalisePoly([mitre]);
        if (clean.length > 0) return [clean];
      }
    }
    return offsetRing(poly, WALL_THICKNESS);
  } catch (e) {
    shellWarn('room offset failed; the plain mitre offset is used', e);
    return [normalisePoly([offsetPolygon(poly, WALL_THICKNESS)])].filter((p) => p.length > 0);
  }
}

/** `polys`: the rooms' floor polygons in the home frame (indoor, placed). */
function outlineOf(polys: readonly (readonly Vec2[])[]): LevelOutline {
  if (polys.length === 0) return { outline: [], closed: [], gaps: [], fallback: false };
  const parts = polys.map((p) => grownRoom(p)).filter((p) => p.length > 0);
  if (parts.length === 0) return { outline: [], closed: [], gaps: [], fallback: false };
  let outline: MultiPoly2;
  try {
    outline = unionMulti(parts);
  } catch (e) {
    // The rooms may overlap, so they cannot all be the closed outline (the cap would be drawn twice over the overlap):
    // keep the biggest room as the closed outline and the rooms as they are as the outline. Marked `fallback`.
    shellWarn('room union failed; the biggest room is the closed outline', e);
    const raw = parts.flat();
    const biggest = raw.reduce((a, b) => (polyArea(b) > polyArea(a) ? b : a));
    return { outline: raw, closed: [biggest], gaps: [], fallback: true };
  }
  try {
    const { closed, gaps } = closeWithGaps(outline, SHELL_CLOSE + CLOSE_MARGIN, SHELL_MIN_HOLE_AREA);
    return { outline, closed, gaps, fallback: false };
  } catch (e) {
    shellWarn('closing failed; the grow-only outline is used', e);
    return { outline, closed: outline, gaps: [], fallback: true };
  }
}

/** The outline, closed outline and gaps of one level (placed, drawable, indoor spaces). Empty when the level has none. */
export function levelOutline(input: Pick<DollhouseInput, 'levels' | 'spaces'>, levelId: string): LevelOutline {
  const level = input.levels.find((l) => l.id === levelId);
  if (!level || !finite(level.elevation)) return outlineOf([]);
  const polys = input.spaces
    .filter((s) => s.levelId === levelId && isDollhouseDrawable(s, input.levels) && !isOutdoorSpace(s))
    .map((s) => roomInfo(s, level.elevation))
    .filter(hasFootprint)
    .map((r) => r.poly);
  return outlineOf(polys);
}

// ───────────────────────────── mesh builder ─────────────────────────────

const EMPTY = (): MeshData => ({ positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) });

class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  private vertex(p: V3, n: V3, u: number, v: number): number {
    const i = this.pos.length / 3;
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    return i;
  }

  /** A planar quad given in perimeter order, wound so that its front faces along `normal` (a unit vector). */
  quad(a: V3, b: V3, c: V3, d: V3, normal: V3, uv: [number, number][]): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    const forward = gx * normal[0] + gy * normal[1] + gz * normal[2] >= 0;
    const i = [a, b, c, d].map((p, k) => this.vertex(p, normal, uv[k]![0], uv[k]![1])) as [number, number, number, number];
    if (forward) this.idx.push(i[0], i[1], i[2], i[0], i[2], i[3]);
    else this.idx.push(i[0], i[2], i[1], i[0], i[3], i[2]);
  }

  /** A vertical strip along the segment `a`-`b` (XZ) between heights `y0` and `y1`, facing `normal` (XZ unit vector). */
  wall(a: Vec2, b: Vec2, y0: number, y1: number, normal: Vec2): void {
    if (!(y1 - y0 > 1e-6) || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    this.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], [normal[0], 0, normal[1]], [[0, y0], [len, y0], [len, y1], [0, y1]]);
  }

  /** The multi-polygon (holes via earcut) as a horizontal face at `y`, facing up or down. UVs = x / z. */
  plane(mp: MultiPoly2, y: number, up: boolean): void {
    for (const poly of mp) {
      const flat: number[] = [];
      const holes: number[] = [];
      let count = 0;
      poly.forEach((ring, ri) => {
        if (ri > 0) holes.push(count);
        for (const [x, z] of ring) flat.push(x, z);
        count += ring.length;
      });
      const base = this.pos.length / 3;
      const n: V3 = [0, up ? 1 : -1, 0];
      for (let i = 0; i < flat.length; i += 2) this.vertex([flat[i]!, y, flat[i + 1]!], n, flat[i]!, flat[i + 1]!);
      const tris = earcut(flat, holes.length ? holes : null, 2);
      for (let i = 0; i + 2 < tris.length; i += 3) {
        const a = tris[i]!, b = tris[i + 1]!, c = tris[i + 2]!;
        const cr = (flat[b * 2 + 1]! - flat[a * 2 + 1]!) * (flat[c * 2]! - flat[a * 2]!) - (flat[b * 2]! - flat[a * 2]!) * (flat[c * 2 + 1]! - flat[a * 2 + 1]!);
        if (Math.abs(cr) < 1e-14) continue;
        // 3D normal y of (a, b, c) is `cr`: positive faces up.
        const flip = up ? cr < 0 : cr > 0;
        this.idx.push(base + a, base + (flip ? c : b), base + (flip ? b : c));
      }
    }
  }

  build(): MeshData {
    if (this.pos.length === 0) return EMPTY();
    return { positions: new Float32Array(this.pos), normals: new Float32Array(this.nor), uvs: new Float32Array(this.uv), indices: new Uint32Array(this.idx) };
  }
}

/** Vertical faces on every edge of the rings, facing away from the region (right normal of region-oriented rings). */
function sides(b: Builder, mp: MultiPoly2, y0: number, y1: number): void {
  for (const poly of mp) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l < 1e-6) continue;
        b.wall(p, q, y0, y1, [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]);
      }
    }
  }
}

type Edge = readonly [Vec2, Vec2];
const edgesOf = (mp: MultiPoly2): Edge[] => mp.flatMap((poly) => poly.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!] as Edge)));

/**
 * The parts `[s0, s1]` (metres from `a`) of the segment `a`-`b` that lie on the given edges: edges within `tol` of the
 * segment's line at both ends (so parallel within about `tol / length`) and overlapping it. Merged and sorted.
 */
/** The parts of the sorted, disjoint intervals `a` that no interval of `b` covers. */
function subtractIntervals(a: readonly [number, number][], b: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [lo, hi] of a) {
    let at = lo;
    for (const [c, d] of b) {
      if (d <= at + 1e-4) continue;
      if (c >= hi - 1e-4) break;
      if (c > at + 1e-4) out.push([at, c]);
      at = Math.max(at, d);
    }
    if (hi - at > 1e-4) out.push([at, hi]);
  }
  return out;
}

/** The cap's edge faces sit `SHELL_CAP_LIFT` outside the boundary; compare within a little more than that. */
const CAP_EDGE_TOL = 0.01;

function boundaryIntervals(a: Vec2, b: Vec2, edges: readonly Edge[], tol: number): [number, number][] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6) return [];
  const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
  const out: [number, number][] = [];
  const minX = Math.min(a[0], b[0]) - tol, maxX = Math.max(a[0], b[0]) + tol;
  const minZ = Math.min(a[1], b[1]) - tol, maxZ = Math.max(a[1], b[1]) + tol;
  for (const [c, d] of edges) {
    // Bounding-box prefilter: an edge within `tol` of the segment has a box that meets the segment's box grown by `tol`.
    if (Math.max(c[0], d[0]) < minX || Math.min(c[0], d[0]) > maxX || Math.max(c[1], d[1]) < minZ || Math.min(c[1], d[1]) > maxZ) continue;
    const pc = ux * (c[1] - a[1]) - uz * (c[0] - a[0]);
    const pd = ux * (d[1] - a[1]) - uz * (d[0] - a[0]);
    if (Math.abs(pc) > tol || Math.abs(pd) > tol) continue;
    const sc = ux * (c[0] - a[0]) + uz * (c[1] - a[1]);
    const sd = ux * (d[0] - a[0]) + uz * (d[1] - a[1]);
    const lo = Math.max(0, Math.min(sc, sd));
    const hi = Math.min(len, Math.max(sc, sd));
    if (hi - lo > 1e-4) out.push([lo, hi]);
  }
  out.sort((p, q) => p[0] - q[0]);
  const merged: [number, number][] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 1e-3) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}

const along = (a: Vec2, b: Vec2, s: number): Vec2 => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [a[0] + ((b[0] - a[0]) / l) * s, a[1] + ((b[1] - a[1]) / l) * s];
};
const outwardOf = (a: Vec2, b: Vec2): Vec2 => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
};
/** The lower median: an actual floor height of the level, never the mean of two. */
export const lowerMedian = (v: number[]): number => [...v].sort((x, y) => x - y)[(v.length - 1) >> 1]!;

// ───────────────────────────── the shell ─────────────────────────────

export interface HomeShellLevel {
  levelId: string;
  sortOrder: number;
  /** Lower median floor height of the level's indoor rooms (home frame). */
  floorY: number;
  /** Underside of the lowest floor slab of the level. */
  baseY: number;
  capTopY: number;
  capBottomY: number;
  outline: MultiPoly2;
  closed: MultiPoly2;
  gaps: MultiPoly2;
  /** The region the cap covers (closed outline minus the upper level, taller rooms and stairwells). */
  capRegion: MultiPoly2;
  /** A clipping step threw: the outline / cap fell back (see `levelOutline`, `capRegion`). */
  approximate: boolean;
  cap: MeshData;
  gapSides: MeshData;
  topUps: MeshData;
  windows: MeshData;
  doors: MeshData;
  outdoor: MeshData;
}

export interface HomeShell {
  levels: HomeShellLevel[];
  /** The lowest level's closed outline grown by 3 m, a horizontal face facing up; null without an indoor room. */
  ground: MeshData | null;
  /** Spaces with `placed === false`: stage 1 says "N rooms are not placed yet". Never part of the shell. */
  unplaced: number;
  /** Triangles of every shell mesh (without the baked rooms). */
  triangles: number;
}

export interface HomeShellOptions {
  /** Stairs of the home (`homeStairs(input, isDollhouseDrawable)`); computed when omitted. */
  stairs?: readonly HomeStair[];
}

const trianglesOf = (m: MeshData | null): number => (m ? m.indices.length / 3 : 0);

/** Approximate massing of the closed home. Pure; never throws for a clipping failure (it falls back, see `approximate`). */
export function homeShellMeshes(input: DollhouseInput, options: HomeShellOptions = {}): HomeShell {
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const unplaced = input.spaces.filter((s) => !s.placed).length;
  // Bottom to top by floor elevation; `sortOrder` only breaks ties (a `sortOrder` that disagrees with the elevations is data noise).
  const levelsSorted = [...input.levels].filter((l) => finite(l.elevation)).sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder);
  const rankOf = new Map(levelsSorted.map((l, i) => [l.id, i]));

  const infos = new Map<string, RoomInfo[]>();
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    const info = roomInfo(s, elevationOf.get(s.levelId)!);
    if (!hasFootprint(info)) continue;
    const list = infos.get(s.levelId) ?? [];
    list.push(info);
    infos.set(s.levelId, list);
  }

  interface Work {
    level: (typeof levelsSorted)[number];
    indoor: RoomInfo[];
    outdoors: RoomInfo[];
    out: LevelOutline;
    floorY: number;
    baseY: number;
    maxTop: number;
  }
  const work: Work[] = [];
  for (const level of levelsSorted) {
    const all = infos.get(level.id) ?? [];
    const indoor = all.filter((r) => !r.outdoor);
    const outdoors = all.filter((r) => r.outdoor);
    if (all.length === 0) continue;
    const out = outlineOf(indoor.map((r) => r.poly));
    const reference = indoor.filter((r) => r.space.kind !== 'STAIR_HALL');
    const floors = (reference.length > 0 ? reference : indoor).map((r) => r.y0);
    work.push({
      level,
      indoor,
      outdoors,
      out,
      floorY: floors.length > 0 ? lowerMedian(floors) : level.elevation,
      baseY: indoor.length > 0 ? Math.min(...indoor.map((r) => r.y0)) - WALL_THICKNESS : level.elevation - WALL_THICKNESS,
      maxTop: indoor.length > 0 ? Math.max(...indoor.map((r) => r.top)) : level.elevation,
    });
  }

  const hasShell = (w: Work) => w.indoor.length > 0 && w.out.closed.length > 0;
  // P3-2m: the ground the garden plates lie on (a hair above the ground plate of the lowest closed level); null without a shell (the garden's own floor).
  const shellBases = work.filter(hasShell).map((w) => w.baseY);
  const groundPlateY = shellBases.length > 0 ? Math.min(...shellBases) - 0.01 + GARDEN_PLATE_LIFT : null;
  const stairs = options.stairs ?? safeStairs(input);
  const levels: HomeShellLevel[] = [];

  work.forEach((w) => {
    const closedEdges = edgesOf(w.out.closed);
    // The level that stands on this one: the shell level with the lowest floor clearly above this floor (not simply the next
    // `sortOrder`, and none for levels at the same height).
    const next = hasShell(w)
      ? work.filter((o) => o !== w && hasShell(o) && o.floorY > w.floorY + 0.05).reduce<Work | undefined>((a, o) => (!a || o.floorY < a.floorY ? o : a), undefined)
      : undefined;
    let approximate = w.out.fallback;

    // Cap: a terrace (next level's floor - 0.1) when a smaller level stands on it and the bulk of this level (by floor area)
    // stays below the next floor; else a flat roof at the highest ceiling over the whole outline (split levels whose rooms
    // reach past the next floor, such as 2.9 m ceilings on 2.8 m spacing, would otherwise lose their roof).
    let capTop = w.maxTop;
    let terrace = false;
    if (next && next.floorY - WALL_THICKNESS - SHELL_CAP_THICKNESS >= w.floorY + 0.5) {
      const total = w.indoor.reduce((sum, r) => sum + Math.abs(signedArea(r.poly)), 0);
      const low = w.indoor.filter((r) => r.top <= next.floorY + TALL_MARGIN).reduce((sum, r) => sum + Math.abs(signedArea(r.poly)), 0);
      if (low >= total * 0.5 - 1e-9) {
        capTop = next.floorY - WALL_THICKNESS;
        terrace = true;
      }
    }
    const capBottom = capTop - SHELL_CAP_THICKNESS;

    let capRegion: MultiPoly2 = w.out.closed;
    if (hasShell(w) && terrace && next) {
      try {
        const tall: MultiPoly2 = w.indoor.filter((r) => r.top > next.floorY + TALL_MARGIN).map((r) => [r.poly]);
        const rings: MultiPoly2 = stairs
          .filter((s) => s.layout && s.params && s.lowerLevelId !== null && s.upperLevelId !== null && levelCrosses(rankOf, s.lowerLevelId, s.upperLevelId, w.level.id))
          .flatMap((s) => s.stairwell.map((r) => [r]));
        const upper = offsetMulti(next.out.closed, -UPPER_OVERLAP);
        capRegion = differenceMulti(w.out.closed, upper, tall, rings);
      } catch (e) {
        shellWarn(`cap subtraction failed on level ${w.level.id}; the cap covers the whole outline`, e);
        capRegion = w.out.closed;
        approximate = true;
      }
    }

    const cap = new Builder();
    const gapSides = new Builder();
    const topUps = new Builder();
    const windows = new Builder();
    const doors = new Builder();
    const outdoor = new Builder();

    if (hasShell(w)) {
      // Lifted 3 mm over the wall tops and pushed 3 mm out of the walls' outer face (see `SHELL_CAP_LIFT`).
      const capShape = growRegion(capRegion, SHELL_CAP_LIFT);
      cap.plane(capShape, capTop + SHELL_CAP_LIFT, true);
      sides(cap, capShape, capBottom, capTop + SHELL_CAP_LIFT);

      // E22f: where the next storey stands over the cap (it is subtracted from `capRegion`) the cap draws no edge faces, which left a
      // slit of the cap's thickness between a lower outer wall and the upper slab whenever the upper room overhangs the outline
      // (a horizontal view saw straight into the lower storey). Such boundary stretches are closed over the cap's own height.
      const capEdges = terrace ? edgesOf(growRegion(capRegion, SHELL_CAP_LIFT)) : null;
      const openOfCap = (p: Vec2, q: Vec2, intervals: [number, number][]): [number, number][] =>
        capEdges ? subtractIntervals(intervals, boundaryIntervals(p, q, capEdges, CAP_EDGE_TOL)) : [];

      // Gaps: side faces only on the edges that lie on the closed boundary.
      for (const poly of w.out.gaps) {
        for (const ring of poly) {
          for (let i = 0; i < ring.length; i++) {
            const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
            if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6) continue;
            const n = outwardOf(p, q);
            const ivs = boundaryIntervals(p, q, closedEdges, 1e-3);
            for (const [s0, s1] of ivs) gapSides.wall(along(p, q, s0), along(p, q, s1), w.baseY, capBottom, n);
            for (const [s0, s1] of openOfCap(p, q, ivs)) gapSides.wall(along(p, q, s0), along(p, q, s1), capBottom, capTop + SHELL_CAP_LIFT, n);
          }
        }
      }

      for (const r of w.indoor) {
        const n = r.poly.length;
        for (let i = 0; i < n; i++) {
          const g0 = r.grown[i]!, g1 = r.grown[(i + 1) % n]!;
          if (Math.hypot(g1[0] - g0[0], g1[1] - g0[1]) < 1e-6) continue;
          const out = outwardOf(g0, g1);
          const intervals = boundaryIntervals(g0, g1, closedEdges, 1e-3);
          if (intervals.length === 0) continue;
          // Wall top-ups: close the slit between this wall's top and the cap bottom.
          if (r.top < capBottom - 1e-3) {
            for (const [s0, s1] of intervals) topUps.wall(along(g0, g1, s0), along(g0, g1, s1), r.top, capBottom, out);
          }
          for (const [s0, s1] of openOfCap(g0, g1, intervals)) {
            const from = Math.max(r.top, capBottom);
            if (from < capTop + SHELL_CAP_LIFT - 1e-3) topUps.wall(along(g0, g1, s0), along(g0, g1, s1), from, capTop + SHELL_CAP_LIFT, out);
          }
          addOpenings(r, i, g0, g1, out, intervals, windows, doors);
        }
      }
    }

    for (const r of w.outdoors) addOutdoor(outdoor, r, closedEdges, groundPlateY);

    levels.push({
      levelId: w.level.id,
      sortOrder: w.level.sortOrder,
      floorY: w.floorY,
      baseY: w.baseY,
      capTopY: capTop,
      capBottomY: capBottom,
      outline: w.out.outline,
      closed: w.out.closed,
      gaps: w.out.gaps,
      capRegion: hasShell(w) ? capRegion : [],
      approximate,
      cap: cap.build(),
      gapSides: gapSides.build(),
      topUps: topUps.build(),
      windows: windows.build(),
      doors: doors.build(),
      outdoor: outdoor.build(),
    });
  });

  let ground: MeshData | null = null;
  const shells = levels.filter((l) => l.closed.length > 0);
  if (shells.length > 0) {
    const lowest = shells.reduce((a, b) => (b.baseY < a.baseY ? b : a));
    const b = new Builder();
    b.plane(groundRegion(lowest.closed), lowest.baseY - 0.01, true);
    ground = b.build();
  }

  const triangles =
    levels.reduce((s, l) => s + trianglesOf(l.cap) + trianglesOf(l.gapSides) + trianglesOf(l.topUps) + trianglesOf(l.windows) + trianglesOf(l.doors) + trianglesOf(l.outdoor), 0) +
    trianglesOf(ground);
  return { levels, ground, unplaced, triangles };
}

/**
 * E31: the ground under one level when that level is looked at on its own (the overview's level and room stages put the chosen
 * level ON the ground instead of leaving it in the air above the plate of the lowest level).
 * Both meshes lie at the base ground height (the caller raises them to the level); `plate` is the ground plate with a hole at
 * every stairwell that arrives on the level, so the stair is seen going down through it; `occluder` is a far larger plane with
 * the plate's outline cut out of it, to be drawn depth-only: with it nothing below the ground shows beside the plate, the
 * stair is seen through its hole only.
 */
export interface HomeLevelGround {
  levelId: string;
  plate: MeshData;
  occluder: MeshData;
}

/** The occluder reaches this far beyond the plate's box, metres (a camera 15 degrees above the horizon sees 4 m of depth within it). */
const OCCLUDER_MARGIN = 60;

/**
 * The grounds of the levels that stand above the base ground (`shell.levels` with a `baseY` above the lowest one's): see
 * `HomeLevelGround`. Empty without a ground plate. A clipping failure keeps the plate whole (no hole) for that level.
 */
export function homeLevelGrounds(input: DollhouseInput, shell: HomeShell, options: HomeShellOptions = {}): HomeLevelGround[] {
  const shells = shell.levels.filter((l) => l.closed.length > 0);
  if (!shell.ground || shells.length === 0) return [];
  const lowest = shells.reduce((a, b) => (b.baseY < a.baseY ? b : a));
  const y = lowest.baseY - 0.01;
  const region = groundRegion(lowest.closed);
  const ring = region[0]![0]!;
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs) - OCCLUDER_MARGIN, Math.max(...xs) + OCCLUDER_MARGIN, Math.min(...zs) - OCCLUDER_MARGIN, Math.max(...zs) + OCCLUDER_MARGIN];
  let around: MultiPoly2;
  try {
    around = differenceMulti([[[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]]], region);
  } catch (e) {
    shellWarn('ground occluder failed; the levels keep the plain plate', e);
    return [];
  }
  const occluder = new Builder();
  occluder.plane(around, y, true);
  const occluderMesh = occluder.build();
  const stairs = options.stairs ?? safeStairs(input);
  const out: HomeLevelGround[] = [];
  for (const level of shell.levels) {
    if (!(level.baseY > lowest.baseY + 1e-3)) continue;
    const rings: MultiPoly2 = stairs
      .filter((s) => s.layout && s.params && s.upperLevelId === level.levelId)
      .flatMap((s) => s.stairwell.filter((r) => r.length >= 3).map((r) => [r]));
    let holed = region;
    if (rings.length > 0) {
      try {
        holed = differenceMulti(region, rings);
      } catch (e) {
        shellWarn(`ground hole failed on level ${level.levelId}; the plate stays whole`, e);
      }
    }
    const plate = new Builder();
    plate.plane(holed, y, true);
    out.push({ levelId: level.levelId, plate: plate.build(), occluder: occluderMesh });
  }
  return out;
}

function safeStairs(input: DollhouseInput): HomeStair[] {
  try {
    return homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
  } catch (e) {
    shellWarn('stairs failed; the caps keep their stairwells closed', e);
    return [];
  }
}

/** Does a stair from `lowerId` to `upperId` pass through level `levelId` (its rank is from the lower level up to below the upper one)? */
function levelCrosses(rank: ReadonlyMap<string, number>, lowerId: string, upperId: string, levelId: string): boolean {
  const lo = rank.get(lowerId), up = rank.get(upperId), here = rank.get(levelId);
  return lo !== undefined && up !== undefined && here !== undefined && lo <= here && here < up;
}

/** Every ring moved `d` metres away from the region (outer rings out, holes in) by plain mitres; for tiny `d` only. */
function growRegion(mp: MultiPoly2, d: number): MultiPoly2 {
  return mp.map((poly) => poly.map((ring) => offsetPolygon(ring, d)));
}

/**
 * The ground plate: the convex hull of the lowest closed outline grown by 3 m. A hull grows trivially (one mitre per
 * vertex) whereas the union of one 3 m quad per edge explodes on outlines with many short edges (round rooms); the plate is
 * a backdrop, so courtyards are not carved out and notches are filled.
 */
function groundRegion(closed: MultiPoly2): MultiPoly2 {
  const points = closed.flatMap((p) => p[0]!);
  let hull = convexHull(points);
  if (hull.length < 3 || Math.abs(signedArea(hull)) < 1e-9) {
    const xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    hull = [[x0, z0], [x1, z0], [x1, z1 + 1e-3], [x0, z1 + 1e-3]];
  }
  return [[offsetPolygon(hull, GROUND_MARGIN)]];
}

/** Dark rectangles on the outer face of wall `i` for its WINDOW and DOOR openings that lie on the boundary. */
function addOpenings(r: RoomInfo, i: number, g0: Vec2, g1: Vec2, out: Vec2, intervals: readonly [number, number][], windows: Builder, doors: Builder): void {
  const h0 = r.poly[i]!, h1 = r.poly[(i + 1) % r.poly.length]!;
  const wallLen = Math.hypot(h1[0] - h0[0], h1[1] - h0[1]);
  if (wallLen < 1e-6) return;
  const ux = (h1[0] - h0[0]) / wallLen, uz = (h1[1] - h0[1]) / wallLen;
  const gl = Math.hypot(g1[0] - g0[0], g1[1] - g0[1]);
  for (const o of r.space.room.openings) {
    if (o.wallIndex !== i || (o.type !== 'WINDOW' && o.type !== 'DOOR')) continue;
    const s0 = Math.max(0, o.offset);
    const s1 = Math.min(wallLen, o.offset + o.width);
    const yLo = r.y0 + Math.max(0, o.sillHeight); // a negative sill would reach below the floor
    const yHi = Math.min(r.y0 + o.sillHeight + o.height, r.top);
    if (!(s1 - s0 > 0.05) || !(yHi - yLo > 0.05)) continue;
    // Opening ends on the outer face (offset from the inner wall start along the wall, then out by the wall thickness).
    const a: Vec2 = [h0[0] + ux * s0 + out[0] * WALL_THICKNESS, h0[1] + uz * s0 + out[1] * WALL_THICKNESS];
    const b: Vec2 = [h0[0] + ux * s1 + out[0] * WALL_THICKNESS, h0[1] + uz * s1 + out[1] * WALL_THICKNESS];
    // On the boundary only when the whole opening lies inside one boundary interval of the outer face.
    const t0 = (a[0] - g0[0]) * ((g1[0] - g0[0]) / gl) + (a[1] - g0[1]) * ((g1[1] - g0[1]) / gl);
    const t1 = (b[0] - g0[0]) * ((g1[0] - g0[0]) / gl) + (b[1] - g0[1]) * ((g1[1] - g0[1]) / gl);
    if (!intervals.some(([lo, hi]) => Math.min(t0, t1) >= lo - 1e-3 && Math.max(t0, t1) <= hi + 1e-3)) continue;
    const pa: Vec2 = [a[0] + out[0] * SHELL_OPENING_PROUD, a[1] + out[1] * SHELL_OPENING_PROUD];
    const pb: Vec2 = [b[0] + out[0] * SHELL_OPENING_PROUD, b[1] + out[1] * SHELL_OPENING_PROUD];
    (o.type === 'WINDOW' ? windows : doors).wall(pa, pb, yLo, yHi, out);
  }
}

/**
 * An outdoor space: its slab (top face and edge faces) and a parapet except where it meets the building. The parapet is one
 * wall thickness thick and stands inside the slab edge (its outer face is the slab's edge plane, so it never overhangs the
 * slab); where it ends in the open it is closed by an end face.
 */
function addOutdoor(b: Builder, r: RoomInfo, closedEdges: readonly Edge[], groundPlateY: number | null): void {
  const poly = r.poly;
  const n = poly.length;
  if (isGardenSpace(r.space)) {
    // P3-2m: a garden is a flat plate on the ground: no slab edge, no parapet (it does not cantilever and nothing guards it).
    b.plane([[poly]], groundPlateY ?? r.y0 + GARDEN_PLATE_LIFT, true);
    return;
  }
  b.plane([[poly]], r.y0, true);
  const pTop = r.y0 + SHELL_PARAPET_HEIGHT;
  // The inner face of the parapet at the polygon's vertices: the polygon shrunk by the wall thickness (mitred).
  const inner = offsetPolygon(poly, -WALL_THICKNESS);
  const outs: (Vec2 | null)[] = [];
  const frees: [number, number][][] = [];
  for (let i = 0; i < n; i++) {
    const p = poly[i]!, q = poly[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-6) {
      outs.push(null);
      frees.push([]);
      continue;
    }
    outs.push(outwardOf(p, q));
    b.wall(p, q, r.y0 - WALL_THICKNESS, r.y0, outs[i]!);
    // Where the edge runs along the building (within 15 cm of the closed boundary) there is no parapet: a door opens onto it.
    const free: [number, number][] = [];
    let cursor = 0;
    for (const [s0, s1] of boundaryIntervals(p, q, closedEdges, 0.15)) {
      if (s0 > cursor + 1e-3) free.push([cursor, s0]);
      cursor = Math.max(cursor, s1);
    }
    if (cursor < len - 1e-3) free.push([cursor, len]);
    frees.push(free);
  }
  for (let i = 0; i < n; i++) {
    const out = outs[i];
    if (!out) continue;
    const p = poly[i]!, q = poly[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const prevFree = frees[(i + n - 1) % n]!;
    const nextFree = frees[(i + 1) % n]!;
    // A free interval that touches a vertex continues into the neighbouring edge when that edge is free there too.
    const joinedAtStart = prevFree.length > 0 && prevFree[prevFree.length - 1]![1] >= Math.hypot(poly[i]![0] - poly[(i + n - 1) % n]![0], poly[i]![1] - poly[(i + n - 1) % n]![1]) - 1e-3;
    const joinedAtEnd = nextFree.length > 0 && nextFree[0]![0] <= 1e-3;
    for (const [s0, s1] of frees[i]!) {
      const a = along(p, q, s0), c = along(p, q, s1);
      // Round a corner the inner face follows the mitre of the shrunk polygon; an open end is cut square to the edge.
      const startJoined = s0 <= 1e-6 && joinedAtStart, endJoined = s1 >= len - 1e-6 && joinedAtEnd;
      const a2: Vec2 = startJoined ? inner[i]! : [a[0] - out[0] * WALL_THICKNESS, a[1] - out[1] * WALL_THICKNESS];
      const c2: Vec2 = endJoined ? inner[(i + 1) % n]! : [c[0] - out[0] * WALL_THICKNESS, c[1] - out[1] * WALL_THICKNESS];
      b.wall(a, c, r.y0, pTop, out);
      b.wall(a2, c2, r.y0, pTop, [-out[0], -out[1]]);
      b.quad([a[0], pTop, a[1]], [c[0], pTop, c[1]], [c2[0], pTop, c2[1]], [a2[0], pTop, a2[1]], [0, 1, 0], [[a[0], a[1]], [c[0], c[1]], [c2[0], c2[1]], [a2[0], a2[1]]]);
      // End faces where the parapet stops in the open (not where it carries on round the corner).
      if (!startJoined) endFace(b, a, a2, r.y0, pTop, [-(c[0] - a[0]), -(c[1] - a[1])]);
      if (!endJoined) endFace(b, c, c2, r.y0, pTop, [c[0] - a[0], c[1] - a[1]]);
    }
  }
}

/** A vertical face between the outer point `o` and the inner point `i` of a parapet end, facing along `dir` (XZ). */
function endFace(b: Builder, o: Vec2, i: Vec2, y0: number, y1: number, dir: Vec2): void {
  const l = Math.hypot(dir[0], dir[1]);
  const w = Math.hypot(i[0] - o[0], i[1] - o[1]);
  if (l < 1e-9 || w < 1e-6) return;
  b.quad([o[0], y0, o[1]], [i[0], y0, i[1]], [i[0], y1, i[1]], [o[0], y1, o[1]], [dir[0] / l, 0, dir[1] / l], [[0, y0], [w, y0], [w, y1], [0, y1]]);
}

// ───────────────────────────── transforms and baked rooms ─────────────────────────────

/** A room's place in the home frame, as `DollhouseRoomGeometry.transform`. */
export interface HomeTransform {
  x: number;
  y: number;
  z: number;
  rotationY: number;
}

/** Mesh with a linear RGB colour (0..1) per vertex, for baked stage-1 meshes. */
export interface ColoredMeshData extends MeshData {
  colors: Float32Array;
}

/**
 * Moves a mesh from a room frame into the home frame: rotate about +Y by `rotationY` (the convention of
 * `spaceToHome` / `rotateY`: x' = x cos + z sin, z' = -x sin + z cos), then translate. Normals are rotated only. Indices and
 * UVs are shared with the input; extra fields (such as `colors`) are carried over.
 */
export function transformMesh<T extends MeshData>(mesh: T, t: HomeTransform): T {
  const c = Math.cos(t.rotationY), s = Math.sin(t.rotationY);
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!, y = mesh.positions[i + 1]!, z = mesh.positions[i + 2]!;
    positions[i] = x * c + z * s + t.x;
    positions[i + 1] = y + t.y;
    positions[i + 2] = -x * s + z * c + t.z;
  }
  for (let i = 0; i < mesh.normals.length; i += 3) {
    const x = mesh.normals[i]!, z = mesh.normals[i + 2]!;
    normals[i] = x * c + z * s;
    normals[i + 1] = mesh.normals[i + 1]!;
    normals[i + 2] = -x * s + z * c;
  }
  return { ...mesh, positions, normals };
}

/** Per-kind floor tones of the home views (same hex values as the web `TONE_HEX`) and the wall / structure colours. */
export const HOME_BAKE_COLORS = {
  wall: '#dcdad5',
  structure: '#c9c6bf',
  floor: { outdoor: '#e9f0e8', corridor: '#ece7df', other: '#f7f4ef', wet: '#f0ddc8', living: '#e2ebe1' },
} as const;

export function floorToneHex(room: { kind: string; roomType: string | null }): string {
  if (isOutdoorSpace(room)) return HOME_BAKE_COLORS.floor.outdoor;
  if (room.kind === 'CORRIDOR' || room.kind === 'STAIR_HALL' || room.roomType === 'HALLWAY') return HOME_BAKE_COLORS.floor.corridor;
  if (room.kind === 'OTHER') return HOME_BAKE_COLORS.floor.other;
  if (['BATHROOM', 'WC', 'LAUNDRY', 'KITCHEN'].includes(room.roomType ?? '')) return HOME_BAKE_COLORS.floor.wet;
  return HOME_BAKE_COLORS.floor.living;
}

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];

export interface HomeBakedLevel {
  levelId: string;
  /** Wall faces, corner blocks, reveals, structures, raised-floor risers and the platforms' wall caps: wall colour (structures: structure colour). */
  walls: ColoredMeshData;
  /** Floor tops (floor tone), slab edges and undersides (wall colour). */
  slabs: ColoredMeshData;
  triangles: number;
}

export interface BakeOptions {
  /** Floor tone per room; defaults to `floorToneHex`. */
  floorHex?: (room: DollhouseRoomGeometry) => string;
  /** P3-3f: the shared wall bodies (`sharedWalls(input).bodies`) the rooms' own walls were cut for; baked into their level's walls once. */
  bodies?: readonly SharedWallBody[];
}

/**
 * Stage 1: every indoor room of the home baked into the home frame as one wall mesh and one slab mesh per level with
 * vertex colours (the floor tone is part of the slab mesh), so the closed home is a handful of draw calls. OUTDOOR rooms
 * are left out (the shell draws them as slab and parapet). Levels come out in the order of their first room.
 */
export function bakeHomeLevels(rooms: readonly DollhouseRoomGeometry[], options: BakeOptions = {}): HomeBakedLevel[] {
  const order: string[] = [];
  const groups = new Map<string, { walls: ColoredMeshData[]; slabs: ColoredMeshData[] }>();
  const wallRgb = rgb(HOME_BAKE_COLORS.wall);
  const structureRgb = rgb(HOME_BAKE_COLORS.structure);
  for (const room of rooms) {
    if (isOutdoorSpace(room)) continue;
    const tone = rgb((options.floorHex ?? floorToneHex)(room));
    const g = groups.get(room.levelId) ?? { walls: [], slabs: [] };
    if (!groups.has(room.levelId)) {
      groups.set(room.levelId, g);
      order.push(room.levelId);
    }
    const p = room.parts;
    const put = (list: ColoredMeshData[], m: MeshData, color: [number, number, number]) => {
      if (m.indices.length === 0) return;
      const t = transformMesh(m, room.transform);
      const colors = new Float32Array((m.positions.length / 3) * 3);
      for (let i = 0; i < colors.length; i += 3) {
        colors[i] = color[0];
        colors[i + 1] = color[1];
        colors[i + 2] = color[2];
      }
      list.push({ positions: t.positions, normals: t.normals, uvs: m.uvs, indices: m.indices, colors });
    };
    for (const w of p.walls) {
      // A `WallMesh` carries its inner face in its own arrays; the other faces hang off it.
      for (const m of [w as MeshData, w.outer, w.cap, w.startCap, w.endCap, w.reveals]) put(g.walls, m, wallRgb);
    }
    for (const c of p.corners) {
      put(g.walls, c.prev, wallRgb);
      put(g.walls, c.next, wallRgb);
      put(g.slabs, c.floor, tone);
      put(g.slabs, c.floorPrevSide, wallRgb);
      put(g.slabs, c.floorNextSide, wallRgb);
    }
    for (const s of p.structures) {
      put(g.walls, s.sides, structureRgb);
      put(g.walls, s.top, structureRgb);
    }
    for (const m of p.raisedRisers) put(g.walls, m, wallRgb);
    // LV-8c: a platform's caps lie on the walls' inner faces: with the walls (wall colour), so they fade and clip with them and leave no strip behind.
    for (const m of p.raisedWallCaps ?? []) put(g.walls, m, wallRgb);
    put(g.slabs, p.floor, tone);
    put(g.slabs, p.floorEdge, wallRgb);
    put(g.slabs, p.floorBottom, wallRgb);
    for (const b of p.floorBands) {
      put(g.slabs, b.mesh, tone);
      put(g.slabs, b.side, wallRgb);
    }
    for (const m of p.raisedTops) put(g.slabs, m, tone);
    if (p.floorHoleSides) put(g.slabs, p.floorHoleSides, wallRgb);
  }
  for (const body of options.bodies ?? []) {
    const g = groups.get(body.levelId);
    if (!g) continue;
    const m = sharedBodyMesh(body);
    if (m.indices.length === 0) continue;
    const colors = new Float32Array((m.positions.length / 3) * 3);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = wallRgb[0];
      colors[i + 1] = wallRgb[1];
      colors[i + 2] = wallRgb[2];
    }
    g.walls.push({ ...m, colors });
  }
  const merge = (list: ColoredMeshData[]): ColoredMeshData => {
    if (list.length === 0) return { ...EMPTY(), colors: new Float32Array(0) };
    const merged = mergeMeshData(list);
    const colors = new Float32Array(merged.positions.length);
    let o = 0;
    for (const m of list) {
      colors.set(m.colors, o);
      o += m.colors.length;
    }
    return { ...merged, colors };
  };
  return order.map((levelId) => {
    const g = groups.get(levelId)!;
    const walls = merge(g.walls);
    const slabs = merge(g.slabs);
    return { levelId, walls, slabs, triangles: (walls.indices.length + slabs.indices.length) / 3 };
  });
}

/** Area (m2) of a mesh's upward-facing triangles, for tests and diagnostics. */
export function upFacingArea(m: MeshData): number {
  let area = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = m.indices[i]! * 3, b = m.indices[i + 1]! * 3, c = m.indices[i + 2]! * 3;
    const cr = (m.positions[b + 2]! - m.positions[a + 2]!) * (m.positions[c]! - m.positions[a]!) - (m.positions[b]! - m.positions[a]!) * (m.positions[c + 2]! - m.positions[a + 2]!);
    if (cr > 0) area += cr / 2;
  }
  return area;
}
