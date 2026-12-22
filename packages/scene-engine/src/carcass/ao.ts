/**
 * CV3-09r-3 — baked ambient occlusion for the inside of a carcass: one factor per vertex, no screen-space pass, no extra
 * draw call. The web multiplies it into the vertex colour of the carcass mesh, so it dims the diffuse and the environment
 * light alike. Only faces that look into a closed-in cavity (sides, back, bottom, shelf tops and undersides, dividers) are
 * shaded and subdivided into a 3x3 grid (the corner and depth gradients need vertices inside the face); every other face,
 * the whole exterior included, keeps its four vertices and a factor of exactly 1.
 *
 * The factor of a cavity vertex is `1 - 0.75 * (1 - contact)`, then a depth fade towards the back and a small cut for
 * downward-facing faces (the undersides), clamped to [`AO_MIN`, 1]. `contact` is the product over the nearby carcass
 * panels of `1 - 0.28 * (1 - d / AO_RADIUS)^2` (d = distance from the vertex, lifted 1 mm off its face, to the panel).
 * A single wall gives about 0.80 at the edge, an inside corner about 0.68, the deepest back corner about 0.6; the middle of an
 * open face stays near 0.85-1, so an open wardrobe has depth but is never a black hole.
 */
import type { Part } from './partFormat';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS } from './partFormat';

type V3 = [number, number, number];
interface Box {
  key: string;
  min: V3;
  max: V3;
}

/** Darkest factor a vertex can get. */
export const AO_MIN = 0.55;
/** Reach of the contact darkening and spacing of the extra grid lines, metres. */
export const AO_RADIUS = 0.12;
const LIFT = 0.001;
const BURIED = 0.0002;
const CONTACT = 0.28;
const CONTACT_SCALE = 0.75;
const DEPTH_CUT = 0.12;
const DOWN_CUT = 0.92;
const STRUCTURE = new Set(['SIDE', 'TOP', 'BOTTOM', 'BACK']);
const COVERS = new Set(['DOOR', 'DRAWER_FRONT', 'SLIDING_PANEL']);

export interface AoOptions {
  /**
   * The parts that make up the carcass for the occlusion test (default: the parts being meshed). A caller meshing a subset
   * of a module (one material variant) passes the whole Part list.
   */
  context?: readonly Part[];
  /** Skip cavity faces that an opaque front covers (kitchen modules and closed storage: nobody sees them, no triangles spent). */
  cullBehindFronts?: boolean;
}

export interface AoContext {
  /** True when the box of `self` at this face gets shaded: its centre lies in a closed-in cavity and is not hidden. */
  cavityFace(centre: V3, normal: V3, xy: readonly [number, number, number, number]): boolean;
  /** The factor of one vertex on a cavity face (`self` = the part's own key, which is not an occluder of its own face). */
  factor(p: V3, normal: V3, self: string): number;
}

export function partBox(p: Pick<Part, 'sizeMm' | 'positionMm' | 'thicknessAxis'>, key = ''): Box {
  const idx = { x: 0, y: 1, z: 2 } as const;
  const ext: V3 = [0, 0, 0];
  ext[idx[PART_LENGTH_AXIS[p.thicknessAxis]]] = p.sizeMm[0] / PART_UNITS_PER_METRE;
  ext[idx[PART_WIDTH_AXIS[p.thicknessAxis]]] = p.sizeMm[1] / PART_UNITS_PER_METRE;
  ext[idx[p.thicknessAxis]] = p.sizeMm[2] / PART_UNITS_PER_METRE;
  const c = p.positionMm.map((v) => v / PART_UNITS_PER_METRE);
  return { key, min: [c[0]! - ext[0] / 2, c[1]! - ext[1] / 2, c[2]! - ext[2] / 2], max: [c[0]! + ext[0] / 2, c[1]! + ext[1] / 2, c[2]! + ext[2] / 2] };
}

const distance = (q: V3, b: Box): number => {
  const dx = Math.max(b.min[0] - q[0], 0, q[0] - b.max[0]);
  const dy = Math.max(b.min[1] - q[1], 0, q[1] - b.max[1]);
  const dz = Math.max(b.min[2] - q[2], 0, q[2] - b.max[2]);
  return Math.hypot(dx, dy, dz);
};

