import type { Vec2 } from '@keyif/scene-schema';
import { polygonDistance } from '../../geometry';
import { polygonArea } from '../../polygon';
import { towardsDeg, type Piece } from '../graph/measures';
import { VISUAL_KNOWLEDGE_V1 as K } from './knowledge';

/** A placed piece reduced to what the composition measures read. Built from the existing `buildPieces` result. */
export interface Body {
  readonly id: string;
  readonly slug: string;
  readonly c: Vec2;
  readonly rot: number;
  readonly shape: readonly Vec2[];
  readonly areaM2: number;
  /** Bounding volume (footprint area x height); undefined when the height is not a positive finite number. */
  readonly volumeM3: number | undefined;
  readonly width: number;
  readonly depth: number;
  readonly floor: boolean;
  readonly rug: boolean;
}

const finite = (n: number) => Number.isFinite(n);
export function bodyOf(piece: Piece): Body | undefined {
  if (!piece.shape.length || piece.shape.some((p) => !finite(p[0]) || !finite(p[1])) || !finite(piece.rot)) return undefined;
  const areaM2 = polygonArea(piece.shape);
  if (!(areaM2 > 0)) return undefined;
  const h = piece.dims.height;
  return { id: piece.item.id, slug: piece.slug, c: piece.c, rot: piece.rot, shape: piece.shape, areaM2,
    volumeM3: finite(h) && h > 0 ? areaM2 * h : undefined, width: piece.dims.width, depth: piece.dims.depth, floor: piece.floor, rug: piece.rug };
}
export function bodiesOf(pieces: ReadonlyMap<string, Piece>): Body[] {
  return [...pieces.values()].flatMap((p) => { const b = bodyOf(p); return b ? [b] : []; }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const deg = (rad: number) => (rad * 180) / Math.PI;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 0) lower.pop(); lower.push(p); }
  for (const p of [...pts].reverse()) { while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

// ---- alignment -------------------------------------------------------------------------------------------------------------------

/** Direction of the longest wall as a facing angle (same convention as `PlacedItem.rotationY`). */
export function wallAxisRad(polygon: readonly Vec2[]): number {
  let best = 0, axis = 0;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > best) { best = len; axis = Math.atan2(b[0] - a[0], b[1] - a[1]); }
  });
  return axis;
}
/** Smallest angle (deg, 0..45) between a facing and the nearest of the four room axes. */
export function axisDeviationDeg(rot: number, axisRad: number): number {
  const quarter = Math.PI / 2;
  const m = (((rot - axisRad) % quarter) + quarter) % quarter;
  return round6(deg(Math.min(m, quarter - m)));
}
export interface AlignmentMeasure {
  readonly count: number; readonly alignedIds: readonly string[]; readonly nearMissIds: readonly string[]; readonly deliberateIds: readonly string[];
  readonly maxNearMissDeg: number; readonly sharedLinePairs: number;
}
export function alignmentOf(bodies: readonly Body[], axisRad: number): AlignmentMeasure {
  const own = bodies.filter((b) => b.floor && !b.rug);
  const aligned: string[] = [], near: string[] = [], deliberate: string[] = [];
  let maxNear = 0;
  for (const b of own) {
    const d = axisDeviationDeg(b.rot, axisRad);
    if (d <= K.provisional.alignedEpsDeg.value) aligned.push(b.id);
    else if (d <= K.references.axisSnapDeg.value) { near.push(b.id); maxNear = Math.max(maxNear, d); }
    else deliberate.push(b.id);
  }
  const u: Vec2 = [Math.sin(axisRad), Math.cos(axisRad)], v: Vec2 = [Math.cos(axisRad), -Math.sin(axisRad)];
  const proj = (b: Body, d: Vec2) => b.c[0] * d[0] + b.c[1] * d[1];
  let shared = 0;
  const tol = K.references.sharedLineM.value;
  for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
    if (Math.abs(proj(own[i]!, u) - proj(own[j]!, u)) <= tol || Math.abs(proj(own[i]!, v) - proj(own[j]!, v)) <= tol) shared++;
  }
  return { count: own.length, alignedIds: aligned, nearMissIds: near, deliberateIds: deliberate, maxNearMissDeg: round6(maxNear), sharedLinePairs: shared };
}

// ---- cohesion --------------------------------------------------------------------------------------------------------------------

export interface CohesionMeasure { readonly footprintM2: number; readonly hullM2: number; readonly compactness: number; readonly detachedIds: readonly string[]; readonly maxGapM: number }
export function cohesionOf(anchors: readonly Body[], members: readonly Body[]): CohesionMeasure | undefined {
  const all = [...anchors, ...members.filter((m) => !m.rug)];
  if (all.length < 2 || !anchors.length) return undefined;
  const footprint = all.reduce((s, b) => s + b.areaM2, 0);
  const hull = polygonArea(convexHull(all.flatMap((b) => [...b.shape])));
  let maxGap = 0;
  const detached: string[] = [];
  for (const m of all.filter((b) => !anchors.includes(b))) {
    const gap = Math.min(...anchors.map((a) => polygonDistance(a.shape, m.shape)));
    maxGap = Math.max(maxGap, gap);
    if (gap > K.references.relatedGapM.value) detached.push(m.id);
  }
  return { footprintM2: round6(footprint), hullM2: round6(hull), compactness: hull > 0 ? round6(Math.min(1, footprint / hull)) : 1, detachedIds: detached, maxGapM: round6(maxGap) };
}

