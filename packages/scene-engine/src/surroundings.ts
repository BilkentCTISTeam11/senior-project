import type { ExteriorPlot, Vec2 } from '@keyif/scene-schema';
import { applyDoorAnswers, entranceOf, facadeSegments } from './envelopeFacade';
import { envelopeLevels } from './envelopeLevels';
import type { Envelope, EnvelopeOptions } from './envelopeTypes';
import type { MeshData } from './extrude';
import type { DollhouseInput } from './homeDollhouse';
import { unionMulti, type MultiPoly2 } from './offsetRing';

/**
 * P3-9 surroundings v1 (docs/tasks/mobile/P3-9-exterior-envelope.md section 4): a generic, address-free, deterministic neighbourhood
 * drawn around the home at the outside stage of the overview: a ground plane, the plot (a lawn rectangle), a path from the entrance,
 * stylised neighbour blocks, trees, a sun, sky colours and fog distances. Pure (no three.js, no React): the web turns the INSTANCE data
 * into InstancedMeshes. Display only; nothing here is a location. There is NO address, NO coordinate and NO map data anywhere in the
 * input or the output (KVKK / CON-12); the only randomness is the plot's random `seed` (or a hash of the home id), through mulberry32.
 *
 * Frames. The home frame is metres, +Y up, plan points `[x, z]`. The layout is built in a LOCAL frame that is intrinsic to the home
 * (origin = the area centroid of the ground outline; "front" axis F = the entrance's outward normal, else (`frontWithoutEntrance`) across the
 * outline's principal axis with the sign from the skew of its area, or for a near-isotropic outline along its third-moment direction, or for a
 * symmetric outline from the seed's lowest bit; lateral axis L = [-F.z, F.x]) and mapped to the home frame once, at the end. Every sample and every rejection test runs
 * in the local frame, so a rigid motion of the home (and of its entrance) moves the whole layout congruently. Without an entrance and
 * with an exactly symmetric outline the sign of F is not intrinsic: such a home may get its layout turned by 180 degrees when it is turned.
 */

// ───────────────────────────── constants ─────────────────────────────

export type SurroundingsLod = 'HIGH' | 'LOW';
export type SurroundingsStyle = ExteriorPlot['style'];
/** The style a home gets when it has no `HomeExterior.plot`. */
export const SURROUNDINGS_DEFAULT_STYLE: SurroundingsStyle = 'SUBURB';

/**
 * Budgets (spec section 4, "living area at 30 fps"): touch <= 40 trees, <= 12 neighbours, <= 6 000 triangles; desktop <= 80, <= 24,
 * <= 20 000; at most 8 draw calls on both tiers (ground+plot+path 1, boxes 1, roofs 1, trunks 1, two crowns 2, sky background 1 = 7).
 */
export const SURROUNDINGS_BUDGET = {
  LOW: { drawCalls: 8, triangles: 6_000, trees: 40, neighbours: 12 },
  HIGH: { drawCalls: 8, triangles: 20_000, trees: 80, neighbours: 24 },
} as const;

/** Neighbours stand no closer than this to the home's outline (m, spec: 8 m). */
export const SURROUNDINGS_NEIGHBOUR_CLEARANCE = 8;
/** A neighbour is set back from the plot rectangle by at least this (m). */
export const SURROUNDINGS_NEIGHBOUR_SETBACK = 2;
/** Two neighbours stand at least this far apart (m). */
export const SURROUNDINGS_NEIGHBOUR_GAP = 3;
/** One storey of a neighbour (m): neighbour heights are whole storeys. */
export const SURROUNDINGS_STOREY = 3;
/** A neighbour's eave height is at most this times the home's height, so the home stays the hero (spec 1.3). Wins over the style's storey range. */
export const SURROUNDINGS_NEIGHBOUR_HEIGHT_FACTOR = 1.3;
/** Neighbour centres are sampled up to this far (m) beyond the plot rectangle. */
export const SURROUNDINGS_NEIGHBOUR_RING = 30;
/** No neighbour stands in the cone that opens from the entrance along its normal: half angle (degrees) and length (m). */
export const SURROUNDINGS_CONE_HALF_ANGLE_DEG = 25;
export const SURROUNDINGS_CONE_LENGTH = 60;
/** A tree's crown stays at least this far from the home's outline (m, spec: 3 m) and its centre at least this far from another tree's (m, spec: radius 3 m). */
export const SURROUNDINGS_TREE_CLEARANCE = 3;
export const SURROUNDINGS_TREE_SPACING = 3;
/** A tree's crown stays this far from the path strip and from a neighbour (m). */
export const SURROUNDINGS_TREE_MARGIN = 0.5;
/** Tree centres are sampled up to this far (m) beyond the plot rectangle. */
export const SURROUNDINGS_TREE_RING = 24;
/** The default plot is the outline plus this on every side (m), at least `SURROUNDINGS_PLOT_MIN` in each direction; a given size is clamped to 12..120 and never under the outline plus 2 m on each side. */
export const SURROUNDINGS_PLOT_MARGIN = 8;
export const SURROUNDINGS_PLOT_MIN = 20;
export const SURROUNDINGS_PLOT_SIZE_MIN = 12;
export const SURROUNDINGS_PLOT_SIZE_MAX = 120;
export const SURROUNDINGS_PLOT_HOME_MARGIN = 2;
/** The path from the entrance (m wide). */
export const SURROUNDINGS_PATH_WIDTH = 1.4;
/** The ground plane lies this far under the home's ground level (m); the lawn 2 cm and the path 4 cm above it, all under the overview's own plate (baseY - 0.01). */
export const SURROUNDINGS_GROUND_DROP = 0.07;
export const SURROUNDINGS_LAWN_LIFT = 0.02;
export const SURROUNDINGS_PATH_LIFT = 0.04;
/** Fog: starts at 3 plot radii (at least 60 m) and is complete 110 m later; the ground plane reaches 40 m past that. */
export const SURROUNDINGS_FOG_NEAR_MIN = 60;
export const SURROUNDINGS_FOG_SPAN = 110;
/** The generic sun: compass azimuth 180 (south) at 40 degrees of elevation, turned by the north angle. */
export const SURROUNDINGS_SUN_COMPASS_AZIMUTH_DEG = 180;
export const SURROUNDINGS_SUN_ELEVATION_DEG = 40;
/** A gable roof of a neighbour: pitch (degrees) and overhang (m). */
export const SURROUNDINGS_ROOF_PITCH_DEG = 30;
export const SURROUNDINGS_ROOF_OVERHANG = 0.3;

export type Rgb = [number, number, number];
/** sRGB, 0..1. */
export const SURROUNDINGS_SKY: { top: Rgb; horizon: Rgb } = { top: [0.56, 0.72, 0.88], horizon: [0.91, 0.94, 0.95] };
export const SURROUNDINGS_GROUND_COLOR: Rgb = [0.66, 0.72, 0.6];
export const SURROUNDINGS_LAWN_COLOR: Rgb = [0.55, 0.7, 0.42];
export const SURROUNDINGS_PATH_COLOR: Rgb = [0.8, 0.77, 0.7];

