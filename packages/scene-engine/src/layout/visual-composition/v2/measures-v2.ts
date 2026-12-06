import type { Vec2 } from '@keyif/scene-schema';
import { polygonArea, pointInPolygon } from '../../../polygon';
import { polygonDistance } from '../../../geometry';
import { towardsDeg, type Piece } from '../../graph/measures';
import type { Body } from '../measures';
import { VISUAL_KNOWLEDGE_V2 as K } from './knowledge-v2';

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const deg = (rad: number) => (rad * 180) / Math.PI;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const faceOf = (rot: number): Vec2 => [Math.sin(rot), Math.cos(rot)];
const sideOf = (rot: number): Vec2 => [Math.cos(rot), -Math.sin(rot)];

/** Group size used to normalise offsets: the largest centre distance, never below the provisional floor. */
export function groupSizeOf(bodies: readonly Body[]): number {
  let m = 0;
  for (const a of bodies) for (const b of bodies) m = Math.max(m, Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]));
  return Math.max(K.provisional.minGroupSizeM.value, m);
}

export interface CentrelineMeasure { readonly nearMissPairs: number; readonly alignedPairs: number; readonly intentionalPairs: number; readonly sumOffsetM: number; readonly value: number; readonly groupSizeM: number }
/**
 * Continuous offsets of group members to the shared centre-lines (the anchor's facing axis and its side axis). A pair whose projection
 * differs by at most the shared-line reference is ON a shared line; a difference above the near-miss band reads as an intentional offset
 * and is never counted; only the band in between (a near miss) contributes its offset.
 */
export function centrelineOf(group: readonly Body[], anchor: Body): CentrelineMeasure | undefined {
  const own = group.filter((b) => b.floor && !b.rug);
  if (own.length < 2) return undefined;
  const dirs: Vec2[] = [faceOf(anchor.rot), sideOf(anchor.rot)];
  const tol = K.references.sharedLineM.value, band = K.provisional.nearMissMaxM.value;
  let near = 0, aligned = 0, intentional = 0, sum = 0;
  for (const d of dirs) for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
    const diff = Math.abs(dot(own[i]!.c, d) - dot(own[j]!.c, d));
    if (diff <= tol) aligned++; else if (diff <= band) { near++; sum += diff; } else intentional++;
  }
  const size = groupSizeOf(own);
  return { nearMissPairs: near, alignedPairs: aligned, intentionalPairs: intentional, sumOffsetM: round6(sum), value: round6(sum / size), groupSizeM: round6(size) };
}

/** Mean near-miss angular deviation over all floor pieces (deliberate angles and exact axes contribute zero). */
export function axisNearMissOf(bodies: readonly Body[], axisRad: number): { value: number; count: number; nearMiss: number; deliberate: number } | undefined {
  const own = bodies.filter((b) => b.floor && !b.rug);
  if (own.length < 2) return undefined;
  const quarter = Math.PI / 2;
  let sum = 0, near = 0, deliberate = 0;
  for (const b of own) {
    const m = (((b.rot - axisRad) % quarter) + quarter) % quarter;
    const dev = deg(Math.min(m, quarter - m));
    if (dev <= K.provisional.alignedEpsDeg.value) continue;
    if (dev <= K.references.axisSnapDeg.value) { sum += dev; near++; } else deliberate++;
  }
  return { value: round6(sum / own.length), count: own.length, nearMiss: near, deliberate };
}

/** Mean excess (0..1, saturating at one reference) of each member's gap to the nearest anchor beyond the related-gap reference, over the reference. */
export function gapExcessOf(anchors: readonly Body[], members: readonly Body[]): { value: number; maxGapM: number; members: number } | undefined {
  const own = members.filter((m) => !m.rug && !anchors.includes(m));
  if (!anchors.length || !own.length) return undefined;
  const ref = K.references.relatedGapM.value;
  let sum = 0, max = 0;
  for (const m of own) {
    const gap = Math.min(...anchors.map((a) => polygonDistance(a.shape, m.shape)));
    max = Math.max(max, gap);
    sum += Math.min(1, Math.max(0, gap - ref) / ref); // saturates at one reference beyond: a detached member is detached, not 'more detached'
  }
  return { value: round6(sum / own.length), maxGapM: round6(max), members: own.length };
}

export type FocalKind = 'fireplace' | 'window' | 'art' | 'view' | 'tv';
/**
 * A focal declared by the caller (or taken from the scene registry). Exactly one of `itemId` (its pose moves with the candidate) or
 * `point` (fixed room coordinates [x, z], metres) locates it. `source` says who declared it. No focal is ever required.
 */