// ---- visual weight ---------------------------------------------------------------------------------------------------------------

export interface WeightMeasure {
  readonly footprintM2: number;
  /** Undefined when any piece lacks a height: the volume is then unmeasurable for the group, never partially summed. */
  readonly volumeM3: number | undefined;
  readonly volumeUnknownIds: readonly string[];
  readonly axisOrigin: Vec2;
  readonly lateralOffsetM: number; readonly alongOffsetM: number; readonly lateralExtentM: number;
  /** |lateral offset of the weighted centroid| over the lateral half-extent (0 = on the axis, 1 = at the edge). */
  readonly lateralFraction: number;
  readonly volumeLateralFraction: number | undefined;
}
const faceOf = (rot: number): Vec2 => [Math.sin(rot), Math.cos(rot)];
const sideOf = (rot: number): Vec2 => [Math.cos(rot), -Math.sin(rot)];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
export function weightOf(group: readonly Body[], anchor: Body, focal: Body | undefined): WeightMeasure | undefined {
  const own = group.filter((b) => !b.rug);
  if (own.length < 2) return undefined;
  const origin: Vec2 = focal ? focal.c : anchor.c;
  const side = sideOf(anchor.rot);
  const centroid = (weight: (b: Body) => number): Vec2 => {
    const total = own.reduce((s, b) => s + weight(b), 0);
    return [own.reduce((s, b) => s + weight(b) * b.c[0], 0) / total, own.reduce((s, b) => s + weight(b) * b.c[1], 0) / total];
  };
  const lateral = (p: Vec2) => dot([p[0] - origin[0], p[1] - origin[1]], side);
  const extent = Math.max(1e-9, ...own.flatMap((b) => b.shape.map((p) => Math.abs(lateral(p)))));
  const g = centroid((b) => b.areaM2);
  const unknown = own.filter((b) => b.volumeM3 === undefined).map((b) => b.id);
  const gv = unknown.length === 0 ? centroid((b) => b.volumeM3!) : undefined;
  return {
    footprintM2: round6(own.reduce((s, b) => s + b.areaM2, 0)),
    volumeM3: unknown.length === 0 ? round6(own.reduce((s, b) => s + b.volumeM3!, 0)) : undefined, volumeUnknownIds: unknown, axisOrigin: origin,
    lateralOffsetM: round6(lateral(g)), alongOffsetM: round6(dot([g[0] - origin[0], g[1] - origin[1]], faceOf(anchor.rot))), lateralExtentM: round6(extent),
    lateralFraction: round6(Math.abs(lateral(g)) / extent), volumeLateralFraction: gv ? round6(Math.abs(lateral(gv)) / extent) : undefined,
  };
}

// ---- proportion ------------------------------------------------------------------------------------------------------------------

export interface ProportionRow { readonly id: string; readonly lengthRatio: number; readonly areaRatio: number }
export function proportionOf(anchor: Body, members: readonly Body[]): ProportionRow[] {
  const long = (b: Body) => Math.max(b.width, b.depth);
  return members.filter((_m) => long(anchor) > 0).slice().sort((a, b) => a.id < b.id ? -1 : 1)
    .map((m) => ({ id: m.id, lengthRatio: round6(long(m) / long(anchor)), areaRatio: round6(m.areaM2 / anchor.areaM2) }));
}

// ---- negative space --------------------------------------------------------------------------------------------------------------

export interface NegativeSpaceMeasure { readonly roomM2: number; readonly occupiedM2: number; readonly occupancy: number; readonly quadrantMaxShare: number; readonly quadrantShares: readonly number[] }
export function negativeSpaceOf(bodies: readonly Body[], floor: readonly Vec2[]): NegativeSpaceMeasure | undefined {
  const own = bodies.filter((b) => b.floor && !b.rug);
  const roomM2 = polygonArea(floor);
  if (!own.length || !(roomM2 > 0)) return undefined;
  const xs = floor.map((p) => p[0]), zs = floor.map((p) => p[1]);
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2, mz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const shares = [0, 0, 0, 0];
  for (const b of own) shares[(b.c[0] >= mx ? 1 : 0) + (b.c[1] >= mz ? 2 : 0)]! += b.areaM2;
  const occupied = own.reduce((s, b) => s + b.areaM2, 0);
  const norm = shares.map((s) => round6(s / occupied));
  return { roomM2: round6(roomM2), occupiedM2: round6(occupied), occupancy: round6(occupied / roomM2), quadrantMaxShare: Math.max(...norm), quadrantShares: norm };
}