const buried = (q: V3, b: Box): boolean => [0, 1, 2].every((i) => q[i]! > b.min[i]! + BURIED && q[i]! < b.max[i]! - BURIED);

/** Does the axis ray from `q` along `sign * axis` hit the box (a ray that starts on its surface and leaves counts as a miss)? */
function hits(q: V3, axis: 0 | 1 | 2, sign: 1 | -1, b: Box): boolean {
  for (const o of [0, 1, 2] as const) {
    if (o === axis) continue;
    if (q[o]! < b.min[o]! - BURIED || q[o]! > b.max[o]! + BURIED) return false;
  }
  return sign > 0 ? b.max[axis]! > q[axis]! + BURIED && b.min[axis]! >= q[axis]! - BURIED : b.min[axis]! < q[axis]! - BURIED && b.max[axis]! <= q[axis]! + BURIED;
}

/** The occlusion context of a Part list, or null when it has no closed carcass (no SIDE/TOP/BOTTOM/BACK panel). */
export function createAoContext(parts: readonly Part[], options: AoOptions = {}): AoContext | null {
  const source = options.context ?? parts;
  const panels = source.filter((p) => p.slot === 'carcass' && p.visible && p.group === undefined);
  const occluders = panels.map((p) => partBox(p, p.key));
  const structure = panels.filter((p) => STRUCTURE.has(p.role)).map((p) => partBox(p));
  if (structure.length < 4) return null;
  const env = {
    min: [0, 1, 2].map((i) => Math.min(...structure.map((b) => b.min[i]!))) as V3,
    max: [0, 1, 2].map((i) => Math.max(...structure.map((b) => b.max[i]!))) as V3,
  };
  const covers = options.cullBehindFronts ? source.filter((p) => COVERS.has(p.role) && p.slot === 'front').map((p) => partBox(p)) : [];
  const depth = env.max[2] - env.min[2];
  const covered = (x: number, y: number, z: number) => covers.some((c) => x >= c.min[0] - 0.001 && x <= c.max[0] + 0.001 && y >= c.min[1] - 0.001 && y <= c.max[1] + 0.001 && c.min[2] >= z - 0.001);

  return {
    cavityFace(centre, normal, xy) {
      const q: V3 = [centre[0] + normal[0] * LIFT, centre[1] + normal[1] * LIFT, centre[2] + normal[2] * LIFT];
      if (q.some((v, i) => v < env.min[i]! + BURIED || v > env.max[i]! - BURIED)) return false;
      if (occluders.some((b) => buried(q, b))) return false;
      let blocked = 0;
      for (const [axis, sign] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, -1]] as const) if (occluders.some((b) => hits(q, axis, sign, b))) blocked++;
      if (blocked < 4) return false;
      if (covers.length) {
        const [x0, y0, x1, y1] = xy;
        const inset = Math.min(0.002, (x1 - x0) / 2, (y1 - y0) / 2);
        const pts: [number, number][] = [[(x0 + x1) / 2, (y0 + y1) / 2], [x0 + inset, y0 + inset], [x1 - inset, y0 + inset], [x1 - inset, y1 - inset], [x0 + inset, y1 - inset]];
        if (pts.every(([x, y]) => covered(x, y, q[2]))) return false;
      }
      return true;
    },
    factor(p, normal, self) {
      const q: V3 = [p[0] + normal[0] * LIFT, p[1] + normal[1] * LIFT, p[2] + normal[2] * LIFT];
      let contact = 1;
      for (const b of occluders) {
        if (b.key === self) continue;
        const d = distance(q, b);
        if (d < AO_RADIUS) contact *= 1 - CONTACT * (1 - d / AO_RADIUS) ** 2;
      }
      let ao = 1 - CONTACT_SCALE * (1 - contact);
      if (depth > 0) ao *= 1 - DEPTH_CUT * Math.min(1, Math.max(0, (env.max[2] - q[2]) / depth));
      if (normal[1] < -0.5) ao *= DOWN_CUT;
      return Math.min(1, Math.max(AO_MIN, ao));
    },
  };
}
