import { CEILING_OPENING_LIMITS, type CeilingOpening, type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';

/**
 * LV-8g-2: the pure handle math of the skylight editor (plan metres, room frame). The footprint convention is the engine's: `x, z` is the CENTRE,
 * the width axis is u = (cos r, -sin r), the depth axis v = (sin r, cos r), `rotationY` r turns the rectangle about its centre.
 */
export type OpeningRectLike = Pick<CeilingOpening, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>;
export const r2 = (v: number): number => Math.round(v * 100) / 100;
const { minSide, maxSide, clearance } = CEILING_OPENING_LIMITS;
const clampSide = (v: number): number => Math.min(maxSide, Math.max(minSide, v));

export const axes = (o: Pick<OpeningRectLike, 'rotationY'>): { u: Vec2; v: Vec2 } => ({
  u: [Math.cos(o.rotationY), -Math.sin(o.rotationY)],
  v: [Math.sin(o.rotationY), Math.cos(o.rotationY)],
});

/** The four corners in the order (-,-) (+,-) (+,+) (-,+) of the width/depth axes (index = corner id of the resize handles). */
export function openingCorners(o: OpeningRectLike): Vec2[] {
  const { u, v } = axes(o);
  const hw = o.width / 2;
  const hd = o.depth / 2;
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([a, b]) => [o.x + u[0] * a * hw + v[0] * b * hd, o.z + u[1] * a * hw + v[1] * b * hd] as Vec2);
}

/** Dragging corner `index` to `p`: the opposite corner stays, sides are clamped to 0.30-3.0 m and rounded to 1 cm. The rotation is kept. */
export function resizeFromCorner(o: OpeningRectLike, index: number, p: Vec2): OpeningRectLike {
  const corners = openingCorners(o);
  const opposite = corners[(index + 2) % 4]!;
  const { u, v } = axes(o);
  const dx = p[0] - opposite[0];
  const dz = p[1] - opposite[1];
  const su = Math.sign(dx * u[0] + dz * u[1]) || (index === 1 || index === 2 ? 1 : -1);
  const sv = Math.sign(dx * v[0] + dz * v[1]) || (index === 2 || index === 3 ? 1 : -1);
  const width = r2(clampSide(Math.abs(dx * u[0] + dz * u[1])));
  const depth = r2(clampSide(Math.abs(dx * v[0] + dz * v[1])));
  // The new centre lies half the (clamped) sides from the fixed opposite corner, towards the dragged one.
  return {
    x: r2(opposite[0] + (u[0] * su * width + v[0] * sv * depth) / 2),
    z: r2(opposite[1] + (u[1] * su * width + v[1] * sv * depth) / 2),
    width,
    depth,
    rotationY: o.rotationY,
  };
}

/** The knob that rotates the opening: beyond the middle of the +u edge. */
export function rotateKnob(o: OpeningRectLike, reach: number): Vec2 {
  const { u } = axes(o);
  const d = o.width / 2 + reach;
  return [o.x + u[0] * d, o.z + u[1] * d];
}

/** A rotation wrapped to (-pi, pi] and rounded to 0.1 degree. */
export function normRotation(r: number): number {
  let a = r % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  else if (a <= -Math.PI) a += 2 * Math.PI;
  return (Math.round(((a * 180) / Math.PI) * 10) / 10) * (Math.PI / 180);
}

const TAU = Math.PI * 2;
const wrap = (a: number): number => ((a % TAU) + TAU) % TAU;
/** Wall directions as rotations of the width axis, mod 90 degrees (a rectangle turned 90 degrees is the same shape with its sides swapped). */
export function wallRotations(polygon: readonly Vec2[]): number[] {
  return wallsOf(polygon as Vec2[]).map((w) => wrap(Math.atan2(-w.dir[1], w.dir[0])) % (Math.PI / 2));
}
const angDiff = (a: number, b: number): number => {
  const d = Math.abs(wrap(a) - wrap(b)) % (Math.PI / 2);
  return Math.min(d, Math.PI / 2 - d);
};

/** The rotation that turns the width axis towards `p` seen from the centre; with `snap` it prefers a wall direction within 5 degrees, else steps of 15 degrees. */
export function rotateTowards(o: OpeningRectLike, p: Vec2, polygon: readonly Vec2[], snap: boolean): number {
  let r = Math.atan2(-(p[1] - o.z), p[0] - o.x);
  if (snap) {
    const tol = (5 * Math.PI) / 180;
    const wall = wallRotations(polygon).find((w) => angDiff(r, w) <= tol);
    if (wall !== undefined) {
      // keep the quadrant the user is in: the nearest multiple of 90 degrees plus the wall angle
      const k = Math.round((r - wall) / (Math.PI / 2));
      r = wall + k * (Math.PI / 2);
    } else r = Math.round(r / ((15 * Math.PI) / 180)) * ((15 * Math.PI) / 180);
  }
  return Math.round(((r * 180) / Math.PI) * 10) / 10 * (Math.PI / 180);
}

/** "Duvara hizala": the rotation of the wall nearest to the centre (mod 90 degrees, in (-45, 45] degrees). */
export function alignedRotation(o: OpeningRectLike, polygon: readonly Vec2[]): number {
  const walls = wallsOf(polygon as Vec2[]);
  let best = walls[0];
  let bd = Infinity;
  for (const w of walls) {
    const t = Math.max(0, Math.min(w.length, (o.x - w.start[0]) * w.dir[0] + (o.z - w.start[1]) * w.dir[1]));
    const d = Math.hypot(w.start[0] + w.dir[0] * t - o.x, w.start[1] + w.dir[1] * t - o.z);
    if (d < bd) {
      bd = d;
      best = w;
    }
  }
  if (!best) return o.rotationY;
  let r = Math.atan2(-best.dir[1], best.dir[0]);
  r -= Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
  return Math.round(((r * 180) / Math.PI) * 10) / 10 * (Math.PI / 180);
}

/**
 * Snap a moved opening to the 0.50 m clearance line of the walls: when the nearest corner of the rectangle is within `tolerance` (12 px of metres) of
 * exactly `clearance` from a wall, the centre is shifted so it sits on that line. Two passes (the walls of the second axis); a 1 cm rounding follows.
 */
export function snapToClearance(o: OpeningRectLike, polygon: readonly Vec2[], tolerance: number): OpeningRectLike {
  let cur = { ...o };
  const walls = wallsOf(polygon as Vec2[]);
  for (let pass = 0; pass < 2; pass++) {
    let bestShift: Vec2 | null = null;
    let bestAbs = tolerance;
    for (const w of walls) {
      const dist = Math.min(...openingCorners(cur).map((c) => (c[0] - w.start[0]) * w.inwardNormal[0] + (c[1] - w.start[1]) * w.inwardNormal[1]));
      const delta = clearance - dist;
      if (Math.abs(delta) <= bestAbs && Math.abs(delta) > 1e-9) {
        bestAbs = Math.abs(delta);
        bestShift = [w.inwardNormal[0] * delta, w.inwardNormal[1] * delta];
      }
    }
    if (!bestShift) break;
    cur = { ...cur, x: cur.x + bestShift[0], z: cur.z + bestShift[1] };
  }
  return { ...cur, x: r2(cur.x), z: r2(cur.z) };
}