interface StyleSpec {
  storeys: readonly [number, number];
  roof: 'FLAT' | 'GABLE';
  /** Footprint size ranges (m): lateral (street-parallel) and front-to-back. */
  width: readonly [number, number];
  depth: readonly [number, number];
  neighbours: Record<SurroundingsLod, number>;
  trees: Record<SurroundingsLod, number>;
  /** Share of the trees that are conifers. */
  conifer: number;
  walls: readonly Rgb[];
  roofs: readonly Rgb[];
}
const WARM_WALLS: readonly Rgb[] = [[0.9, 0.86, 0.78], [0.84, 0.8, 0.72], [0.93, 0.91, 0.87], [0.8, 0.78, 0.74], [0.88, 0.8, 0.7]];
const GREY_WALLS: readonly Rgb[] = [[0.78, 0.78, 0.77], [0.84, 0.83, 0.8], [0.72, 0.73, 0.74], [0.88, 0.86, 0.82]];
const TILES: readonly Rgb[] = [[0.62, 0.36, 0.28], [0.45, 0.4, 0.38], [0.55, 0.3, 0.24]];
/** What each style looks like (spec: SUBURB 6-9 m gabled, CITY 15-30 m flat, VILLAGE 4-6 m; the home-height cap can lower a style's storeys). */
const STYLES: Record<Exclude<SurroundingsStyle, 'NONE'>, StyleSpec> = {
  SUBURB: { storeys: [2, 3], roof: 'GABLE', width: [8, 12], depth: [8, 10], neighbours: { LOW: 8, HIGH: 16 }, trees: { LOW: 28, HIGH: 56 }, conifer: 0.25, walls: WARM_WALLS, roofs: TILES },
  VILLAGE: { storeys: [1, 2], roof: 'GABLE', width: [6, 9], depth: [6, 8], neighbours: { LOW: 6, HIGH: 12 }, trees: { LOW: 40, HIGH: 80 }, conifer: 0.5, walls: WARM_WALLS, roofs: TILES },
  CITY: { storeys: [5, 10], roof: 'FLAT', width: [10, 16], depth: [10, 14], neighbours: { LOW: 12, HIGH: 24 }, trees: { LOW: 12, HIGH: 24 }, conifer: 0, walls: GREY_WALLS, roofs: TILES },
};

// ───────────────────────────── PRNG, seed, sun ─────────────────────────────

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** The seed of a home that has no `HomeExterior.plot`: FNV-1a (32 bit) of its id, masked to 31 bits (the schema's uint31). Not personal data, no place in it. */
export function seedFromHomeId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h & 0x7fffffff;
}

export interface SurroundingsSun {
  /** Plan azimuth the light comes FROM, degrees, 0 = -z, 90 = +x, clockwise (the room editor's `ExteriorLight.azimuth` convention). */
  azimuthPlanDeg: number;
  elevationDeg: number;
  /** Unit vector from the scene towards the sun (x, y up, z). */
  direction: [number, number, number];
}

/**
 * The generic sun for a north angle. SIGN CONVENTION: `homes.north_angle` / `Building.northAngle` is counter-clockwise in plan view from -z
 * to north, radians (P3-8a section 7; for homes the convention is unverified). The compass azimuth A (0 = north, 90 = east, 180 = south,
 * clockwise) becomes the home's plan azimuth (0 = -z, 90 = +x, clockwise) by `A_plan = A - northDeg (mod 360)`; a naive sum is a sign bug.
 * Worked example (pinned by a test): north angle +90 degrees puts north on the plan's left (-x), so the south is +x: the sun at A = 180
 * comes from A_plan = 90, direction (cos 40, sin 40, 0). `null` / non-finite north: no sun is derived (the caller keeps today's fixed light).
 */
export function sunFromNorth(northAngle: number | null | undefined): SurroundingsSun | null {
  if (typeof northAngle !== 'number' || !Number.isFinite(northAngle)) return null;
  const azimuthPlanDeg = (((SURROUNDINGS_SUN_COMPASS_AZIMUTH_DEG - (northAngle * 180) / Math.PI) % 360) + 360) % 360;
  const az = (azimuthPlanDeg * Math.PI) / 180;
  const el = (SURROUNDINGS_SUN_ELEVATION_DEG * Math.PI) / 180;
  return { azimuthPlanDeg, elevationDeg: SURROUNDINGS_SUN_ELEVATION_DEG, direction: [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)] };
}

// ───────────────────────────── types ─────────────────────────────

export interface SurroundingsEntrance {
  /** The door's middle on the outer face, home frame. */
  point: Vec2;
  /** Outward unit normal of the facade there. */
  normal: Vec2;
}

export interface SurroundingsInput {
  /** The home id: the seed when `plot.seed` is absent. */
  homeId: string;
  /** The home's whole footprint (the union of every level's outer outline; for a one-level home its outline), home frame, rings counter-clockwise, holes clockwise. */
  outline: MultiPoly2;
  /** Y of the ground plane (home frame). */
  groundY: number;
  /** Height of the home above the ground (m): the neighbours stay under 1.3 times this. */
  homeHeight: number;
  entrance?: SurroundingsEntrance | null;
  /** `HomeExterior.plot`; absent = style SUBURB and the seed from the home id. */
  plot?: ExteriorPlot | null;
  /** `homes.north_angle` (radians, counter-clockwise from -z): only the sun reads it. */
  northAngle?: number | null;
  lod: SurroundingsLod;
}

export interface SurroundingsInstance {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  /** Rotation about +Y (three.js convention). */
  yaw: number;
  /** sRGB 0..1; the instance colour multiplies the (white) material. */
  color: Rgb;
}

export interface SurroundingsNeighbour {
  x: number;
  z: number;
  /** Footprint size along the plot's lateral and front axes (m). */
  w: number;
  d: number;
  yaw: number;
  storeys: number;
  /** Eave height above the ground (m) = storeys * 3. */
  height: number;
  roof: 'FLAT' | 'GABLE';
  /** Gable rise above the eave (0 for FLAT). */
  rise: number;
  /** The four footprint corners, home frame. */
  corners: Vec2[];
}

export interface SurroundingsTree {
  x: number;
  z: number;
  /** 0 = conifer (cone), 1 = broadleaf (low-poly sphere). */
  variant: 0 | 1;
  scale: number;
  yaw: number;
  /** Crown radius (m): the clearance tests use it. */
  radius: number;
  height: number;
}

export interface SurroundingsInstances {
  neighbourBodies: SurroundingsInstance[];
  neighbourRoofs: SurroundingsInstance[];
  trunks: SurroundingsInstance[];
  /** One list per crown shape: [conifer, broadleaf]. */
  crowns: [SurroundingsInstance[], SurroundingsInstance[]];
}

