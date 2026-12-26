import type { Vec2 } from '@keyif/scene-schema';
import { pointInPolygon, type WallSegment } from './polygon';

/**
 * PRO-V2-13 §4: the frame of a wall in metres, `u` along it from the viewer's left and `d` from it into the room, and its lower and upper line
 * as edges. Shared by the drawings that look at a wall straight on. Pure.
 */

export type Span = [from: number, to: number];
export type Local = [u: number, d: number];
/** A piece of the lower or upper line of the wall. */
export interface UnfoldingEdge { u: Span; y: Span }

/** Lengths in tenths of a millimetre, whole numbers: two parts that touch have the same number. */
export const TENTHS = 10_000;
export const tenths = ([a, b]: Span): Span => [Math.round(a * TENTHS) + 0, Math.round(b * TENTHS) + 0];
export const metres = ([a, b]: Span): Span => [a / TENTHS, b / TENTHS];

export const hull = (values: readonly number[]): Span => [Math.min(...values), Math.max(...values)];
export const frameOf = (wall: WallSegment) => ([x, z]: Vec2): Local => {
  const dx = x - wall.start[0], dz = z - wall.start[1];
  return [dx * wall.dir[0] + dz * wall.dir[1], dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1]];
};
/** The part of a convex ring where axis `i` is at least (`side` 1) or at most (−1) `limit`. */
export function clipRing(ring: readonly Local[], i: 0 | 1, limit: number, side: 1 | -1): Local[] {
  const inside = (p: Local) => (p[i] - limit) * side >= 0;
  return ring.flatMap((p, k) => {
    const q = ring[(k + 1) % ring.length]!, out: Local[] = inside(p) ? [p] : [];
    if (inside(p) !== inside(q)) { const t = (limit - p[i]) / (q[i] - p[i]); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    return out;
  });
}

/** The parts of the wall's line, 2 mm inside the room, that lie in the region (an outline and its holes). */
export function lineIn(region: readonly (readonly Local[])[], length: number): Span[] {
  const D = 0.002, cuts = [0, length];
  for (const ring of region) ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    if ((p[1] > D) !== (q[1] > D)) cuts.push(p[0] + ((q[0] - p[0]) * (D - p[1])) / (q[1] - p[1]));
  });
  const at = cuts.filter((c) => c >= 0 && c <= length).sort((a, b) => a - b);
  return at.slice(1).flatMap((to, i): Span[] => {
    const from = at[i]!, middle: Vec2 = [(from + to) / 2, D];
    return to - from > 1e-6 && region.every((ring, k) => pointInPolygon(middle, ring as Vec2[]) === (k === 0)) ? [[from, to]] : [];
  });
}
/** One row of edges from 0 to the length without holes: narrow ones are closed, wide ones filled at `y`; equal neighbours are joined. */
export function closeEdges(edges: readonly UnfoldingEdge[], length: number, y: number): UnfoldingEdge[] {
  const out: UnfoldingEdge[] = [];
  const push = (e: UnfoldingEdge) => {
    const last = out[out.length - 1];
    const flat = Math.abs(e.y[0] - e.y[1]) < 1e-6;
    if (last && flat && Math.abs(last.y[0] - last.y[1]) < 1e-6 && Math.abs(last.y[1] - e.y[0]) < 1e-6) last.u[1] = e.u[1];
    else out.push({ u: [...e.u], y: [...e.y] });
  };
  let at = 0;
  for (const e of [...edges].sort((a, b) => a.u[0] - b.u[0])) {
    if (e.u[0] - at > 0.005) { push({ u: [at, e.u[0]], y: [y, y] }); push(e); } else push({ u: [at, e.u[1]], y: e.y });
    at = e.u[1];
  }
  if (length - at > 0.005 || out.length === 0) push({ u: [at, length], y: [y, y] });
  else out[out.length - 1]!.u[1] = length;
  return out;
}
export const heightAt = (edges: readonly UnfoldingEdge[], u: number): number => {
  const e = edges.find((x) => u <= x.u[1]) ?? edges[edges.length - 1]!;
  return e.y[0] + ((e.y[1] - e.y[0]) * (u - e.u[0])) / (e.u[1] - e.u[0] || 1);
};