export interface FocalDeclaration { readonly id: string; readonly itemId?: string; readonly point?: readonly [number, number]; readonly kind: FocalKind; readonly source: 'user' | 'scene' }
/** A symmetry pair the caller declares. `aboutItemId` is the anchor to mirror about; absent = the group that contains both. */
export interface SymmetryDeclaration { readonly pair: readonly [string, string]; readonly aboutItemId?: string; readonly source: 'user' | 'scene' }
export interface ResolvedFocal { readonly id: string; readonly kind: FocalKind; readonly source: 'user' | 'scene'; readonly point: Vec2; readonly pieceId?: string }

export function resolveFocal(f: FocalDeclaration, pieces: ReadonlyMap<string, Piece>): ResolvedFocal | undefined {
  if (f.itemId !== undefined) {
    const p = pieces.get(f.itemId);
    if (!p) return undefined;
    const point: Vec2 = f.kind === 'tv' ? [p.c[0] + (p.face[0] * p.dims.depth) / 2, p.c[1] + (p.face[1] * p.dims.depth) / 2] : p.c;
    return { id: f.id, kind: f.kind, source: f.source, point, pieceId: p.item.id };
  }
  if (f.point && f.point.length === 2 && f.point.every(Number.isFinite)) return { id: f.id, kind: f.kind, source: f.source, point: [f.point[0], f.point[1]] };
  return undefined;
}

export interface SeatFocalMeasure { readonly seatIds: readonly string[]; readonly meanAngleDeg: number; readonly maxAngleDeg: number; readonly breachShare: number; readonly focalCount: number; readonly minSeparationDeg: number | undefined }
/** Seats against ALL focals of the room: a seat is fine when it faces at least one focal within the cone; several focals are never an error. */
export function seatFocalOf(seats: readonly Piece[], focals: readonly ResolvedFocal[]): SeatFocalMeasure | undefined {
  if (!seats.length || !focals.length) return undefined;
  const cone = K.references.focalConeDeg.value;
  const nearest = seats.map((s) => Math.min(...focals.map((f) => towardsDeg(s, f.point))));
  let minSep: number | undefined;
  for (let i = 0; i < focals.length; i++) for (let j = i + 1; j < focals.length; j++) {
    const c = seats[0]!.c;
    const d = Math.abs(((deg(Math.atan2(focals[i]!.point[0] - c[0], focals[i]!.point[1] - c[1])) - deg(Math.atan2(focals[j]!.point[0] - c[0], focals[j]!.point[1] - c[1])) + 540) % 360) - 180);
    minSep = minSep === undefined ? d : Math.min(minSep, d);
  }
  return { seatIds: seats.map((s) => s.item.id), meanAngleDeg: round6(nearest.reduce((s, a) => s + a, 0) / nearest.length), maxAngleDeg: round6(Math.max(...nearest)),
    breachShare: round6(nearest.filter((a) => a > cone).length / nearest.length), focalCount: focals.length, minSeparationDeg: minSep === undefined ? undefined : round6(minSep) };
}
/** Mean angle between each seat's facing and the direction to the centre of the other seats (0 = seats face each other). */
export function conversationOf(seats: readonly Piece[]): number | undefined {
  if (seats.length < 2) return undefined;
  const angles = seats.map((s) => {
    const others = seats.filter((o) => o !== s);
    const c: Vec2 = [others.reduce((t, o) => t + o.c[0], 0) / others.length, others.reduce((t, o) => t + o.c[1], 0) / others.length];
    return towardsDeg(s, c);
  });
  return round6(angles.reduce((s, a) => s + a, 0) / angles.length);
}

export interface PairMeasure { readonly pair: readonly [string, string]; readonly positionResidualM: number; readonly spanM: number; readonly value: number; readonly sizeResidualRatio: number; readonly facingResidualDeg: number }
export function pairResidualOf(anchor: Body, a: Body, b: Body): PairMeasure {
  const side = sideOf(anchor.rot), face = faceOf(anchor.rot);
  const rel = (p: Body): [number, number] => [dot([p.c[0] - anchor.c[0], p.c[1] - anchor.c[1]], side), dot([p.c[0] - anchor.c[0], p.c[1] - anchor.c[1]], face)];
  const [la, sa] = rel(a), [lb, sb] = rel(b);
  const residual = Math.hypot(la + lb, sa - sb);
  const span = Math.max(0.3, Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]));
  const wrap = (x: number) => Math.abs(((x + 540) % 360) - 180);
  return { pair: [a.id, b.id], positionResidualM: round6(residual), spanM: round6(span), value: round6(residual / span), sizeResidualRatio: round6(Math.abs(a.areaM2 - b.areaM2) / Math.max(a.areaM2, b.areaM2)),
    facingResidualDeg: round6(wrap(deg(a.rot - anchor.rot) + deg(b.rot - anchor.rot))) };
}