export interface SurroundingsLayout {
  /** True when nothing is drawn: no usable outline, or style NONE. */
  empty: boolean;
  lod: SurroundingsLod;
  style: SurroundingsStyle;
  seed: number;
  groundY: number;
  /** The local frame: origin (area centroid of the outline), front axis F (unit) and the yaw that carries a local +x (the lateral axis L) to the home frame. */
  frame: { origin: Vec2; front: Vec2; yaw: number } | null;
  /** The lawn rectangle (counter-clockwise ring), its lateral width and front-to-back depth. */
  plot: { ring: Vec2[]; width: number; depth: number } | null;
  /** The path strip (a rectangle ring) from the entrance to the plot's front edge; null without an entrance. */
  path: { ring: Vec2[]; length: number } | null;
  /** The ground plane: a square of half side `half` around `center`. */
  ground: { center: Vec2; half: number } | null;
  neighbours: SurroundingsNeighbour[];
  trees: SurroundingsTree[];
  instances: SurroundingsInstances;
  /** `null` without a north angle: the caller keeps today's fixed light. */
  sun: SurroundingsSun | null;
  sky: { top: Rgb; horizon: Rgb };
  fog: { color: Rgb; near: number; far: number };
}

// ───────────────────────────── small geometry (local frame) ─────────────────────────────

type V = readonly [number, number];

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const validPoint = (p: unknown): p is Vec2 => Array.isArray(p) && p.length >= 2 && finite(p[0]) && finite(p[1]);

function ringArea(ring: readonly V[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

function ringCentroid(ring: readonly V[]): V | null {
  const a = ringArea(ring);
  if (Math.abs(a) < 1e-9) return null;
  let cx = 0, cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
    const c = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * c;
    cz += (p[1] + q[1]) * c;
  }
  return [cx / (6 * a), cz / (6 * a)];
}

/** The area centroid of a multi-polygon (rings weighted by their absolute area, holes negative); null when it has no area. */
function outlineCentroid(outline: MultiPoly2): { c: V; area: number } | null {
  let ax = 0, az = 0, area = 0;
  for (const poly of outline) {
    poly.forEach((ring, i) => {
      const c = ringCentroid(ring);
      if (!c) return;
      const w = (i === 0 ? 1 : -1) * Math.abs(ringArea(ring));
      ax += c[0] * w;
      az += c[1] * w;
      area += w;
    });
  }
  return area > 1e-6 ? { c: [ax / area, az / area], area } : null;
}

const cross = (o: V, a: V, b: V) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function pointInRing(p: V, ring: readonly V[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Even-odd over every ring: inside the outline and not inside one of its holes. */
const insideOutline = (p: V, rings: readonly (readonly V[])[]): boolean => rings.reduce((n, r) => n + (pointInRing(p, r) ? 1 : 0), 0) % 2 === 1;

function pointSegDist(p: V, a: V, b: V): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

function segSegDist(a: V, b: V, c: V, d: V): number {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
}

/** Distance from a point to the nearest edge of any ring. */
const distToRings = (p: V, rings: readonly (readonly V[])[]): number => {
  let best = Infinity;
  for (const r of rings) for (let i = 0; i < r.length; i++) best = Math.min(best, pointSegDist(p, r[i]!, r[(i + 1) % r.length]!));
  return best;
};

/** Distance between a convex polygon and the outline (0 when they overlap or touch). */
function polyToRings(poly: readonly V[], rings: readonly (readonly V[])[]): number {
  for (const r of rings) for (const v of r) if (pointInRing(v, poly)) return 0;
  if (poly.some((c) => insideOutline(c, rings))) return 0;
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!, b = r[(i + 1) % r.length]!;
      for (let k = 0; k < poly.length; k++) best = Math.min(best, segSegDist(a, b, poly[k]!, poly[(k + 1) % poly.length]!));
    }
  }
  return best;
}

/** True when two convex polygons overlap (separating-axis test; touching counts as overlap). */
function convexOverlap(a: readonly V[], b: readonly V[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const nx = q[1] - p[1], nz = p[0] - q[0];
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (const v of a) { const s = v[0] * nx + v[1] * nz; minA = Math.min(minA, s); maxA = Math.max(maxA, s); }
      for (const v of b) { const s = v[0] * nx + v[1] * nz; minB = Math.min(minB, s); maxB = Math.max(maxB, s); }
      if (maxA < minB - 1e-12 || maxB < minA - 1e-12) return false;
    }
  }
  return true;
}

interface Box { a0: number; a1: number; b0: number; b1: number }
const boxCorners = (b: Box): V[] => [[b.a0, b.b0], [b.a1, b.b0], [b.a1, b.b1], [b.a0, b.b1]];
const boxGap = (p: Box, q: Box): number => Math.hypot(Math.max(0, p.a0 - q.a1, q.a0 - p.a1), Math.max(0, p.b0 - q.b1, q.b0 - p.b1));
const pointBoxDist = (p: V, b: Box): number => Math.hypot(Math.max(0, b.a0 - p[0], p[0] - b.a1), Math.max(0, b.b0 - p[1], p[1] - b.b1));

// ───────────────────────────── the layout ─────────────────────────────

const EMPTY_INSTANCES = (): SurroundingsInstances => ({ neighbourBodies: [], neighbourRoofs: [], trunks: [], crowns: [[], []] });

function emptyLayout(input: Pick<SurroundingsInput, 'lod' | 'groundY' | 'northAngle'>, style: SurroundingsStyle, seed: number): SurroundingsLayout {
  return {
    empty: true,
    lod: input.lod,
    style,
    seed,
    groundY: finite(input.groundY) ? input.groundY : 0,
    frame: null,
    plot: null,
    path: null,
    ground: null,
    neighbours: [],
    trees: [],
    instances: EMPTY_INSTANCES(),
    sun: sunFromNorth(input.northAngle),
    sky: { top: [...SURROUNDINGS_SKY.top], horizon: [...SURROUNDINGS_SKY.horizon] },
    fog: { color: [...SURROUNDINGS_SKY.horizon], near: SURROUNDINGS_FOG_NEAR_MIN, far: SURROUNDINGS_FOG_NEAR_MIN + SURROUNDINGS_FOG_SPAN },
  };
}

/** Degree-3 exact quadrature on a triangle: barycentric points and weights (sum 1). */
const QUAD: readonly (readonly [number, number, number, number])[] = [[1 / 3, 1 / 3, 1 / 3, -27 / 48], [0.6, 0.2, 0.2, 25 / 48], [0.2, 0.6, 0.2, 25 / 48], [0.2, 0.2, 0.6, 25 / 48]];

/**
 * The integral of a polynomial of degree <= 3 over the outline's AREA (holes subtracted), in coordinates relative to `o`, exact: a fan of
 * triangles from `o` per ring, each with the 4-point degree-3 rule. It reads the shape of the area, not the number of vertices on an edge.
 */
