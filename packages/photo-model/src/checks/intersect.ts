/**
 * OC-10a part 6, D5 `PARTS_INTERSECT` — solid parts that pass through each other. Measured on the built geometry.
 *
 * What is measured. Between two solids: how thick their shared volume is at its thickest (twice the radius of the
 * largest ball that fits in both). For a bar against a solid: how deep the bar's surface lies under the solid's.
 *
 * What is not a fault, by rule (no list of parts):
 *  1. One body: the pieces of one part, and a panel with the ring it fills (the builder makes them to meet).
 *  2. A weld: two thin bars, tubes or cords (`BAR_RADIUS_MAX`) may run into or through each other anywhere.
 *  3. A handle and the front our own code rooted it in.
 *  4. An end let in: one end of a part, with its whole cross-section, lies in the other no deeper than
 *     `JOINT_EMBED_MAX` (a leg in a top, a board in a board, a bar that ends in a seat).
 *  5. Set in: a solid that lies wholly inside another and reaches its surface (a front set flush into a carcass).
 *
 * What is a fault: `CROSSES` (two solids share volume and neither rule 4 nor 5 holds), `CUTS` (a bar's side lies in
 * a solid), `PIERCES` (a bar goes in and comes out, or lies in deeper than a joint), `SUNK` (a thin bar wholly inside
 * a solid), `SWALLOWED` (a solid wholly inside another, nowhere near its surface: it cannot be seen).
 */
import type { Blueprint, Instance } from '@keyif/scene-engine/blueprint';
import { add, bodiesOf, mm, mm3, norm, pieceBounds, pieceDistance, scale, solidDistance, solidsOf, sub, surfacePoints, unit, cross, type Piece, type Solid, type V3 } from './solids.js';

/**
 * Overlap up to this is touching, metres. From the draft reader, which already treats 3 mm as nothing (`SNAP_MM`: a
 * value within 3 mm of a face is put on it; drafts are whole millimetres). Not measured on products.
 */
export const INTERSECT_TOLERANCE = 0.003;
/**
 * An end let into another part lies at most this deep, metres. No measurement behind it: furniture board is 16 to
 * 40 mm and a seat or a top up to about 60 mm thick, so a leg drawn up to the top face of what it carries stays a joint.
 */
export const JOINT_EMBED_MAX = 0.06;
/** Pairs listed in a result; the count is always the whole number. */
export const INTERSECT_LISTED = 20;
/** Slack for arithmetic in floating point: 0.4 − 0.397 is a hair more than 0.003. */
const EPS = 1e-9;

export type IntersectKind = 'CROSSES' | 'CUTS' | 'PIERCES' | 'SUNK' | 'SWALLOWED';

export interface IntersectPair {
  /** Part ids, `a` before `b` in the builder's order. */
  a: string;
  b: string;
  kind: IntersectKind;
  /** Millimetres, one decimal: the deepest of the pair's primitives. */
  depthMm: number;
  /** Where, mm in the builder's frame (floor centre of the declared box; x right, y up, z front). */
  at: [number, number, number];
  /** How many pairs of primitives of the two parts intersect. */
  primitives: number;
}

export interface IntersectResult {
  /** Pairs of primitives measured (after the rules and the bounding boxes). */
  measured: number;
  /** Every pair of parts that intersect, deepest first, at most `INTERSECT_LISTED`. */
  pairs: IntersectPair[];
  /** The number of intersecting pairs of parts. */
  count: number;
  toleranceMm: number;
}

interface Hit {
  kind: IntersectKind;
  depth: number;
  at: V3;
}

const overlapBox = (a: { min: V3; max: V3 }, b: { min: V3; max: V3 }): { min: V3; max: V3 } | null => {
  const min = [0, 1, 2].map((i) => Math.max(a.min[i]!, b.min[i]!));
  const max = [0, 1, 2].map((i) => Math.min(a.max[i]!, b.max[i]!));
  if ([0, 1, 2].some((i) => max[i]! - min[i]! <= 0)) return null;
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
};

