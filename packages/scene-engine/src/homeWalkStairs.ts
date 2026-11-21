import type { Vec2 } from '@keyif/scene-schema';
import type { StairFlight, StairLayout } from './stairs';
import { boxOf, dot, inBox, insideRing, sub, type Box } from './homeWalkMath';
import type { WalkStair, WalkStairPiece } from './homeWalkTypes';
import { ensureCounterClockwise } from './polygon';

/**
 * P3-7 S11c: a stair as walkable pieces (pure, home frame). A flight is a ramp whose height runs from the floor at its first riser (u = 0) through
 * the tread tops (at the middle of each tread) to the top of its last riser; landings, winders and radial wedges are flat pieces at their `y`.
 * Verified against `stairLayout`: consecutive profile entries of a flight tile it without gaps (`stairs.test.ts` shape), so the ramp is built from the
 * profile and the risers, never from `baseY` (flight 2's `baseY` is the stringer foot, not the landing).
 */

const rampKnots = (f: StairFlight): { knots: [number, number][]; endU: number } | null => {
  const r = f.risers;
  if (r.length === 0) return null;
  const endU = r[r.length - 1]!.u;
  const knots: [number, number][] = [[r[0]!.u, r[0]!.y0]];
  for (const p of f.profile) knots.push([(p.u0 + p.u1) / 2, p.y]);
  knots.push([endU, r[r.length - 1]!.y1]);
  // Strictly increasing u (a flat run of 0 length or a one-riser flight can repeat a knot).
  const out: [number, number][] = [];
  for (const k of knots) {
    const last = out[out.length - 1];
    if (last && k[0] <= last[0] + 1e-9) {
      if (Math.abs(k[0] - last[0]) <= 1e-9) out[out.length - 1] = k;
      continue;
    }
    out.push(k);
  }
  return out.length >= 2 ? { knots: out, endU } : null;
};

const rect = (start: Vec2, dir: Vec2, perp: Vec2, u0: number, u1: number, hw: number): Vec2[] => {
  const pt = (u: number, l: number): Vec2 => [start[0] + dir[0] * u + perp[0] * l, start[1] + dir[1] * u + perp[1] * l];
  return ensureCounterClockwise([pt(u0, -hw), pt(u1, -hw), pt(u1, hw), pt(u0, hw)]);
};

/** The walkable pieces of one layout. `width` is the stair's width (flights are centred on their axis); `nosing` extends the ramp back. */
export function stairPieces(connectionId: string, layout: StairLayout, width: number, nosing: number): WalkStairPiece[] {
  const pieces: WalkStairPiece[] = [];
  const hw = width / 2;
  layout.flights.forEach((f, i) => {
    const k = rampKnots(f);
    if (!k) return;
    const poly = rect(f.start, f.dir, f.perp, -Math.max(0, nosing), k.endU, hw);
    pieces.push({ id: `${connectionId}:f${i}`, poly, box: boxOf(poly), flight: { start: f.start, dir: f.dir, knots: k.knots } });
  });
  layout.landings.forEach((l, i) => {
    if (l.polygon.length < 3) return;
    pieces.push({ id: `${connectionId}:l${i}`, poly: ensureCounterClockwise(l.polygon), box: boxOf(l.polygon), y: l.y });
  });
  layout.winders.forEach((w, i) => {
    if (w.polygon.length < 3) return;
    pieces.push({ id: `${connectionId}:w${i}`, poly: ensureCounterClockwise(w.polygon), box: boxOf(w.polygon), y: w.y });
  });
  return pieces;
}

/** Height of a ramp at distance `u` (clamped to its first and last knot). */
export function rampHeight(knots: readonly (readonly [number, number])[], u: number): number {
  if (u <= knots[0]![0]) return knots[0]![1];
  const last = knots[knots.length - 1]!;
  if (u >= last[0]) return last[1];
  for (let i = 1; i < knots.length; i++) {
    const b = knots[i]!;
    if (u <= b[0]) {
      const a = knots[i - 1]!;
      return a[1] + ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0]);
    }
  }
  return last[1];
}

/** The piece's height at a point (a ramp by its `u`; a flat piece its `y`). */
export function pieceHeightAt(piece: WalkStairPiece, p: Vec2): number {
  if (piece.y !== undefined) return piece.y;
  const f = piece.flight!;
  return rampHeight(f.knots, dot(sub(p, f.start), f.dir));
}

const TOL = 1e-3;

/** The stair's walkable height at a point, or null when the point is on none of its pieces. The highest piece wins an overlap. */
export function stairHeightAt(stair: WalkStair, p: Vec2, yRef: number): number | null {
  if (!inBox(stair.box, p, TOL)) return null;
  let best: number | null = null;
  for (const piece of stair.pieces) {
    if (!inBox(piece.box, p, TOL) || !insideRing(p, piece.poly, TOL)) continue;
    const y = pieceHeightAt(piece, p);
    if (best === null || Math.abs(y - yRef) < Math.abs(best - yRef)) best = y;
  }
  return best;
}

/** Distance from a point to a convex piece (0 inside). */
function pieceDistance(piece: WalkStairPiece, p: Vec2): number {
  if (insideRing(p, piece.poly, TOL)) return 0;
  let best = Infinity;
  for (let i = 0; i < piece.poly.length; i++) {
    const a = piece.poly[i]!;
    const b = piece.poly[(i + 1) % piece.poly.length]!;
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t));
  }
  return best;
}

/**
 * The LOWEST height among the stair pieces within `reach` of a point (inside counts), or null when none is that near. A floor point next to a high
 * piece can still be stepped off to when another piece beside it is low (a spiral's entry lies beside its first wedge and under its last one).
 */
export function stairLowestNear(stair: WalkStair, p: Vec2, reach: number): number | null {
  let best: number | null = null;
  for (const piece of stair.pieces) {
    if (!inBox(piece.box, p, reach) || pieceDistance(piece, p) >= reach) continue;
    const y = pieceHeightAt(piece, p);
    if (best === null || y < best) best = y;
  }
  return best;
}

export type { Box };