function areaIntegral(outline: readonly (readonly (readonly V[])[])[], o: V, f: (x: number, z: number) => number): number {
  let total = 0;
  for (const poly of outline) {
    poly.forEach((ring, ri) => {
      const orient = Math.sign(ringArea(ring)) || 1;
      let sum = 0;
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k]!, b = ring[(k + 1) % ring.length]!;
        const ax = a[0] - o[0], az = a[1] - o[1], bx = b[0] - o[0], bz = b[1] - o[1];
        const tri = (ax * bz - bx * az) / 2; // the third vertex is the origin
        let q = 0;
        for (const [wa, wb, , w] of QUAD) q += w * f(wa * ax + wb * bx, wa * az + wb * bz); // the third point is the origin
        sum += tri * q;
      }
      total += (ri === 0 ? 1 : -1) * orient * sum;
    });
  }
  return total;
}

/**
 * The front axis of a home with no entrance, from the shape of its area only. Anisotropic outline: across its principal (long) axis, the sign
 * from the skew of the area along it. (Near-)isotropic outline: along the direction in which its mass is most spread out (the third moment
 * vector). A symmetric outline has neither skew nor spread: the seed decides, and that choice is not intrinsic to the shape.
 */
function frontWithoutEntrance(outline: readonly (readonly (readonly V[])[])[], o: V, area: number, seed: number): V {
  const ixx = areaIntegral(outline, o, (x) => x * x), izz = areaIntegral(outline, o, (_x, z) => z * z), ixz = areaIntegral(outline, o, (x, z) => x * z);
  let maxR = 0;
  for (const poly of outline) for (const ring of poly) for (const p of ring) maxR = Math.max(maxR, Math.hypot(p[0] - o[0], p[1] - o[1]));
  const tol = 1e-6 * area * maxR ** 3;
  const seedAxis = (f: V): V => ((seed & 1) === 1 ? [-f[0], -f[1]] : f);
  const anisotropy = Math.hypot(ixx - izz, 2 * ixz) / Math.max(1e-12, ixx + izz);
  if (anisotropy > 0.05) {
    const theta = 0.5 * Math.atan2(2 * ixz, ixx - izz); // the axis of the largest second moment
    const f: V = [-Math.sin(theta), Math.cos(theta)];
    const skew = areaIntegral(outline, o, (x, z) => (x * f[0] + z * f[1]) ** 3);
    return Math.abs(skew) > tol ? (skew < 0 ? [-f[0], -f[1]] : f) : seedAxis(f);
  }
  const sx = areaIntegral(outline, o, (x, z) => (x * x + z * z) * x), sz = areaIntegral(outline, o, (x, z) => (x * x + z * z) * z);
  const l = Math.hypot(sx, sz);
  return l > tol ? [sx / l, sz / l] : seedAxis([1, 0]);
}