const DIRECTIONS: V3[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) DIRECTIONS.push(unit([x, y, z]));

/**
 * How thick the volume two convex pieces share is at its thickest, and where: the point deepest inside both, by a
 * search from a coarse grid (the depth inside a convex piece has one peak). Zero when they share nothing.
 */
export function sharedThickness(a: Piece, b: Piece): { thickness: number; at: V3 } {
  const region = overlapBox(pieceBounds(a), pieceBounds(b));
  if (!region) return { thickness: 0, at: [0, 0, 0] };
  if (a.kind === 'box' && b.kind === 'box') {
    const size = sub(region.max, region.min);
    return { thickness: Math.min(size[0], size[1], size[2]), at: scale(add(region.min, region.max), 0.5) };
  }
  const inside = (p: V3) => Math.min(-pieceDistance(a, p).d, -pieceDistance(b, p).d);
  const size = sub(region.max, region.min);
  let best: V3 = scale(add(region.min, region.max), 0.5);
  let value = inside(best);
  const GRID = 4;
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      for (let k = 0; k < GRID; k++) {
        const p: V3 = [region.min[0] + (size[0] * (i + 0.5)) / GRID, region.min[1] + (size[1] * (j + 0.5)) / GRID, region.min[2] + (size[2] * (k + 0.5)) / GRID];
        const v = inside(p);
        if (v > value) [best, value] = [p, v];
      }
    }
  }
  let step = Math.max(size[0], size[1], size[2]) / GRID;
  for (let round = 0; round < 600 && step > 2e-5; round++) {
    let moved = false;
    for (const direction of DIRECTIONS) {
      const p = add(best, scale(direction, step));
      const v = inside(p);
      if (v > value + 1e-9) {
        [best, value, moved] = [p, v, true];
      }
    }
    if (!moved) step /= 2;
  }
  return { thickness: Math.max(0, 2 * value), at: best };
}

/** Whether every point of `inner`'s surface lies in `outer` (within the tolerance), and whether any of it reaches `outer`'s surface. */
function containment(inner: Solid, outer: Solid): { contained: boolean; reaches: boolean } {
  let contained = true;
  let reaches = false;
  for (const { p } of surfacePoints(inner)) {
    const d = solidDistance(outer, p).d;
    if (d > INTERSECT_TOLERANCE + EPS) contained = false;
    if (d >= -INTERSECT_TOLERANCE - EPS) reaches = true;
  }
  return { contained, reaches };
}

const boxOf = (solid: Solid) => (solid.pieces.length === 1 && solid.pieces[0]!.kind === 'box' ? solid.pieces[0]! : null);

/** Two boxes: exact. An end slice of one of them, at most a joint deep, is an end let in. */
function boxPair(a: Extract<Piece, { kind: 'box' }>, b: Extract<Piece, { kind: 'box' }>): Hit | null {
  const region = overlapBox(a, b);
  if (!region) return null;
  const size = sub(region.max, region.min);
  const depth = Math.min(size[0], size[1], size[2]);
  if (depth <= INTERSECT_TOLERANCE + EPS) return null;
  const T = INTERSECT_TOLERANCE + EPS;
  for (const [inner, outer] of [[a, b], [b, a]] as const) {
    if ([0, 1, 2].every((i) => inner.min[i]! >= outer.min[i]! - T && inner.max[i]! <= outer.max[i]! + T)) {
      const reaches = [0, 1, 2].some((i) => inner.min[i]! - outer.min[i]! <= T || outer.max[i]! - inner.max[i]! <= T);
      return reaches ? null : { kind: 'SWALLOWED', depth, at: scale(add(region.min, region.max), 0.5) };
    }
    for (let k = 0; k < 3; k++) {
      const across = [0, 1, 2].filter((i) => i !== k);
      const whole = across.every((i) => size[i]! >= inner.max[i]! - inner.min[i]! - T);
      const fromEnd = region.min[k]! - inner.min[k]! <= T || inner.max[k]! - region.max[k]! <= T;
      if (whole && fromEnd && size[k]! <= JOINT_EMBED_MAX + EPS) return null;
    }
  }
  return { kind: 'CROSSES', depth, at: scale(add(region.min, region.max), 0.5) };
}

