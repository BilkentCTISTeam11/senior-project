/**
 * OC-10a part 6, D5 `PART_FLOATS` — every part touches the floor or a part that does. Measured on the built geometry.
 *
 * A body is the pieces of one part, and a panel with the ring it fills. Two bodies touch when a point on the surface
 * of one lies within `CONTACT_TOLERANCE` of the other. A body is held when a chain of touching bodies leads from it to
 * the floor; otherwise it is `NO_SUPPORT`.
 *
 * That alone would pass the fault this check exists for: a rigid cushion that touched a lopsided bowl of cords at one
 * edge and hung free everywhere else. So a body that only lies on others is looked at all round:
 *
 *  - A contact fixes a body when it is a weld (two thin bars), face on face (two flat faces: a door on a carcass, a
 *    leg's end under a top), or one part let into the other. A fixed body is held by that joint.
 *  - A body with no such contact only lies where it touches. It is held when it is balanced: seen from above, its
 *    centre stands inside the outline of the points where it touches (`BALANCE_SLACK` allowed), as a shelf does that
 *    lies on a rail at each end.
 *  - A rigid shape laid in a bowl of cords cannot touch them all round, so a body that is not balanced on what it
 *    touches is still held when it is cradled: in each of eight sectors round its centre, seen from above, some
 *    point of it has another part within `LYING_REACH`. A sector with nothing that near hovers, and the body is
 *    `ONE_SIDED`.
 */
import type { Blueprint, Instance } from '@keyif/scene-engine/blueprint';
import { SURFACE_STEP, bodiesOf, mm, solidDistance, solidsOf, surfacePoints, type Solid, type V3 } from './solids.js';

/**
 * Two surfaces this close touch, metres. The builder's own floor rule (`FLOOR_GAP`: a model whose lowest part starts
 * more than 5 mm up is `NOT_ON_FLOOR`), used for the floor and between parts. Not measured on products.
 */
export const CONTACT_TOLERANCE = 0.005;
/**
 * A lying body lies on what is within this of its surface, metres. The builder's own statement of a cushion laid on
 * a bowl of cords (`blueprint.test.ts`, "so no side of it floats": a cord within 30 mm under every quarter of its
 * rim). Not measured on products: whether a gap under 30 mm shows in a render is for the calibration.
 */
export const LYING_REACH = 0.03;
/** How far outside the outline of its touching points a lying body's centre may stand and still be balanced: one step of the surface sampling. Not a measurement. */
export const BALANCE_SLACK = SURFACE_STEP;
/** The sectors round a lying body's centre, seen from above. Eight, where the builder's statement has four quarters: a hovering side cannot hide in a quarter that also holds a touching one. */
export const LYING_SECTORS = 8;
/** A lying body's surface is read this closely, metres: a third of the reach, so that the sampling moves a gap by a few millimetres at most. */
const LYING_STEP = 0.01;
/** Gaps are measured up to this, metres; beyond it a sector simply has nothing near. */
const FAR = 0.5;
/** Bodies listed in a result; the count is always the whole number. */
export const FLOATS_LISTED = 20;

export interface FloatingBody {
  /** The part ids of the body (a panel and its ring are one body), in the builder's order. */
  parts: string[];
  /** `NO_SUPPORT`: nothing it touches leads to the floor. `ONE_SIDED`: it lies on something, but not under its centre, and a side of it hovers. */
  kind: 'NO_SUPPORT' | 'ONE_SIDED';
  /** `NO_SUPPORT`: mm to the nearest thing that is held, or to the floor. `ONE_SIDED`: mm its most hovering side is from the nearest part (500 when nothing is nearer). */
  gapMm: number;
  /** The part nearest to it (`NO_SUPPORT`) or the one it lies on (`ONE_SIDED`); `FLOOR` for the floor. */
  nearest: string;
  /** Surface points that touch another body. */
  contacts: number;
}