export function surroundingsLayout(input: SurroundingsInput): SurroundingsLayout {
  const style: SurroundingsStyle = input.plot?.style ?? SURROUNDINGS_DEFAULT_STYLE;
  const seed = input.plot ? input.plot.seed : seedFromHomeId(String(input.homeId ?? ''));
  const lod: SurroundingsLod = input.lod === 'HIGH' ? 'HIGH' : 'LOW';
  const base = { lod, groundY: input.groundY, northAngle: input.northAngle };
  try {
    if (style === 'NONE' || !finite(input.groundY)) return emptyLayout(base, style, seed);
    // The usable rings: at least 3 finite points each; an outline with none has no ground.
    const outlineOk = Array.isArray(input.outline) ? input.outline.map((poly) => (Array.isArray(poly) ? poly.filter((r) => Array.isArray(r) && r.length >= 3 && r.every(validPoint)) : [])).filter((poly) => poly.length > 0) : [];
    const centre = outlineCentroid(outlineOk);
    if (!centre) return emptyLayout(base, style, seed);
    const O = centre.c;
    const allRings = outlineOk.flatMap((poly) => poly);

    // ── the local frame
    let F: V | null = null;
    const e = input.entrance;
    if (e && validPoint(e.point) && validPoint(e.normal)) {
      const l = Math.hypot(e.normal[0], e.normal[1]);
      if (l > 1e-9) F = [e.normal[0] / l, e.normal[1] / l];
    }
    const entrancePoint: V | null = F && e ? [e.point[0], e.point[1]] : null;
    if (!F) F = frontWithoutEntrance(outlineOk, O, centre.area, seed);
    const Lx: V = [-F[1], F[0]];
    const toLocal = (p: V): V => [(p[0] - O[0]) * Lx[0] + (p[1] - O[1]) * Lx[1], (p[0] - O[0]) * F![0] + (p[1] - O[1]) * F![1]];
    const toWorld = (a: number, b: number): Vec2 => [O[0] + a * Lx[0] + b * F![0], O[1] + a * Lx[1] + b * F![1]];
    const yaw = Math.atan2(-Lx[1], Lx[0]);
    const rings: V[][] = allRings.map((r) => r.map((p) => toLocal(p)));
    const outer: V[] = outlineOk.flatMap((poly) => poly[0]!).map((p) => toLocal(p));

    // ── the plot
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of outer) { a0 = Math.min(a0, p[0]); a1 = Math.max(a1, p[0]); b0 = Math.min(b0, p[1]); b1 = Math.max(b1, p[1]); }
    const extA = a1 - a0, extB = b1 - b0;
    const clampSize = (given: number | undefined, ext: number): number => {
      if (finite(given)) return Math.max(Math.min(Math.max(given, SURROUNDINGS_PLOT_SIZE_MIN), SURROUNDINGS_PLOT_SIZE_MAX), ext + 2 * SURROUNDINGS_PLOT_HOME_MARGIN);
      return Math.max(SURROUNDINGS_PLOT_MIN, ext + 2 * SURROUNDINGS_PLOT_MARGIN);
    };
    const pw = clampSize(input.plot?.width, extA), pd = clampSize(input.plot?.depth, extB);
    const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
    const plot: Box = { a0: ca - pw / 2, a1: ca + pw / 2, b0: cb - pd / 2, b1: cb + pd / 2 };
    const plotCentre = toWorld(ca, cb);

    // ── the path from the entrance (along the front axis), cut where the outline stands in its way
    let pathBox: Box | null = null;
    if (entrancePoint) {
      const E = toLocal(entrancePoint);
      const start = E[1] + 0.05;
      const sa0 = E[0] - SURROUNDINGS_PATH_WIDTH / 2, sa1 = E[0] + SURROUNDINGS_PATH_WIDTH / 2;
      let end = plot.b1;
      // The strip stops 10 cm before the first part of the outline that enters it; an edge already crossing its start leaves no strip at all.
      for (const r of rings) {
        for (let i = 0; i < r.length; i++) {
          const p = r[i]!, q = r[(i + 1) % r.length]!;
          const lo = Math.min(p[0], q[0]), hi = Math.max(p[0], q[0]);
          if (hi < sa0 || lo > sa1) continue;
          const at = (a: number): number => (q[0] === p[0] ? p[1] : p[1] + ((a - p[0]) / (q[0] - p[0])) * (q[1] - p[1]));
          const ends = q[0] === p[0] ? [p[1], q[1]] : [at(Math.max(lo, sa0)), at(Math.min(hi, sa1))];
          const bMin = Math.min(...ends), bMax = Math.max(...ends);
          if (bMax <= start - 0.03) continue; // behind the door (the facade it stands in)
          end = Math.min(end, bMin < start - 0.03 ? start - 1 : bMin - 0.1);
        }
      }
      if (end - start >= 0.5) pathBox = { a0: E[0] - SURROUNDINGS_PATH_WIDTH / 2, a1: E[0] + SURROUNDINGS_PATH_WIDTH / 2, b0: start, b1: end };
    }

    const rng = mulberry32(seed);
    const spec = STYLES[style];
    const cap = SURROUNDINGS_BUDGET[lod];
    const maxStoreys = Math.max(1, Math.floor((SURROUNDINGS_NEIGHBOUR_HEIGHT_FACTOR * Math.max(0, finite(input.homeHeight) ? input.homeHeight : 0)) / SURROUNDINGS_STOREY + 1e-9));
    const storeyLo = Math.min(spec.storeys[0], maxStoreys), storeyHi = Math.min(spec.storeys[1], maxStoreys);
    const between = (lo: number, hi: number) => lo + rng() * (hi - lo);
    const pick = (list: readonly Rgb[]): Rgb => list[Math.min(list.length - 1, Math.floor(rng() * list.length))]!;
    const jitter = (c: Rgb, j: number): Rgb => [0, 1, 2].map((k) => Math.max(0, Math.min(1, c[k]! + (rng() - 0.5) * 2 * j))) as Rgb;

    // The cone in front of the entrance where no neighbour stands (local frame).
    let cone: V[] | null = null;
    if (entrancePoint) {
      const E = toLocal(entrancePoint);
      const h = (SURROUNDINGS_CONE_HALF_ANGLE_DEG * Math.PI) / 180;
      const len = SURROUNDINGS_CONE_LENGTH;
      cone = [E, [E[0] - Math.sin(h) * len, E[1] + Math.cos(h) * len], [E[0] + Math.sin(h) * len, E[1] + Math.cos(h) * len]];
    }

    // ── neighbours: boxes beyond the plot, in the local frame (axis-aligned there)
    const placed: Box[] = [];
    const neighbours: SurroundingsNeighbour[] = [];
    const instances = EMPTY_INSTANCES();
    const wantN = Math.min(spec.neighbours[lod], cap.neighbours);
    const R = SURROUNDINGS_NEIGHBOUR_RING;
    const zone: Box = { a0: plot.a0 - SURROUNDINGS_NEIGHBOUR_SETBACK, a1: plot.a1 + SURROUNDINGS_NEIGHBOUR_SETBACK, b0: plot.b0 - SURROUNDINGS_NEIGHBOUR_SETBACK, b1: plot.b1 + SURROUNDINGS_NEIGHBOUR_SETBACK };
    for (let n = 0; n < wantN; n++) {
      for (let attempt = 0; attempt < 80; attempt++) {
        const w = between(spec.width[0], spec.width[1]), d = between(spec.depth[0], spec.depth[1]);
        const storeys = storeyLo + Math.floor(rng() * (storeyHi - storeyLo + 1));
        const na = between(plot.a0 - R, plot.a1 + R), nb = between(plot.b0 - R, plot.b1 + R);
        const wallColor = jitter(pick(spec.walls), 0.03), roofColor = jitter(pick(spec.roofs), 0.03);
        const box: Box = { a0: na - w / 2, a1: na + w / 2, b0: nb - d / 2, b1: nb + d / 2 };
        if (boxGap(box, zone) <= 0) continue;
        if (placed.some((o) => boxGap(box, o) < SURROUNDINGS_NEIGHBOUR_GAP)) continue;
        const poly = boxCorners(box);
        if (polyToRings(poly, rings) < SURROUNDINGS_NEIGHBOUR_CLEARANCE) continue;
        if (cone && convexOverlap(poly, cone)) continue;
        placed.push(box);
        const height = storeys * SURROUNDINGS_STOREY;
        const rise = spec.roof === 'GABLE' ? Math.tan((SURROUNDINGS_ROOF_PITCH_DEG * Math.PI) / 180) * (d / 2 + SURROUNDINGS_ROOF_OVERHANG) : 0;
        const [x, z] = toWorld(na, nb);
        neighbours.push({ x, z, w, d, yaw, storeys, height, roof: spec.roof, rise, corners: boxCorners(box).map((c) => toWorld(c[0], c[1])) });
        instances.neighbourBodies.push({ x, y: input.groundY, z, sx: w, sy: height, sz: d, yaw, color: wallColor });
        if (spec.roof === 'GABLE') {
          const ov = SURROUNDINGS_ROOF_OVERHANG;
          instances.neighbourRoofs.push({ x, y: input.groundY + height, z, sx: w + 2 * ov, sy: rise, sz: d + 2 * ov, yaw, color: roofColor });
        }
        break;
      }
    }

    // ── trees: half in the garden (the plot), the rest around it; two low-poly shapes
    const trees: SurroundingsTree[] = [];
    const treeCentres: V[] = [];
    const wantT = Math.min(spec.trees[lod], cap.trees);
    const garden = Math.round(wantT / 2);
    const ringT = SURROUNDINGS_TREE_RING;
    for (let t = 0; t < wantT; t++) {
      const variant: 0 | 1 = rng() < spec.conifer ? 0 : 1;
      const scale = between(0.8, 1.3);
      const radius = (variant === 0 ? 1.2 : 1.5) * scale;
      const tyaw = yaw + rng() * Math.PI * 2; // turned with the home: a rigid motion keeps the layout congruent
      const color = variant === 0 ? jitter([0.2, 0.4, 0.24], 0.05) : jitter([0.32, 0.54, 0.26], 0.06);
      const trunkColor = jitter([0.36, 0.26, 0.18], 0.04);
      for (let attempt = 0; attempt < 40; attempt++) {
        const inGarden = t < garden;
        const pa = inGarden ? between(plot.a0 + 1, plot.a1 - 1) : between(plot.a0 - ringT, plot.a1 + ringT);
        const pb = inGarden ? between(plot.b0 + 1, plot.b1 - 1) : between(plot.b0 - ringT, plot.b1 + ringT);
        const p: V = [pa, pb];
        if (insideOutline(p, rings) || distToRings(p, rings) - radius < SURROUNDINGS_TREE_CLEARANCE) continue;
        if (pathBox && pointBoxDist(p, pathBox) < radius + SURROUNDINGS_TREE_MARGIN) continue;
        if (placed.some((o) => pointBoxDist(p, o) < radius + SURROUNDINGS_TREE_MARGIN)) continue;
        if (treeCentres.some((o) => Math.hypot(o[0] - pa, o[1] - pb) < SURROUNDINGS_TREE_SPACING)) continue;
        treeCentres.push(p);
        const [x, z] = toWorld(pa, pb);
        const height = (variant === 0 ? 4.8 : 4.2) * scale;
        trees.push({ x, z, variant, scale, yaw: tyaw, radius, height });
        instances.trunks.push({ x, y: input.groundY, z, sx: scale, sy: scale, sz: scale, yaw: tyaw, color: trunkColor });
        instances.crowns[variant].push({ x, y: input.groundY + (variant === 0 ? 1 : 1.1) * scale, z, sx: scale, sy: scale, sz: scale, yaw: tyaw, color });
        break;
      }
    }

    const plotRadius = Math.hypot(pw, pd) / 2;
    const fogNear = Math.max(SURROUNDINGS_FOG_NEAR_MIN, 3 * plotRadius);
    const fogFar = fogNear + SURROUNDINGS_FOG_SPAN;
    const corners = (b: Box): Vec2[] => boxCorners(b).map((c) => toWorld(c[0], c[1]));
    return {
      empty: false,
      lod,
      style,
      seed,
      groundY: input.groundY,
      frame: { origin: [O[0], O[1]], front: [F[0], F[1]], yaw },
      plot: { ring: corners(plot), width: pw, depth: pd },
      path: pathBox ? { ring: corners(pathBox), length: pathBox.b1 - pathBox.b0 } : null,
      ground: { center: plotCentre, half: fogFar + 40 },
      neighbours,
      trees,
      instances,
      sun: sunFromNorth(input.northAngle),
      sky: { top: [...SURROUNDINGS_SKY.top], horizon: [...SURROUNDINGS_SKY.horizon] },
      fog: { color: [...SURROUNDINGS_SKY.horizon], near: fogNear, far: fogFar },
    };
  } catch {
    // The layout is decoration: a failing step leaves it out, never the home.
    return emptyLayout(base, style, seed);
  }
}