const AROUND = 8;
/** The largest radius of a round part. */
const thickness = (solid: Solid) => solid.pieces.reduce((most, piece) => (piece.kind === 'rod' ? Math.max(most, piece.radiusFrom, piece.radiusTo) : most), 0);
const STATIONS_MAX = 1000;

/**
 * A round bar, tube or cylinder against another solid: how deep its surface lies inside it, how much of its centre
 * line is inside, and which of its ends are.
 */
function rodAgainst(rod: Solid, other: Solid): Hit | null {
  let deepest = 0;
  let at: V3 = [0, 0, 0];
  let insideLength = 0;
  let length = 0;
  for (const piece of rod.pieces) {
    if (piece.kind !== 'rod') continue;
    const axis = sub(piece.to, piece.from);
    const pieceLength = norm(axis);
    length += pieceLength;
    // The stretch of the bar that can touch the other solid: where its centre line is within its radius of that solid's box.
    const reach = Math.max(piece.radiusFrom, piece.radiusTo);
    let [t0, t1] = [0, 1];
    for (let i = 0; i < 3 && t0 <= t1; i++) {
      const [low, high] = [other.min[i]! - reach, other.max[i]! + reach];
      if (Math.abs(axis[i]!) < 1e-12) {
        if (piece.from[i]! < low || piece.from[i]! > high) t1 = -1;
        continue;
      }
      const [p, q] = [(low - piece.from[i]!) / axis[i]!, (high - piece.from[i]!) / axis[i]!];
      t0 = Math.max(t0, Math.min(p, q));
      t1 = Math.min(t1, Math.max(p, q));
    }
    if (t0 > t1) continue;
    const w = unit(axis);
    const e1 = unit(cross(w, Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const e2 = cross(w, e1);
    // Sections half the tolerance apart (2.5 mm at most on a very long stretch): nothing a board thick slips between two.
    const stretch = (t1 - t0) * pieceLength;
    const stations = Math.max(4, Math.min(STATIONS_MAX, Math.ceil(stretch / (INTERSECT_TOLERANCE / 2))));
    for (let i = 0; i <= stations; i++) {
      const t = t0 + ((t1 - t0) * i) / stations;
      const centre = add(piece.from, scale(axis, t));
      const radius = piece.radiusFrom + (piece.radiusTo - piece.radiusFrom) * t;
      const onAxis = solidDistance(other, centre).d;
      // Further from the solid than the bar is thick: no point of this section is in it.
      if (onAxis > radius) continue;
      if (onAxis < 0) insideLength += stretch / (stations + 1);
      for (let k = 0; k < AROUND; k++) {
        const phi = (2 * Math.PI * k) / AROUND;
        const p = add(centre, add(scale(e1, radius * Math.cos(phi)), scale(e2, radius * Math.sin(phi))));
        const depth = -solidDistance(other, p).d;
        if (depth > deepest) [deepest, at] = [depth, p];
      }
    }
  }
  if (deepest <= INTERSECT_TOLERANCE + EPS) return null;
  const ends = rod.ends ?? [];
  // An end let in: one end is in the solid or on its surface, what lies in it is no longer than a joint, and the
  // deepest point is at that end (a splayed leg meets a top with a tilted cap: its edge is a few millimetres in).
  const reach = thickness(rod);
  const letIn = ends.filter((end) => solidDistance(other, end).d <= INTERSECT_TOLERANCE + EPS);
  if (letIn.length === 1 && insideLength <= JOINT_EMBED_MAX && norm(sub(at, letIn[0]!)) <= JOINT_EMBED_MAX + reach) return null;
  if (insideLength <= 0) return { kind: 'CUTS', depth: deepest, at };
  const endsInside = ends.filter((end) => solidDistance(other, end).d <= 0).length;
  const whole = (ends.length === 0 || endsInside === 2) && insideLength >= length * 0.98;
  if (whole) {
    if (rod.bar) return { kind: 'SUNK', depth: deepest, at };
    const { contained, reaches } = containment(rod, other);
    if (contained) return reaches ? null : { kind: 'SWALLOWED', depth: deepest, at };
  }
  return { kind: 'PIERCES', depth: deepest, at };
}

/** Two solids of which neither is round: a box and a slab, two slabs. */
function solidPair(a: Solid, b: Solid): Hit | null {
  let best = { thickness: 0, at: [0, 0, 0] as V3 };
  for (const pa of a.pieces) {
    for (const pb of b.pieces) {
      const next = sharedThickness(pa, pb);
      if (next.thickness > best.thickness) best = next;
    }
  }
  if (best.thickness <= INTERSECT_TOLERANCE + EPS) return null;
  for (const [inner, outer] of [[a, b], [b, a]] as const) {
    const { contained, reaches } = containment(inner, outer);
    if (contained) return reaches ? null : { kind: 'SWALLOWED', depth: best.thickness, at: best.at };
  }
  return { kind: 'CROSSES', depth: best.thickness, at: best.at };
}

const isRound = (solid: Solid) => solid.kind === 'frustum' || solid.kind === 'ring';
/** A handle and the front it is made on: our code names the handle after the front. */
const ownHandle = (a: Solid, b: Solid) => (a.role === 'handle' && a.part === `${b.part}.handle`) || (b.role === 'handle' && b.part === `${a.part}.handle`);

/** `PARTS_INTERSECT`: every pair of parts of the built model that pass through each other. */
export function checkPartsIntersect(instances: readonly Instance[], blueprint: Pick<Blueprint, 'panels'>): IntersectResult {
  const solids = solidsOf(instances);
  const bodies = bodiesOf(solids, blueprint);
  const found = new Map<string, IntersectPair>();
  let measured = 0;
  for (let j = 1; j < solids.length; j++) {
    for (let i = 0; i < j; i++) {
      const [a, b] = [solids[i]!, solids[j]!];
      if (bodies[i] === bodies[j]) continue;
      const region = overlapBox(a, b);
      if (!region || Math.min(...sub(region.max, region.min)) <= INTERSECT_TOLERANCE + EPS) continue;
      if (a.bar && b.bar) continue;
      if (ownHandle(a, b)) continue;
      measured += 1;
      let hit: Hit | null;
      const [boxA, boxB] = [boxOf(a), boxOf(b)];
      if (boxA && boxB) hit = boxPair(boxA, boxB);
      else if (isRound(a) || isRound(b)) {
        // The thinner round part is the one whose ends and centre line are read.
        const first = isRound(a) && (!isRound(b) || thickness(a) <= thickness(b)) ? a : b;
        hit = rodAgainst(first, first === a ? b : a);
      } else hit = solidPair(a, b);
      if (!hit) continue;
      const key = `${a.part}\u0000${b.part}`;
      const known = found.get(key);
      if (known) {
        known.primitives += 1;
        if (mm(hit.depth) > known.depthMm) Object.assign(known, { kind: hit.kind, depthMm: mm(hit.depth), at: mm3(hit.at) });
      } else found.set(key, { a: a.part, b: b.part, kind: hit.kind, depthMm: mm(hit.depth), at: mm3(hit.at), primitives: 1 });
    }
  }
  const pairs = [...found.values()].sort((p, q) => q.depthMm - p.depthMm || (p.a + p.b < q.a + q.b ? -1 : 1));
  return { measured, pairs: pairs.slice(0, INTERSECT_LISTED), count: pairs.length, toleranceMm: mm(INTERSECT_TOLERANCE) };
}