// ---- focal -----------------------------------------------------------------------------------------------------------------------

export interface FocalMeasure { readonly seatIds: readonly string[]; readonly maxSeatAngleDeg: number; readonly meanSeatAngleDeg: number; readonly seatSpreadDeg: number }
export function focalOf(seats: readonly Piece[], focal: Piece): FocalMeasure | undefined {
  if (!seats.length) return undefined;
  const angles = seats.map((s) => towardsDeg(s, focal.c));
  const bearings = seats.map((s) => deg(Math.atan2(s.c[0] - focal.c[0], s.c[1] - focal.c[1])));
  const ref = bearings[0]!;
  const rel = bearings.map((b) => ((b - ref + 540) % 360) - 180);
  return { seatIds: seats.map((s) => s.item.id), maxSeatAngleDeg: round6(Math.max(...angles)), meanSeatAngleDeg: round6(angles.reduce((s, a) => s + a, 0) / angles.length),
    seatSpreadDeg: round6(Math.max(...rel) - Math.min(...rel)) };
}
/** Smallest bearing separation (deg) between two focals as seen from `from`. */
export function bearingSeparationDeg(from: Vec2, a: Vec2, b: Vec2): number {
  const d = deg(Math.atan2(a[0] - from[0], a[1] - from[1])) - deg(Math.atan2(b[0] - from[0], b[1] - from[1]));
  return round6(Math.abs(((d + 540) % 360) - 180));
}

// ---- balance ---------------------------------------------------------------------------------------------------------------------

export interface MirrorMeasure { readonly pair: readonly [string, string]; readonly positionResidualM: number; readonly sizeResidualRatio: number; readonly facingResidualDeg: number }
export function mirrorOf(anchor: Body, a: Body, b: Body): MirrorMeasure {
  const side = sideOf(anchor.rot), face = faceOf(anchor.rot);
  const rel = (p: Body): [number, number] => [dot([p.c[0] - anchor.c[0], p.c[1] - anchor.c[1]], side), dot([p.c[0] - anchor.c[0], p.c[1] - anchor.c[1]], face)];
  const [la, sa] = rel(a), [lb, sb] = rel(b);
  const wrap = (x: number) => Math.abs(((x + 540) % 360) - 180);
  const ra = deg(a.rot - anchor.rot), rb = deg(b.rot - anchor.rot);
  return { pair: [a.id, b.id], positionResidualM: round6(Math.hypot(la + lb, sa - sb)), sizeResidualRatio: round6(Math.abs(a.areaM2 - b.areaM2) / Math.max(a.areaM2, b.areaM2)),
    facingResidualDeg: round6(wrap(ra + rb)) };
}
/** Lateral side of `p` about the anchor axis: -1, 0 or 1. */
export function sideOfAnchor(anchor: Body, p: Body): -1 | 0 | 1 {
  const l = dot([p.c[0] - anchor.c[0], p.c[1] - anchor.c[1]], sideOf(anchor.rot));
  return l > 1e-6 ? 1 : l < -1e-6 ? -1 : 0;
}

// ---- rhythm ----------------------------------------------------------------------------------------------------------------------

export interface RhythmMeasure { readonly slug: string; readonly itemIds: readonly string[]; readonly gapCv: number; readonly meanSpacingM: number }
export function rhythmOf(bodies: readonly Body[]): RhythmMeasure[] {
  const bySlug = new Map<string, Body[]>();
  for (const b of bodies.filter((x) => x.floor && !x.rug && x.slug)) bySlug.set(b.slug, [...(bySlug.get(b.slug) ?? []), b]);
  const out: RhythmMeasure[] = [];
  for (const [slug, group] of [...bySlug].sort(([a], [b]) => a < b ? -1 : 1)) {
    if (group.length < K.provisional.minRepeat.value) continue;
    let far: [Body, Body] = [group[0]!, group[1]!], best = -1;
    for (const a of group) for (const b of group) { const d = Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]); if (d > best) { best = d; far = [a, b]; } }
    if (best <= 0) continue;
    const dir: Vec2 = [(far[1].c[0] - far[0].c[0]) / best, (far[1].c[1] - far[0].c[1]) / best];
    const perp: Vec2 = [-dir[1], dir[0]];
    const rel = (b: Body): Vec2 => [b.c[0] - far[0].c[0], b.c[1] - far[0].c[1]];
    if (group.some((b) => Math.abs(dot(rel(b), perp)) > K.references.sharedLineM.value)) continue;
    const sorted = [...group].sort((a, b) => dot(rel(a), dir) - dot(rel(b), dir) || (a.id < b.id ? -1 : 1));
    const gaps = sorted.slice(1).map((b, i) => dot(rel(b), dir) - dot(rel(sorted[i]!), dir));
    const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((s, g) => s + (g - mean) ** 2, 0) / gaps.length);
    out.push({ slug, itemIds: sorted.map((b) => b.id), gapCv: mean > 0 ? round6(sd / mean) : 0, meanSpacingM: round6(mean) });
  }
  return out;
}