/** A body that only lies on others (no weld, no face on face, nothing let in): what was measured. */
export interface LyingBody {
  parts: string[];
  /** The part nearest to it: what it lies on. */
  on: string;
  /** mm its centre stands outside the outline of the points where it touches, seen from above; 0 inside it. */
  offMm: number;
  /** The largest, over the sectors round its centre, of the sector's smallest gap to another part, mm. Null when a sector has nothing within half a metre. */
  hoverMm: number | null;
}

export interface FloatsResult {
  bodies: number;
  floating: FloatingBody[];
  count: number;
  /** Every body that only lies on others, whether it passed or not. */
  lying: LyingBody[];
  toleranceMm: number;
  lyingReachMm: number;
}

interface Contact {
  /** Where, seen from above. */
  x: number;
  z: number;
  other: number;
  fixes: boolean;
}

/** The convex outline of points in a plane (monotone chain). */
function outline(points: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted.map((point) => [point[0], point[1]]);
  const turn = (o: readonly number[], a: readonly number[], b: readonly number[]) => (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const half = (list: readonly (readonly [number, number])[]) => {
    const out: [number, number][] = [];
    for (const point of list) {
      while (out.length >= 2 && turn(out[out.length - 2]!, out[out.length - 1]!, point) <= 0) out.pop();
      out.push([point[0], point[1]]);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** How far a point lies outside a convex outline (counter-clockwise, or a point or a line); 0 inside it. */
function outside(point: readonly [number, number], hull: readonly (readonly [number, number])[]): number {
  if (hull.length === 0) return Infinity;
  if (hull.length === 1) return Math.hypot(point[0] - hull[0]![0], point[1] - hull[0]![1]);
  let least = Infinity;
  let within = hull.length >= 3;
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i]!, hull[(i + 1) % hull.length]!];
    const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
    if (dx * (point[1] - a[1]) - dz * (point[0] - a[0]) < 0) within = false;
    const k = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    least = Math.min(least, Math.hypot(point[0] - a[0] - k * dx, point[1] - a[1] - k * dz));
  }
  return within ? 0 : least;
}

/** `PART_FLOATS`: the bodies of the built model that nothing holds. */
export function checkPartFloats(instances: readonly Instance[], blueprint: Pick<Blueprint, 'panels'>): FloatsResult {
  const solids = solidsOf(instances);
  const bodyOf = bodiesOf(solids, blueprint);
  const count = bodyOf.reduce((most, body) => Math.max(most, body + 1), 0);
  const members: Solid[][] = Array.from({ length: count }, () => []);
  solids.forEach((solid, i) => members[bodyOf[i]!]!.push(solid));
  // A hair of slack for arithmetic in floating point (0.305 − 0.3 is a hair more than 0.005).
  const T = CONTACT_TOLERANCE + 1e-9;
  const onFloor = members.map((list) => list.some((solid) => solid.min[1] <= T));
  const contacts: Contact[][] = Array.from({ length: count }, () => []);
  const points = solids.map((solid) => surfacePoints(solid));

  for (let i = 0; i < solids.length; i++) {
    const a = solids[i]!;
    const near = solids.filter((b, j) => bodyOf[j] !== bodyOf[i] && [0, 1, 2].every((k) => a.min[k]! <= b.max[k]! + T && a.max[k]! >= b.min[k]! - T));
    if (near.length === 0) continue;
    for (const { p, flat } of points[i]!) {
      for (const b of near) {
        if ([0, 1, 2].some((k) => p[k]! < b.min[k]! - T || p[k]! > b.max[k]! + T)) continue;
        const to = solidDistance(b, p);
        if (to.d > T) continue;
        const fixes = (a.bar && b.bar) || (flat && to.flat) || to.d < -T;
        contacts[bodyOf[i]!]!.push({ x: p[0], z: p[2], other: bodyOf[b.index]!, fixes });
        contacts[bodyOf[b.index]!]!.push({ x: p[0], z: p[2], other: bodyOf[i]!, fixes });
      }
    }
  }

  // Held: reached from the floor through touching bodies.
  const held = [...onFloor];
  const queue = held.flatMap((yes, body) => (yes ? [body] : []));
  while (queue.length > 0) {
    const body = queue.pop()!;
    for (const contact of contacts[body]!) {
      if (!held[contact.other]) {
        held[contact.other] = true;
        queue.push(contact.other);
      }
    }
  }

  const partsOf = (body: number) => [...new Set(members[body]!.map((solid) => solid.part))];
  const floating: FloatingBody[] = [];
  const lying: LyingBody[] = [];
  for (let body = 0; body < count; body++) {
    const own = contacts[body]!;
    if (!held[body]) {
      // The gap to the nearest held thing: the floor, or a part that is held.
      let gap = Math.min(...members[body]!.map((solid) => solid.min[1]));
      let nearest = 'FLOOR';
      for (const solid of members[body]!) {
        for (const { p } of points[solid.index]!) {
          for (const other of solids) {
            if (!held[bodyOf[other.index]!]) continue;
            if ([0, 1, 2].some((k) => p[k]! < other.min[k]! - gap || p[k]! > other.max[k]! + gap)) continue;
            const d = solidDistance(other, p).d;
            if (d < gap) [gap, nearest] = [d, other.part];
          }
        }
      }
      floating.push({ parts: partsOf(body), kind: 'NO_SUPPORT', gapMm: mm(Math.max(0, gap)), nearest, contacts: own.length });
      continue;
    }
    if (onFloor[body] || own.some((contact) => contact.fixes)) continue;
    // It only lies on what it touches: it must be balanced on that, or cradled all round.
    const volume = members[body]!.reduce((sum, solid) => sum + solid.volume, 0);
    const centre: V3 = [0, 1, 2].map((k) => members[body]!.reduce((sum, solid) => sum + solid.volume * solid.centre[k]!, 0) / volume) as unknown as V3;
    const sectors: (number | null)[] = Array.from({ length: LYING_SECTORS }, () => null);
    let least = Infinity;
    let on = partsOf(own[0]!.other)[0]!;
    for (const solid of members[body]!) {
      for (const { p } of surfacePoints(solid, LYING_STEP, 4)) {
        const sector = Math.floor(((Math.atan2(p[2] - centre[2], p[0] - centre[0]) + 2 * Math.PI) % (2 * Math.PI)) / ((2 * Math.PI) / LYING_SECTORS)) % LYING_SECTORS;
        let gap = sectors[sector] ?? FAR;
        for (const other of solids) {
          if (bodyOf[other.index] === body) continue;
          if ([0, 1, 2].some((k) => p[k]! < other.min[k]! - gap || p[k]! > other.max[k]! + gap)) continue;
          const d = Math.max(0, solidDistance(other, p).d);
          if (d < gap) gap = d;
          if (d < least) [least, on] = [d, other.part];
        }
        sectors[sector] = gap;
      }
    }
    // A sector with no point of the body in it says nothing (a long thin thing has none across itself).
    const filled = sectors.filter((gap): gap is number => gap !== null);
    const hover = Math.max(...filled);
    const off = outside([centre[0], centre[2]], outline(own.map((contact) => [contact.x, contact.z] as const)));
    lying.push({ parts: partsOf(body), on, offMm: mm(off), hoverMm: hover < FAR ? mm(hover) : null });
    if (off > BALANCE_SLACK + 1e-9 && hover > LYING_REACH + 1e-9) floating.push({ parts: partsOf(body), kind: 'ONE_SIDED', gapMm: mm(hover), nearest: on, contacts: own.length });
  }
  floating.sort((a, b) => b.gapMm - a.gapMm || (a.parts[0]! < b.parts[0]! ? -1 : 1));
  return { bodies: count, floating: floating.slice(0, FLOATS_LISTED), count: floating.length, lying, toleranceMm: mm(CONTACT_TOLERANCE), lyingReachMm: mm(LYING_REACH) };
}