// ───────────────────────────── from the engine's envelope to the input ─────────────────────────────

/**
 * The home's whole footprint: the union of every level's outer outline (home frame, rings counter-clockwise, holes clockwise). A single
 * outline (or equal ones) is returned as it is. `null` when the union fails or is empty: nothing is drawn rather than trees inside the house.
 */
function footprintOf(outers: readonly MultiPoly2[]): MultiPoly2 | null {
  const parts = outers.filter((o) => o.length > 0);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  try {
    const union = unionMulti(parts);
    return union.length > 0 ? union : null;
  } catch {
    return null;
  }
}

export interface SurroundingsGround {
  /** The home's whole footprint: the union of every level's outer outline (the plot, the trees and the neighbours keep clear of all of it). */
  outline: MultiPoly2;
  /** Underside of the lowest floor slab and the highest cap top (home frame). */
  baseY: number;
  topY: number;
  entrance: SurroundingsEntrance | null;
}

/**
 * The ground outline and the entrance of a home for the surroundings, from the envelope's own functions (`envelopeLevels`, then the facade of
 * the LOWEST level and `entranceOf`), so the web does not build the whole envelope twice. Same options as `buildEnvelope`, including the
 * per-door answers of `HomeExterior.doors` (`o.doorAnswers`): the entrance is the one `buildEnvelope` reports, so an `EXTERIOR_DOOR` answer
 * on the lowest level (possible only with a height above the ground) moves the front, the path and the clear zone here too; an upper level's
 * answer never creates a ground entrance. `null` for a home with no drawable level.
 */
export function surroundingsGroundOf(input: DollhouseInput, o: EnvelopeOptions = {}): SurroundingsGround | null {
  try {
    const levels = envelopeLevels(input, o);
    const lowest = levels[0];
    if (!lowest || lowest.outer.length === 0) return null;
    // Review 2 E3: the footprint is every level's outer outline, not the lowest alone (a small cellar under a larger floor).
    const footprint = footprintOf(levels.map((l) => l.outer));
    if (!footprint) return null;
    const segments = facadeSegments(lowest, input, { ...o, levels, belowSegments: [] });
    // The per-door answers decide the entrance exactly as in `buildEnvelope` (an `EXTERIOR_DOOR` door is preferred, a `BALCONY` / unanswered / `UNSCANNED_ROOM` one is not a door).
    applyDoorAnswers(levels, segments, input, o);
    const found = o.entrance === 'NONE' ? null : entranceOf({ levels, segments }, input);
    let entrance: SurroundingsEntrance | null = null;
    if (found) {
      const seg = segments.find((s) => s.id === found.segmentId);
      const op = seg?.openings.find((x) => x.id === found.openingId);
      if (seg && op && seg.length > 1e-9) {
        const u = (op.u0 + op.u1) / 2;
        const dir: V = [(seg.b[0] - seg.a[0]) / seg.length, (seg.b[1] - seg.a[1]) / seg.length];
        entrance = { point: [seg.a[0] + dir[0] * u, seg.a[1] + dir[1] * u], normal: [seg.normal[0], seg.normal[1]] };
      }
    }
    return { outline: footprint, baseY: lowest.baseY, topY: Math.max(...levels.map((l) => l.capTopY)), entrance };
  } catch {
    return null;
  }
}

/**
 * P3-8e: the ground of an ALREADY BUILT envelope (no second `envelopeLevels`, no second facade pass): the footprint is the union of every level's
 * outer outline, `baseY` the lowest skinned slab underside, `topY` the highest cap top, and the entrance the one the envelope derived (`null` for an
 * envelope built with `entrance: 'NONE'`: nothing is drawn until the user marks one, see `buildingEntranceAt`). `null` for an envelope with no level.
 */
export function surroundingsGroundFromEnvelope(env: Pick<Envelope, 'levels' | 'segments' | 'entrance'>): SurroundingsGround | null {
  try {
    const lowest = env.levels[0];
    if (!lowest || lowest.outer.length === 0) return null;
    const footprint = footprintOf(env.levels.map((l) => l.outer));
    if (!footprint) return null;
    let entrance: SurroundingsEntrance | null = null;
    if (env.entrance) {
      const seg = env.segments.find((x) => x.id === env.entrance!.segmentId);
      const op = seg?.openings.find((x) => x.id === env.entrance!.openingId);
      if (seg && op && seg.length > 1e-9) {
        const u = (op.u0 + op.u1) / 2;
        const dir: V = [(seg.b[0] - seg.a[0]) / seg.length, (seg.b[1] - seg.a[1]) / seg.length];
        entrance = { point: [seg.a[0] + dir[0] * u, seg.a[1] + dir[1] * u], normal: [seg.normal[0], seg.normal[1]] };
      }
    }
    // The plinth of a building's lowest skin is part of the wall, not of the slab: `baseY` stays the slab underside `surroundingsInputFor` expects.
    return { outline: footprint, baseY: lowest.baseY + (lowest.plinthDrop ?? 0), topY: Math.max(...env.levels.map((l) => l.capTopY)), entrance };
  } catch {
    return null;
  }
}