export interface WeightLateral { readonly value: number; readonly basis: 'volume' | 'footprint' }
export function lateralWeightOf(w: { lateralFraction: number; volumeLateralFraction: number | undefined }): WeightLateral {
  return w.volumeLateralFraction !== undefined ? { value: w.volumeLateralFraction, basis: 'volume' } : { value: w.lateralFraction, basis: 'footprint' };
}

export interface ProportionContext { readonly groupAreaOverRoom: number; readonly anchorLengthM: number; readonly memberLengthRatios: readonly (readonly [string, number])[] }
export function proportionContextOf(anchor: Body, members: readonly Body[], roomM2: number): ProportionContext | undefined {
  const own = [anchor, ...members.filter((m) => !m.rug && m !== anchor)];
  if (!(roomM2 > 0) || own.length < 2) return undefined;
  const long = (b: Body) => Math.max(b.width, b.depth);
  return { groupAreaOverRoom: round6(own.reduce((s, b) => s + b.areaM2, 0) / roomM2), anchorLengthM: round6(long(anchor)),
    memberLengthRatios: own.slice(1).sort((a, b) => a.id < b.id ? -1 : 1).map((m) => [m.id, round6(long(m) / Math.max(1e-9, long(anchor)))] as const) };
}

// ---- stage 2: free-space raster (bounded) ---------------------------------------------------------------------------------------------

export interface FreeSpace { readonly roomM2: number; readonly freeM2: number; readonly largestFreeM2: number; readonly largestFreeShare: number; readonly fragmentation: number;
  readonly doorOpenness: number | undefined; readonly cellM: number; readonly cells: number; readonly components: number }
/**
 * Largest connected free region, fragmentation and door-adjacent openness on a bounded raster (the cell grows until the cell budget
 * holds). Solid floor pieces (rugs excluded) block; this reuses the footprint shapes of the existing piece builder, not new geometry.
 */
export function freeSpaceOf(floor: readonly Vec2[], blockers: readonly (readonly Vec2[])[], doorProbes: readonly Vec2[]): FreeSpace | undefined {
  const roomM2 = polygonArea(floor);
  if (!(roomM2 > 0)) return undefined;
  const xs = floor.map((p) => p[0]), zs = floor.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  let cell: number = K.provisional.gridCellM.value;
  while (((x1 - x0) / cell) * ((z1 - z0) / cell) > K.provisional.maxCells.value) cell *= 1.5;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cell)), nz = Math.max(1, Math.ceil((z1 - z0) / cell));
  const boxes = blockers.map((s) => ({ s, x0: Math.min(...s.map((p) => p[0])), x1: Math.max(...s.map((p) => p[0])), z0: Math.min(...s.map((p) => p[1])), z1: Math.max(...s.map((p) => p[1])) }));
  const state = new Int8Array(nx * nz); // -1 outside, 0 free, 1 blocked
  let free = 0;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const p: Vec2 = [x0 + (i + 0.5) * cell, z0 + (j + 0.5) * cell];
    if (!pointInPolygon(p, floor)) { state[i * nz + j] = -1; continue; }
    const blocked = boxes.some((b) => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.z0 && p[1] <= b.z1 && pointInPolygon(p, b.s as Vec2[]));
    state[i * nz + j] = blocked ? 1 : 0;
    if (!blocked) free++;
  }
  const label = new Int32Array(nx * nz).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < nx * nz; s++) {
    if (state[s] !== 0 || label[s] !== -1) continue;
    const id = sizes.length;
    let count = 0;
    const stack = [s];
    label[s] = id;
    while (stack.length) {
      const c = stack.pop()!;
      count++;
      const i = Math.floor(c / nz), j = c % nz;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        const n = ni * nz + nj;
        if (state[n] === 0 && label[n] === -1) { label[n] = id; stack.push(n); }
      }
    }
    sizes.push(count);
  }
  const cellM2 = cell * cell, largest = sizes.length ? Math.max(...sizes) : 0;
  let door: number | undefined;
  if (doorProbes.length) {
    const r = K.provisional.doorProbeM.value;
    const shares = doorProbes.map((p) => {
      let inside = 0, open = 0;
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const st = state[i * nz + j]!;
        if (st < 0) continue;
        if (Math.hypot(x0 + (i + 0.5) * cell - p[0], z0 + (j + 0.5) * cell - p[1]) > r) continue;
        inside++;
        if (st === 0) open++;
      }
      return inside > 0 ? open / inside : 1;
    });
    door = round6(shares.reduce((s, v) => s + v, 0) / shares.length);
  }
  return { roomM2: round6(roomM2), freeM2: round6(free * cellM2), largestFreeM2: round6(largest * cellM2), largestFreeShare: round6((largest * cellM2) / roomM2),
    fragmentation: free > 0 ? round6(1 - largest / free) : 0, doorOpenness: door, cellM: round6(cell), cells: nx * nz, components: sizes.length };
}
