import type { Vec2 } from '@keyif/scene-schema';
import { pointInPolygon } from './polygon';
import type { RailingPath, StairRailingsGeometry } from './stairRailings';

/**
 * P3-6h: a side railing, baluster or newel that stands outside the rooms below the stair ("railing goes into a wall"). Pure;
 * home frame, metres.
 *
 * Checked: every railing path that is not a wall handrail and not a guard (`inner`, `outer`, `well`), their balusters and
 * the newels. Paths are sampled in plan every `RAILING_WALL_SAMPLE_STEP` (5 cm). A sample is "in wall" when it lies outside
 * every polygon of `polygons` (the placed rooms of the stair's lower level, home frame) by more than
 * `RAILING_WALL_TOLERANCE` (3 cm); the wall body is just outside the room polygon, so a point beyond the wall line is
 * either in the wall (up to `WALL_THICKNESS`) or outside the house. Samples whose walking surface is within 0.05 m of
 * `upperY` or above are ignored (the upper floor and its stairwell guard are handled elsewhere). Nothing is reported
 * without polygons.
 */
export const RAILING_WALL_SAMPLE_STEP = 0.05;
export const RAILING_WALL_TOLERANCE = 0.03;
const SURFACE_MARGIN = 0.05;

export interface RailingInWall {
  /** The deepest sample, m outside the nearest room polygon. */
  value: number;
  /** The side of the worst sample (a `well` rail counts as `inner`); absent when the worst sample is a newel. */
  side?: 'inner' | 'outer';
}

const segDist = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
};

/** Distance of `p` outside the nearest polygon: 0 when it is inside (or on) any of them. */
function outsideDistance(p: Vec2, polygons: readonly (readonly Vec2[])[]): number {
  let best = Infinity;
  for (const poly of polygons) {
    if (pointInPolygon(p, poly)) return 0;
    for (let i = 0; i < poly.length; i++) best = Math.min(best, segDist(p, poly[i]!, poly[(i + 1) % poly.length]!));
  }
  return best;
}

const sideOf = (path: RailingPath): 'inner' | 'outer' => (path.kind === 'outer' ? 'outer' : 'inner');

export function railingsInWall(railings: StairRailingsGeometry | null, polygons: readonly (readonly Vec2[])[], upperY: number): RailingInWall | null {
  if (!railings || polygons.length === 0) return null;
  const limit = upperY - SURFACE_MARGIN;
  let worst: RailingInWall | null = null;
  const test = (x: number, z: number, surface: number, side: 'inner' | 'outer' | undefined): void => {
    if (!(surface < limit)) return;
    const d = outsideDistance([x, z], polygons);
    if (d > RAILING_WALL_TOLERANCE && (worst === null || d > worst.value)) worst = side ? { value: d, side } : { value: d };
  };
  for (const path of railings.paths) {
    if (path.kind === 'wall' || path.kind === 'guard') continue;
    const side = sideOf(path);
    const pts = path.points;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const surface = path.surface[Math.min(i, path.surface.length - 1)] ?? a[1];
      test(a[0], a[2], surface, side);
      const b = pts[i + 1];
      if (!b) continue;
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const n = Math.ceil(len / RAILING_WALL_SAMPLE_STEP - 1e-9);
      for (let k = 1; k < n; k++) test(a[0] + (k / n) * (b[0] - a[0]), a[2] + (k / n) * (b[2] - a[2]), surface, side);
    }
    for (const b of path.balusters) test(b.foot[0], b.foot[2], b.foot[1], side);
  }
  for (const n of railings.newels) test(n.foot[0], n.foot[2], n.foot[1], undefined);
  return worst;
}