/** P3-8e: a stored entrance point is snapped to the nearest facade segment of the lowest level when it lies within this distance (m); beyond it the point is stale. */
export const BUILDING_ENTRANCE_SNAP = 3;

/**
 * P3-8e: the entrance the user marked on the plan (a point in the frame of the envelope), applied AFTER the envelope: the point is projected onto
 * the nearest facade segment of the LOWEST level; `null` when there is no such segment within `BUILDING_ENTRANCE_SNAP` (the caller reports
 * `ENTRANCE_STALE` and draws no entrance). The normal is the segment's outward normal. Pure; never throws.
 */
export function buildingEntranceAt(env: Pick<Envelope, 'levels' | 'segments'>, point: Vec2 | null | undefined): SurroundingsEntrance | null {
  try {
    const lowest = env.levels[0];
    if (!lowest || !point || !finite(point[0]) || !finite(point[1])) return null;
    let best: { d: number; at: Vec2; normal: Vec2; id: string } | null = null;
    for (const seg of env.segments) {
      if (seg.levelId !== lowest.levelId || !(seg.length > 1e-9)) continue;
      const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
      const u = Math.min(seg.length, Math.max(0, dx * (point[0] - seg.a[0]) + dz * (point[1] - seg.a[1])));
      const at: Vec2 = [seg.a[0] + dx * u, seg.a[1] + dz * u];
      const d = Math.hypot(point[0] - at[0], point[1] - at[1]);
      if (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && seg.id < best.id)) best = { d, at, normal: [seg.normal[0], seg.normal[1]], id: seg.id };
    }
    return best && best.d <= BUILDING_ENTRANCE_SNAP ? { point: best.at, normal: best.normal } : null;
  } catch {
    return null;
  }
}

/** The layout input for a home's ground: the plane `floorAboveGround` under the lowest slab (default 0) and 7 cm lower than the overview's plate. */
export function surroundingsInputFor(
  ground: SurroundingsGround,
  o: { homeId: string; plot?: ExteriorPlot | null; floorAboveGround?: number; northAngle?: number | null; lod: SurroundingsLod },
): SurroundingsInput {
  const above = Math.max(0, finite(o.floorAboveGround) ? o.floorAboveGround : 0);
  const groundLevel = ground.baseY - above;
  return {
    homeId: o.homeId,
    outline: ground.outline,
    groundY: groundLevel - SURROUNDINGS_GROUND_DROP,
    homeHeight: Math.max(0, ground.topY - groundLevel),
    entrance: ground.entrance,
    plot: o.plot ?? null,
    northAngle: o.northAngle ?? null,
    lod: o.lod,
  };
}

/** A string that is equal for two inputs that make the same layout (lengths to the centimetre): the web memoises the build on it. */
export function surroundingsKey(input: SurroundingsInput): string {
  const r = (n: number) => (finite(n) ? Math.round(n * 100) / 100 : null);
  const pt = (p: Vec2) => [r(p[0]), r(p[1])];
  return JSON.stringify([
    input.plot ? [input.plot.style, input.plot.seed, input.plot.width ?? null, input.plot.depth ?? null] : [SURROUNDINGS_DEFAULT_STYLE, seedFromHomeId(String(input.homeId ?? '')), null, null],
    input.lod,
    r(input.groundY),
    Math.round((input.homeHeight ?? 0) * 10) / 10,
    input.entrance ? [pt(input.entrance.point), pt(input.entrance.normal)] : null,
    finite(input.northAngle) ? Math.round(input.northAngle * 1e4) / 1e4 : null,
    input.outline.map((poly) => poly.map((ring) => ring.map(pt))),
  ]);
}

// ───────────────────────────── instances to InstancedMesh arrays ─────────────────────────────

/** Column-major 4x4 matrices (translate * rotateY(yaw) * scale), 16 floats per instance, ready for `InstancedMesh.instanceMatrix`. */
export function instanceMatrices(list: readonly SurroundingsInstance[]): Float32Array {
  const out = new Float32Array(list.length * 16);
  list.forEach((m, i) => {
    const c = Math.cos(m.yaw), s = Math.sin(m.yaw);
    out.set([m.sx * c, 0, -m.sx * s, 0, 0, m.sy, 0, 0, m.sz * s, 0, m.sz * c, 0, m.x, m.y, m.z, 1], i * 16);
  });
  return out;
}

/** sRGB triples, 3 floats per instance (the caller converts to the renderer's working space). */
export function instanceColors(list: readonly SurroundingsInstance[]): Float32Array {
  const out = new Float32Array(list.length * 3);
  list.forEach((m, i) => out.set(m.color, i * 3));
  return out;
}

// ───────────────────────────── template meshes ─────────────────────────────

type Tri = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

/** Flat-shaded `MeshData` from triangles, each wound to face away from `centre` (closed or nearly closed convex shapes). */
function soup(tris: readonly Tri[], centre: readonly [number, number, number]): MeshData {
  const positions = new Float32Array(tris.length * 9), normals = new Float32Array(tris.length * 9), uvs = new Float32Array(tris.length * 6), indices = new Uint32Array(tris.length * 3);
  tris.forEach(([a, b, c], i) => {
    let u: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let v: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n: [number, number, number] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const mid: [number, number, number] = [(a[0] + b[0] + c[0]) / 3 - centre[0], (a[1] + b[1] + c[1]) / 3 - centre[1], (a[2] + b[2] + c[2]) / 3 - centre[2]];
    const flip = n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] < 0;
    const [p, q, r] = flip ? [a, c, b] : [a, b, c];
    u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    [p, q, r].forEach((pt, k) => {
      positions.set(pt, i * 9 + k * 3);
      normals.set([n[0] / l, n[1] / l, n[2] / l], i * 9 + k * 3);
      indices[i * 3 + k] = i * 3 + k;
    });
  });
  return { positions, normals, uvs, indices };
}

type P3 = readonly [number, number, number];

/** A unit box: x, z in -0.5..0.5, y in 0..1; five faces (no floor). */
function boxMesh(): MeshData {
  const A: P3 = [-0.5, 0, -0.5], B: P3 = [0.5, 0, -0.5], C: P3 = [0.5, 0, 0.5], D: P3 = [-0.5, 0, 0.5];
  const a: P3 = [-0.5, 1, -0.5], b: P3 = [0.5, 1, -0.5], c: P3 = [0.5, 1, 0.5], d: P3 = [-0.5, 1, 0.5];
  return soup([[A, B, b], [A, b, a], [B, C, c], [B, c, b], [C, D, d], [C, d, c], [D, A, a], [D, a, d], [a, b, c], [a, c, d]], [0, 0.5, 0]);
}

