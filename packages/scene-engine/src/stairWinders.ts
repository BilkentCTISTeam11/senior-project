import type { Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise } from './polygon';
import type { StairInput } from './stairs';

/**
 * P3-6e e2a: winders (pie-shaped treads that replace the quarter-turn landings of an L or U stair).
 *
 * Riser accounting (rev 2 R1): `n1 + winders + n2 = riserCount`. Flight 1 has `n1` full treads; its last riser (the
 * (n1 + 1)-th, at the turn's entry edge) lifts onto the first winder, so that riser is shared with the first winder.
 * Between the `m` winders sit `m - 1` risers; flight 2 has `n2` risers, its first one at the turn's exit edge. `flightSplit`
 * is `n1`, the risers before the first winder. `winderCount` is per quarter turn; U has two quarters (m = 2 x count).
 *
 * Geometry: the fan pivots on a point (L: the inner corner of the turn square; U: the centre of the well's end). A
 * core of radius `rho` around the pivot is left out (L: `innerRadius`; U: `flightGap / 2`, the well), so a winder's narrow
 * end is the chord between its two rays at that radius, never zero. Equal angles per quarter in v1.
 * Balanced winders (balansman: the treads of the adjacent flights are skewed so the walking-line going stays even) are a
 * follow-up. The walking line is 0.5 x width from the inner edge (radius `R` around the pivot); its going is the arc length
 * between a winder's two rays. Nosings are not added to winders.
 */
export interface StairWinder {
  /** Convex polygon, counter-clockwise (the core is left out). */
  polygon: Vec2[];
  /** Walking surface height. */
  y: number;
  /** The riser edge in front of this winder (inner point to outer point of its front ray). */
  riser: [Vec2, Vec2];
  pivot: Vec2;
  /** Going on the walking line (0.5 x width from the inner edge), arc length, m. */
  walkingGoing: number;
  /** Width of the narrow (inner) end: the chord at the core radius, m. */
  narrowEnd: number;
  /** The inner (core) edge, between the two rays. */
  inner: [Vec2, Vec2];
  /** The outer boundary path (outer end of the front ray, box corners, outer end of the back ray). */
  outer: Vec2[];
  /** P3-6f: radial wedges only: the inner arc (same angles as `outer`), from the front ray to the back ray. */
  innerArc?: Vec2[];
}

export interface WinderPlan {
  perQuarter: number;
  quarters: 1 | 2;
  /** Total winders. */
  count: number;
  /** Risers before the first winder. */
  n1: number;
  /** Risers of the second flight. */
  n2: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The winder split of a stair, or null (flat landings) when it is not an L/U winder stair or the risers do not fit. */
export function winderPlan(p: StairInput): WinderPlan | null {
  if (p.type === 'STRAIGHT' || p.type === 'SPIRAL' || p.type === 'HELICAL' || p.landing?.kind !== 'WINDERS') return null;
  const perQuarter = clamp(Math.round(p.landing.winderCount ?? 2), 2, 4);
  const quarters = p.type === 'L' ? 1 : 2;
  const count = perQuarter * quarters;
  const total = Math.max(1, Math.round(p.riserCount));
  if (total - count < 2) return null;
  const n1 = clamp(Math.round(p.flightSplit ?? (total - count) / 2), 1, total - count - 1);
  return { perQuarter, quarters, count, n1, n2: total - count - n1 };
}

export interface WinderBuildInput {
  pivot: Vec2;
  /** Unit vectors: from the pivot along the entry edge (outward) and along the exit edge (outward). */
  eIn: Vec2;
  eOut: Vec2;
  /** Region in local coordinates (s along eIn, t along eOut): s in [sMin, sMax], t in [0, tMax]. */
  sMin: number;
  sMax: number;
  tMax: number;
  perQuarter: number;
  quarters: 1 | 2;
  rho: number;
  /** Walking-line radius around the pivot. */
  walkRadius: number;
  y0: number;
  rise: number;
}

export function buildWinders(a: WinderBuildInput): { winders: StairWinder[]; arc: Vec2[] } {
  const world = (s: number, t: number): Vec2 => [a.pivot[0] + s * a.eIn[0] + t * a.eOut[0], a.pivot[1] + s * a.eIn[1] + t * a.eOut[1]];
  const dir = (ang: number): [number, number] => [Math.cos(ang), Math.sin(ang)];
  const hit = (ang: number): [number, number] => {
    const [c, s] = dir(ang);
    let l = Infinity;
    if (c > 1e-12) l = Math.min(l, a.sMax / c);
    else if (c < -1e-12) l = Math.min(l, a.sMin / c);
    if (s > 1e-12) l = Math.min(l, a.tMax / s);
    return [l * c, l * s];
  };
  const corners: { ang: number; p: [number, number] }[] = [{ ang: Math.atan2(a.tMax, a.sMax), p: [a.sMax, a.tMax] }];
  if (a.sMin < 0) corners.push({ ang: Math.atan2(a.tMax, a.sMin), p: [a.sMin, a.tMax] });
  corners.sort((x, y) => x.ang - y.ang);
  const step = Math.PI / 2 / a.perQuarter;
  const count = a.perQuarter * a.quarters;
  const winders: StairWinder[] = [];
  const arc: Vec2[] = [];
  for (let j = 0; j <= count; j++) {
    const [c, s] = dir(j * step);
    arc.push(world(a.walkRadius * c, a.walkRadius * s));
  }
  for (let j = 0; j < count; j++) {
    const a0 = j * step;
    const a1 = (j + 1) * step;
    const in0 = world(a.rho * Math.cos(a0), a.rho * Math.sin(a0));
    const in1 = world(a.rho * Math.cos(a1), a.rho * Math.sin(a1));
    const h0 = hit(a0);
    const h1 = hit(a1);
    const out0 = world(h0[0], h0[1]);
    const out1 = world(h1[0], h1[1]);
    const mid = corners.filter((q) => q.ang > a0 + 1e-9 && q.ang < a1 - 1e-9).map((q) => world(q.p[0], q.p[1]));
    const outer = [out0, ...mid, out1];
    winders.push({
      polygon: ensureCounterClockwise([in0, ...outer, in1]),
      y: a.y0 + j * a.rise,
      riser: [in0, out0],
      pivot: a.pivot,
      walkingGoing: a.walkRadius * step,
      narrowEnd: Math.hypot(in1[0] - in0[0], in1[1] - in0[1]),
      inner: [in0, in1],
      outer,
    });
  }
  return { winders, arc };
}