/** A unit gable roof: base x, z in -0.5..0.5 at y = 0, ridge along x at y = 1 (z = 0); two slopes and two gable ends (no underside). */
function roofMesh(): MeshData {
  const A: P3 = [-0.5, 0, -0.5], B: P3 = [0.5, 0, -0.5], C: P3 = [0.5, 0, 0.5], D: P3 = [-0.5, 0, 0.5];
  const r0: P3 = [-0.5, 1, 0], r1: P3 = [0.5, 1, 0];
  return soup([[D, C, r1], [D, r1, r0], [B, A, r0], [B, r0, r1], [C, B, r1], [A, D, r0]], [0, 0.3, 0]);
}

/** A trunk: a prism of radius 0.12 and height 1.2 (no caps). */
function trunkMesh(sides: number): MeshData {
  const tris: Tri[] = [];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const p: P3 = [0.12 * Math.cos(a0), 0, 0.12 * Math.sin(a0)], q: P3 = [0.12 * Math.cos(a1), 0, 0.12 * Math.sin(a1)];
    const pt: P3 = [p[0], 1.2, p[2]], qt: P3 = [q[0], 1.2, q[2]];
    tris.push([p, q, qt], [p, qt, pt]);
  }
  return soup(tris, [0, 0.6, 0]);
}

/** A conifer crown: a cone of base radius 1.2 at y = 0 and apex at y = 3.6 (HIGH adds the base). */
function coneMesh(sides: number, base: boolean): MeshData {
  const tris: Tri[] = [];
  const apex: P3 = [0, 3.6, 0];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const p: P3 = [1.2 * Math.cos(a0), 0, 1.2 * Math.sin(a0)], q: P3 = [1.2 * Math.cos(a1), 0, 1.2 * Math.sin(a1)];
    tris.push([p, q, apex]);
    if (base) tris.push([p, q, [0, 0, 0]]);
  }
  return soup(tris, [0, 1.2, 0]);
}

/** A broadleaf crown: an icosahedron of radius 1.5 centred at y = 1.5 (HIGH subdivides every face once: 80 faces). */
function icoMesh(subdivide: boolean): MeshData {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: P3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  const unit = (p: P3): P3 => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; };
  const v = raw.map(unit);
  const faces: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const tris: Tri[] = [];
  const at = (p: P3): P3 => [p[0] * 1.5, p[1] * 1.5 + 1.5, p[2] * 1.5];
  for (const [i, j, k] of faces) {
    const a = v[i]!, b = v[j]!, c = v[k]!;
    if (!subdivide) { tris.push([at(a), at(b), at(c)]); continue; }
    const ab = unit([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]), bc = unit([(b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (b[2] + c[2]) / 2]), ca = unit([(c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (c[2] + a[2]) / 2]);
    tris.push([at(a), at(ab), at(ca)], [at(ab), at(b), at(bc)], [at(ca), at(bc), at(c)], [at(ab), at(bc), at(ca)]);
  }
  return soup(tris, [0, 1.5, 0]);
}

export interface SurroundingsTemplates {
  box: MeshData;
  roof: MeshData;
  trunk: MeshData;
  /** [conifer, broadleaf]. */
  crowns: [MeshData, MeshData];
}

/** The low-poly shapes the instances are drawn with, in unit size (see the instance's scale): touch tiers get the plain ones. */
export function surroundingsTemplates(lod: SurroundingsLod): SurroundingsTemplates {
  const high = lod === 'HIGH';
  return { box: boxMesh(), roof: roofMesh(), trunk: trunkMesh(high ? 8 : 6), crowns: [coneMesh(high ? 12 : 7, high), icoMesh(high)] };
}

export interface SurroundingsGroundMesh extends MeshData {
  /** sRGB, 3 floats per vertex. */
  colors: Float32Array;
}

/** The ground plane, the lawn and the path as ONE mesh with vertex colours (one draw call); null for an empty layout. */
export function surroundingsGroundMesh(layout: SurroundingsLayout): SurroundingsGroundMesh | null {
  if (layout.empty || !layout.ground || !layout.plot) return null;
  const quads: { ring: readonly (readonly [number, number])[]; y: number; color: Rgb }[] = [];
  const g = layout.ground;
  quads.push({ ring: [[g.center[0] - g.half, g.center[1] - g.half], [g.center[0] - g.half, g.center[1] + g.half], [g.center[0] + g.half, g.center[1] + g.half], [g.center[0] + g.half, g.center[1] - g.half]], y: layout.groundY, color: SURROUNDINGS_GROUND_COLOR });
  quads.push({ ring: layout.plot.ring, y: layout.groundY + SURROUNDINGS_LAWN_LIFT, color: SURROUNDINGS_LAWN_COLOR });
  if (layout.path) quads.push({ ring: layout.path.ring, y: layout.groundY + SURROUNDINGS_PATH_LIFT, color: SURROUNDINGS_PATH_COLOR });
  const positions = new Float32Array(quads.length * 12), normals = new Float32Array(quads.length * 12), uvs = new Float32Array(quads.length * 8), colors = new Float32Array(quads.length * 12), indices = new Uint32Array(quads.length * 6);
  quads.forEach((q, i) => {
    const area = ringArea(q.ring as readonly V[]);
    // Counter-clockwise seen from above (+Y) is clockwise in (x, z): wind so the normal is +Y.
    const ring = area > 0 ? [q.ring[0]!, q.ring[3]!, q.ring[2]!, q.ring[1]!] : [...q.ring];
    ring.forEach((p, k) => {
      positions.set([p[0], q.y, p[1]], i * 12 + k * 3);
      normals.set([0, 1, 0], i * 12 + k * 3);
      colors.set(q.color, i * 12 + k * 3);
      uvs.set([p[0], p[1]], i * 8 + k * 2);
    });
    indices.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
  });
  return { positions, normals, uvs, indices, colors };
}

export interface SurroundingsStatsResult {
  drawCalls: number;
  triangles: number;
  trees: number;
  neighbours: number;
}

/** Static budget numbers (the draws and triangles the web will issue for this layout; the sky background counts as one draw call). */
export function surroundingsStats(layout: SurroundingsLayout): SurroundingsStatsResult {
  if (layout.empty) return { drawCalls: 0, triangles: 0, trees: 0, neighbours: 0 };
  const t = surroundingsTemplates(layout.lod);
  const tris = (m: MeshData) => m.indices.length / 3;
  const ins = layout.instances;
  const parts: [number, number][] = [
    [ins.neighbourBodies.length, tris(t.box)],
    [ins.neighbourRoofs.length, tris(t.roof)],
    [ins.trunks.length, tris(t.trunk)],
    [ins.crowns[0].length, tris(t.crowns[0])],
    [ins.crowns[1].length, tris(t.crowns[1])],
  ];
  const ground = surroundingsGroundMesh(layout);
  const groundTris = ground ? ground.indices.length / 3 : 0;
  return {
    drawCalls: 1 + (ground ? 1 : 0) + parts.filter(([n]) => n > 0).length,
    triangles: parts.reduce((s, [n, k]) => s + n * k, 0) + groundTris + 2,
    trees: layout.trees.length,
    neighbours: layout.neighbours.length,
  };
}
