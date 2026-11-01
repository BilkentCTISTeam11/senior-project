import {
  distancePointToSegment,
  ensureCounterClockwise,
  footprintInsidePolygon,
  interiorWallJunctions,
  MAX_STRUCTURES,
  pointInPolygon,
  structureCorners,
  validateStructureOpenings,
  validateStructures,
  wallsOf,
  type StructureIssue,
  type StructureOpeningIssue,
  type WallSegment,
} from '@keyif/scene-engine';
import { OpeningCaptureConfidenceSchema, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { isHarmlessCover, resolveOpeningOverlaps } from './openingOverlaps';
import type { CaptureRoomInput, Confidence, DroppedOpening, HostIssue } from './types';

/**
 * P3-2g §4: openings on interior (non-outline) RoomPlan walls. A RoomPlan door, window or passage whose parent wall is
 * not an edge of the floor polygon would drop as `NO_WALL`; here its parent wall becomes an interior-wall `structure`
 * (a "host") and the opening a `structureOpening` on it. Pure; `normalizeCapture` calls it after the outer openings are
 * resolved and cut (§4.0), and `buildCapturePayload` re-checks the result against the current outer openings (§6.1).
 *
 * Reanchoring (P3-2g §4.3, `reanchorStructures`): a host whose attached end was snapped exactly square to the outline
 * is read as attached by `wallAttachmentOf` and follows that wall when the room is resized. A host that was not
 * snapped (more than 3° off square, a fit failure, or no end on the outline) is free-standing for reanchoring and keeps
 * its place relative to the room's min corner.
 */

export type StructureOpeningInput = NonNullable<CaptureRoomInput['structureOpenings']>[number];
export type StructureInput = NonNullable<CaptureRoomInput['structures']>[number];
type OpeningType = DroppedOpening['type'];

/** An opening `normalizeCapture` could not put on an outer wall (it would drop as `NO_WALL`). */
export interface InteriorCandidate {
  /** Where its drop item goes in the `OPENINGS_DROPPED` list (keeps the scan order). */
  slot: number;
  type: OpeningType;
  width: number;
  height: number;
  /** Opening centre in the room frame (`project`). */
  centre: Vec2;
  /** Opening centre above the floor (world y − floorY). */
  centreY: number;
  confidence?: Confidence;
  /** Today's `NO_WALL` drop with its P3-2f7d diagnostics; also the base of an `OFF_WALL` drop. */
  noWall: DroppedOpening;
  /** The RoomPlan parent wall; absent when there is none, or it is on another story (§4.1). */
  parent?: InteriorParent;
}
export interface InteriorParent {
  /** RoomPlan identifier: openings of one parent share a host. */
  key: string;
  /** Index in the raw walls (deterministic ordering). */
  order: number;
  /** The wall's centre and unit direction in the room frame, and its length. */
  centre: Vec2;
  dir: Vec2;
  length: number;
  /** §4.1: the parent's height above the floor (the lowest top for stepped `polygonCorners`). */
  top: number;
  curved: boolean;
}
export interface InteriorWallsInput {
  floorPolygon: Vec2[];
  ceilingHeight: number;
  /** The kept outer openings (they decide `STRUCTURE_BLOCKS_OPENING`). */
  openings: CaptureRoomInput['openings'];
  candidates: InteriorCandidate[];
}
export interface InteriorWallsResult {
  structures: StructureInput[];
  structureOpenings: StructureOpeningInput[];
  /** One drop per candidate that was not kept, by its `slot`. */
  drops: Map<number, DroppedOpening>;
  /** Openings merged or shortened by the per-host sweep (`OPENINGS_MERGED`). */
  merged: number;
  sillsClamped: number;
}

const BAND = 0.15;
const NEAR_MISS = 0.15;
const EDGE_CLEARANCE = 0.05;
/** §4.3: an end attached to the outline is pulled 2 mm into the room (the API shrinks the footprint by 1 mm). */
export const END_INSET = 0.002;
const SNAP_COS = Math.cos((3 * Math.PI) / 180);
const PARALLEL_COS = Math.cos(Math.PI / 18);
const PAIR_COS = Math.cos((5 * Math.PI) / 180);
const PAIR_GAP = 0.3;
const MAX_TRIM = 0.1;
const SHORT_WALL = 0.1;
const MIN_SIZE = 0.3;
const MAX_SHIFT = 0.1;
export const MAX_STRUCTURE_OPENINGS = 20;
const DEFAULT_DEPTH = 0.1;
const MIN_DEPTH = 0.08;
const MIN_WALL = 0.2;
const EPS = 1e-9;

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const along = (origin: Vec2, dir: Vec2, t: number): Vec2 => [origin[0] + dir[0] * t, origin[1] + dir[1] * t];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const unit = (v: Vec2): Vec2 | null => {
  const length = Math.hypot(v[0], v[1]);
  return length > EPS ? [v[0] / length, v[1] / length] : null;
};

/** How a span end was found (§4.2–4.3). `edge`: on the outline (clipped or extended); `host`: on another host's face. */
export type EndKind = 'raw' | 'band' | 'edge' | 'host';
interface SpanEnd { kind: EndKind; wall?: WallSegment }
interface Member { candidate: InteriorCandidate; point: Vec2 }
interface Span {
  key: string;
  order: number;
  origin: Vec2;
  dir: Vec2;
  lo: number;
  hi: number;
  loEnd: SpanEnd;
  hiEnd: SpanEnd;
  depth: number;
  members: Member[];
}

function crossings(walls: readonly WallSegment[], origin: Vec2, dir: Vec2) {
  return walls.flatMap((wall) => {
    const edge = sub(wall.end, wall.start);
    const denom = cross(dir, edge);
    if (Math.abs(denom) < 1e-12) return [];
    const w = sub(wall.start, origin);
    const s = cross(w, dir) / denom;
    return s >= -EPS && s <= 1 + EPS ? [{ t: cross(w, edge) / denom, wall, sin: Math.abs(cross(dir, wall.dir)) }] : [];
  });
}

/** The parts of the axis within 0.15 m of an outline edge parallel within 10° (M8-10 note 8). */
function bands(walls: readonly WallSegment[], origin: Vec2, dir: Vec2) {
  return walls.flatMap((wall) => {
    const cos = dot(dir, wall.dir);
    if (!wall.length || Math.abs(cos) < PARALLEL_COS) return [];
    const d0 = dot(sub(origin, wall.start), wall.inwardNormal);
    const dn = dot(dir, wall.inwardNormal);
    let lo = -Infinity, hi = Infinity;
    if (Math.abs(dn) < 1e-12) {
      if (Math.abs(d0) > BAND) return [];
    } else {
      const a = (-BAND - d0) / dn, b = (BAND - d0) / dn;
      lo = Math.min(a, b);
      hi = Math.max(a, b);
    }
    const a0 = dot(sub(origin, wall.start), wall.dir);
    const a = -a0 / cos, b = (wall.length - a0) / cos;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    return lo <= hi ? [{ lo, hi }] : [];
  });
}

/**
 * §4.2 analytic span of the axis `origin + t·dir`, `t ∈ [rawLo, rawHi]`, around `t0` (inside the polygon): clipped at
 * the first boundary crossing on each side (any overshoot) and at the parallel-band entries; an end short of a crossing
 * by ≤ 0.15 m is extended to it (§4.3). `'band'` when `t0` itself lies in a band (the opening keeps `NO_WALL`).
 */
function clipSpan(walls: readonly WallSegment[], origin: Vec2, dir: Vec2, rawLo: number, rawHi: number, t0: number):
  Pick<Span, 'lo' | 'hi' | 'loEnd' | 'hiEnd'> | 'band' | null {
  const hits = crossings(walls, origin, dir);
  const below = hits.filter((hit) => hit.t < t0 - EPS).sort((a, b) => b.t - a.t || b.sin - a.sin || a.wall.index - b.wall.index)[0];
  const above = hits.filter((hit) => hit.t > t0 + EPS).sort((a, b) => a.t - b.t || b.sin - a.sin || a.wall.index - b.wall.index)[0];
  if (!below || !above) return null;
  const parallel = bands(walls, origin, dir);
  if (parallel.some((band) => band.lo <= t0 && t0 <= band.hi)) return 'band';
  const end = (sign: -1 | 1): [number, SpanEnd] => {
    const raw = sign < 0 ? rawLo : rawHi;
    const hit = sign < 0 ? below : above;
    const bandAt = sign < 0
      ? Math.max(-Infinity, ...parallel.filter((band) => band.hi < t0).map((band) => band.hi))
      : Math.min(Infinity, ...parallel.filter((band) => band.lo > t0).map((band) => band.lo));
    const dRaw = sign * (raw - t0), dHit = sign * (hit.t - t0), dBand = sign * (bandAt - t0);
    if (dBand < dHit && dBand <= dRaw) return [bandAt, { kind: 'band' }];
    if (dHit <= dRaw) return [hit.t, { kind: 'edge', wall: hit.wall }];
    if (dHit - dRaw <= NEAR_MISS + EPS && dHit <= dBand) return [hit.t, { kind: 'edge', wall: hit.wall }];
    return [raw, { kind: 'raw' }];
  };
  const [lo, loEnd] = end(-1);
  const [hi, hiEnd] = end(1);
  return { lo, hi, loEnd, hiEnd };
}

const issueOf = (code: StructureIssue['code'] | StructureOpeningIssue['code']): HostIssue => ({
  STRUCTURE_OUTSIDE: 'OUTSIDE', STRUCTURE_BLOCKS_OPENING: 'BLOCKS_OPENING', STRUCTURE_DOOR_SWING: 'DOOR_SWING',
  STRUCTURE_SIZE_RANGE: 'SIZE', STRUCTURE_SHAPE: 'SIZE', TOO_MANY_STRUCTURES: 'SIZE',
  STRUCTURE_OPENING_JUNCTION: 'JUNCTION', STRUCTURE_OPENING_FIT: 'FIT', STRUCTURE_OPENING_OVERLAP: 'OVERLAP', STRUCTURE_OPENING_HOST: 'FIT',
} as const)[code];

const outerWithIds = (openings: CaptureRoomInput['openings']) => openings.map((opening, i) => ({
  ...opening, id: `o-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
}));
const withDefaults = (opening: StructureOpeningInput, id: string): StructureOpening => ({
  ...opening, id, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
});
const insideRoom = (structure: RoomStructure, polygon: Vec2[]) => footprintInsidePolygon(structureCorners(structure, 0.001), polygon);

/**
 * An interior wall from its local −X end `start`, running along unit `dir` for `length`: `rotationY = atan2(−dz, dx)`,
 * the convention `footprintCorners` / `interiorWallAxis` read back (P3-2g-f f3 reuses it).
 */
export function structureOf(start: Vec2, dir: Vec2, length: number, depth: number, id: string): RoomStructure {
  const centre = along(start, dir, length / 2);
  return { id, kind: 'WALL', shape: 'RECT', x: centre[0], z: centre[1], width: length, depth, rotationY: Math.atan2(-dir[1], dir[0]) };
}

/** How an end of an interior wall meets the outline, for `trimOf`: only an `edge` end (on a room wall) is trimmed. */
export interface TrimEnd { kind: EndKind; wall?: WallSegment }
/**
 * §4.3 corner trim: an end on room wall `end.wall`, met at an angle, is pulled back by `extra` so the wall's corner
 * does not poke through it, plus the 2 mm inset (`total`). Other ends are not trimmed.
 */
export function trimOf(dir: Vec2, end: TrimEnd, depth: number): { extra: number; total: number } {
  if (end.kind !== 'edge' || !end.wall) return { extra: 0, total: 0 };
  const sin = Math.max(Math.abs(cross(dir, end.wall.dir)), 1e-6);
  const extra = (depth / 2) * Math.abs(dot(dir, end.wall.dir)) / sin;
  return { extra, total: extra + END_INSET / sin };
}

interface PlacedOpening {
  candidate: InteriorCandidate;
  opening: StructureOpeningInput;
}
interface Host {
  key: string;
  order: number;
  start: Vec2;
  dir: Vec2;
  length: number;
  depth: number;
  startKind: EndKind;
  endKind: EndKind;
  members: { candidate: InteriorCandidate; along: number }[];
  placed: PlacedOpening[];
}

/** §4 pipeline: candidates → span → merge → ends and square snap → short wall → sweep and size floor → validation. */
export function placeInteriorOpenings({ floorPolygon, ceilingHeight, openings, candidates }: InteriorWallsInput): InteriorWallsResult {
  const polygon = ensureCounterClockwise(floorPolygon);
  const walls = wallsOf(polygon).filter((wall) => wall.length > 0);
  const drops = new Map<number, DroppedOpening>();
  const drop = (candidate: InteriorCandidate, reason: 'NO_WALL' | 'OFF_WALL' | 'COVERED' | 'LIMIT' | HostIssue) => {
    if (reason === 'NO_WALL') drops.set(candidate.slot, candidate.noWall);
    else if (reason === 'OFF_WALL') drops.set(candidate.slot, { ...candidate.noWall, reason: 'OFF_WALL' });
    else if (reason === 'COVERED' || reason === 'LIMIT') drops.set(candidate.slot, { type: candidate.type, width: candidate.width, reason });
    else drops.set(candidate.slot, { type: candidate.type, width: candidate.width, reason: 'INTERIOR_WALL', hostIssue: reason });
  };
  let merged = 0;
  const sillClamped = new Set<InteriorCandidate>();

  // §4.1 candidates and §4.2 spans, one per parent wall and span.
  const spans: Span[] = [];
  for (const candidate of candidates) {
    const parent = candidate.parent;
    if (!parent || !(parent.length > 0) || !pointInPolygon(candidate.centre, polygon)
      || walls.some((wall) => distancePointToSegment(candidate.centre, wall.start, wall.end) < EDGE_CLEARANCE - EPS)) {
      drop(candidate, 'NO_WALL');
      continue;
    }
    if (parent.curved) { drop(candidate, 'CURVED'); continue; }
    const top = Math.max(candidate.height, candidate.centreY + candidate.height / 2);
    if (parent.top < Math.max(top + 0.05, 0.8 * ceilingHeight) - EPS) { drop(candidate, 'HEIGHT'); continue; }
    const t0 = dot(sub(candidate.centre, parent.centre), parent.dir);
    const span = clipSpan(walls, parent.centre, parent.dir, -parent.length / 2, parent.length / 2, t0);
    if (!span || span === 'band') { drop(candidate, 'NO_WALL'); continue; }
    const same = spans.find((other) => other.key === parent.key && Math.abs(other.lo - span.lo) < 1e-6 && Math.abs(other.hi - span.hi) < 1e-6);
    const member = { candidate, point: candidate.centre };
    if (same) same.members.push(member);
    else spans.push({ key: parent.key, order: parent.order, origin: parent.centre, dir: parent.dir, ...span, depth: DEFAULT_DEPTH, members: [member] });
  }

  // §4.4 face pairs: two hosts parallel within 5°, ≤ 0.30 m apart and overlapping by ≥ 50 % of the shorter.
  const midpoint = (span: Span) => along(span.origin, span.dir, (span.lo + span.hi) / 2);
  const mergePair = (a: Span, b: Span): Span | null => {
    const cos = dot(a.dir, b.dir);
    if (Math.abs(cos) < PAIR_COS) return null;
    const bDir: Vec2 = cos < 0 ? [-b.dir[0], -b.dir[1]] : b.dir;
    const normal: Vec2 = [-a.dir[1], a.dir[0]];
    const gap = Math.abs(dot(sub(midpoint(b), a.origin), normal));
    if (gap > PAIR_GAP + EPS) return null;
    const ends = (span: Span, axisOrigin: Vec2, axisDir: Vec2) => [span.lo, span.hi]
      .map((t) => dot(sub(along(span.origin, span.dir, t), axisOrigin), axisDir)).sort((x, y) => x - y) as [number, number];
    const [bLo, bHi] = ends(b, a.origin, a.dir);
    const overlap = Math.min(a.hi, bHi) - Math.max(a.lo, bLo);
    if (overlap < 0.5 * Math.min(a.hi - a.lo, b.hi - b.lo) - EPS) return null;
    const dir = unit([a.dir[0] + bDir[0], a.dir[1] + bDir[1]]);
    if (!dir) return null;
    const ma = midpoint(a), mb = midpoint(b);
    const origin: Vec2 = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2];
    const all = [...ends(a, origin, dir), ...ends(b, origin, dir)];
    const members = [...a.members, ...b.members];
    const t0 = dot(sub(members[0]!.point, origin), dir);
    const span = clipSpan(walls, origin, dir, Math.min(...all), Math.max(...all), t0);
    if (!span || span === 'band') return null;
    return { key: a.key, order: Math.min(a.order, b.order), origin, dir, ...span, depth: gap < MIN_DEPTH ? DEFAULT_DEPTH : Math.min(gap, 0.5), members };
  };
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < spans.length && !changed; i++)
      for (let j = i + 1; j < spans.length && !changed; j++) {
        const result = mergePair(spans[i]!, spans[j]!);
        if (result) { spans.splice(j, 1); spans[i] = result; changed = true; }
      }
  }

  // §4.3 near-miss extension to another host's face (a T): a free end ≤ 0.15 m short of it.
  for (const span of spans) {
    for (const sign of [-1, 1] as const) {
      const end = sign < 0 ? span.loEnd : span.hiEnd;
      if (end.kind !== 'raw') continue;
      const at = sign < 0 ? span.lo : span.hi;
      let best: number | null = null;
      for (const other of spans) {
        if (other === span || Math.abs(dot(span.dir, other.dir)) >= PARALLEL_COS) continue;
        const normal: Vec2 = [-other.dir[1], other.dir[0]];
        const dn = dot(span.dir, normal);
        for (const side of [-1, 1]) {
          const face = along(other.origin, normal, (side * other.depth) / 2);
          const t = dot(sub(face, span.origin), normal) / dn;
          const gap = sign * (t - at);
          const u = dot(sub(along(span.origin, span.dir, t), other.origin), other.dir);
          if (gap > EPS && gap <= NEAR_MISS + EPS && u >= other.lo - EPS && u <= other.hi + EPS && (best === null || gap < sign * (best - at))) best = t;
        }
      }
      if (best !== null) {
        if (sign < 0) { span.lo = best; span.loEnd = { kind: 'host' }; } else { span.hi = best; span.hiEnd = { kind: 'host' }; }
      }
    }
  }

  // §4.3 ends: orientation from the attached end, the square snap, the corner trim and the 2 mm pull-in.
  const hosts: Host[] = [];
  for (const span of spans) {
    const loEdge = span.loEnd.kind === 'edge' ? span.loEnd.wall! : undefined;
    const hiEdge = span.hiEnd.kind === 'edge' ? span.hiEnd.wall! : undefined;
    // `dir` points away from the attached end; both attached: away from the lower polygon wall index (§4.3, §5.0).
    const fromHi = !!hiEdge && (!loEdge || hiEdge.index < loEdge.index);
    let geo = {
      start: along(span.origin, span.dir, fromHi ? span.hi : span.lo),
      dir: (fromHi ? [-span.dir[0], -span.dir[1]] : span.dir) as Vec2,
      length: span.hi - span.lo,
      startEnd: fromHi ? span.hiEnd : span.loEnd,
      endEnd: fromHi ? span.loEnd : span.hiEnd,
    };
    const fail = (issue: HostIssue) => span.members.forEach(({ candidate }) => drop(candidate, issue));
    const build = (g: typeof geo) => {
      const first = trimOf(g.dir, g.startEnd, span.depth), last = trimOf(g.dir, g.endEnd, span.depth);
      return { first, last, start: along(g.start, g.dir, first.total), length: g.length - first.total - last.total };
    };
    /**
     * Square snap about one attached end: within 3° of square, the host turns about that end to exactly square; an
     * attached far end is re-clipped along the new axis. The orientation (from the start end) is kept.
     */
    const snapAt = (which: 'start' | 'end'): typeof geo | null => {
      const end = which === 'start' ? geo.startEnd : geo.endEnd;
      if (end.kind !== 'edge' || !end.wall) return null;
      const normal = end.wall.inwardNormal;
      const pivot = which === 'start' ? geo.start : along(geo.start, geo.dir, geo.length);
      const into: Vec2 = which === 'start' ? geo.dir : [-geo.dir[0], -geo.dir[1]];
      const cos = dot(into, normal);
      if (cos < SNAP_COS || cos >= 1 - 1e-12) return null;
      let length = geo.length;
      let other = which === 'start' ? geo.endEnd : geo.startEnd;
      if (other.kind === 'edge') {
        const next = crossings(walls, pivot, normal).filter((hit) => hit.t > 1e-6 && hit.wall.index !== end.wall!.index)
          .sort((a, b) => a.t - b.t || b.sin - a.sin)[0];
        if (next) { length = next.t; other = { kind: 'edge', wall: next.wall }; }
      }
      return which === 'start'
        ? { start: pivot, dir: normal, length, startEnd: end, endEnd: other }
        : { start: along(pivot, normal, length), dir: [-normal[0], -normal[1]], length, startEnd: other, endEnd: end };
    };
    // The start end first; with both ends attached, the far end when the start end is out of tolerance or does not fit
    // (a host snapped at its far end is read by `wallAttachmentOf` as attached there, `flipped`).
    for (const which of ['start', 'end'] as const) {
      if (which === 'end' && !(geo.startEnd.kind === 'edge' && geo.endEnd.kind === 'edge')) break;
      const trial = snapAt(which);
      if (!trial) continue;
      const fitted = build(trial);
      if (fitted.length >= MIN_WALL && fitted.first.extra <= MAX_TRIM && fitted.last.extra <= MAX_TRIM
        && insideRoom(structureOf(fitted.start, trial.dir, fitted.length, span.depth, 'trial'), polygon)) {
        geo = trial;
        break;
      }
    }
    const built = build(geo);
    if (built.first.extra > MAX_TRIM + EPS || built.last.extra > MAX_TRIM + EPS) { fail('OUTSIDE'); continue; }
    hosts.push({
      key: span.key, order: span.order, start: built.start, dir: geo.dir, length: built.length, depth: span.depth,
      startKind: geo.startEnd.kind, endKind: geo.endEnd.kind,
      members: span.members.map(({ candidate, point }) => ({ candidate, along: dot(sub(point, built.start), geo.dir) })),
      placed: [],
    });
  }

  // §4.3 T ends after the snap and trim: an end extended to another host's face is put back exactly on it (the snap
  // and trim move it by a few mm), and a raw end that stops inside another host, or just through it (≤ 0.15 m past its
  // far face), is cut back to its near face.
  for (const host of hosts) {
    for (const side of ['start', 'end'] as const) {
      const kind = side === 'start' ? host.startKind : host.endKind;
      if (kind !== 'host' && kind !== 'raw') continue;
      const at = side === 'start' ? 0 : host.length;
      const sign = side === 'start' ? -1 : 1;
      let best: number | null = null;
      for (const other of hosts) {
        if (other === host || Math.abs(dot(host.dir, other.dir)) >= PARALLEL_COS) continue;
        const normal: Vec2 = [-other.dir[1], other.dir[0]];
        const dn = dot(host.dir, normal);
        const faces = [-1, 1].map((s) => dot(sub(along(other.start, normal, (s * other.depth) / 2), host.start), normal) / dn);
        const near = side === 'start' ? Math.max(...faces) : Math.min(...faces);
        const far = side === 'start' ? Math.min(...faces) : Math.max(...faces);
        const u = dot(sub(along(host.start, host.dir, near), other.start), other.dir);
        if (u < -EPS || u > other.length + EPS) continue;
        const fits = kind === 'host'
          ? Math.abs(near - at) <= NEAR_MISS + EPS
          : sign * (at - near) > EPS && sign * (at - far) <= NEAR_MISS + EPS;
        if (fits && (best === null || Math.abs(near - at) < Math.abs(best - at))) best = near;
      }
      if (best === null) continue;
      if (side === 'start') {
        const shift = best;
        host.start = along(host.start, host.dir, shift);
        host.length -= shift;
        host.members.forEach((member) => { member.along -= shift; });
        host.startKind = 'host';
      } else {
        host.length = best;
        host.endKind = 'host';
      }
    }
  }
  for (const host of [...hosts]) {
    if (host.length >= MIN_WALL - EPS) continue;
    host.members.forEach(({ candidate }) => drop(candidate, 'SIZE'));
    hosts.splice(hosts.indexOf(host), 1);
  }

  // §4.5 short walls, §4.6 placement.
  const place = (host: Host, candidate: InteriorCandidate, at: number, width: number): PlacedOpening => {
    const rawSill = candidate.centreY - candidate.height / 2;
    const sillHeight = candidate.type === 'WINDOW' ? clamp(rawSill, 0, 3) : 0;
    // Counted at the end, for kept openings only (`SILLS_CLAMPED`).
    if (candidate.type === 'WINDOW' && sillHeight !== rawSill) sillClamped.add(candidate);
    const confidence = candidate.confidence && OpeningCaptureConfidenceSchema.safeParse(candidate.confidence).success ? candidate.confidence : undefined;
    return { candidate, opening: {
      structureId: host.key, type: candidate.type, width, height: Math.min(candidate.height, ceilingHeight - sillHeight), sillHeight,
      offset: clamp(at - width / 2, 0, host.length - width), swing: 'NONE', ...(confidence ? { captureConfidence: confidence } : {}),
    } };
  };
  for (const host of hosts) {
    const members = [...host.members].sort((a, b) => b.candidate.width - a.candidate.width || a.candidate.slot - b.candidate.slot);
    for (const member of members) {
      const { candidate } = member;
      if (member.along < -SHORT_WALL - EPS || member.along > host.length + SHORT_WALL + EPS) { drop(candidate, 'OFF_WALL'); continue; }
      const excess = candidate.width - host.length;
      if (excess > SHORT_WALL + EPS) { drop(candidate, 'OFF_WALL'); continue; }
      const startFree = host.startKind === 'raw' || host.startKind === 'band';
      const endFree = host.endKind === 'raw' || host.endKind === 'band';
      if (excess > 0 && (startFree || endFree)) {
        const before = startFree ? (endFree ? excess / 2 : excess) : 0;
        const start = along(host.start, host.dir, -before);
        if (insideRoom(structureOf(start, host.dir, host.length + excess, host.depth, 'trial'), polygon)) {
          host.start = start;
          host.length += excess;
          host.members.forEach((other) => { other.along += before; });
          host.placed.forEach((placed) => { placed.opening.offset += before; });
        }
      }
      host.placed.push(place(host, candidate, member.along, Math.min(candidate.width, host.length)));
    }
  }

  // §4.6 per-host sweep and the size floor; re-run after a junction shift (§4.7).
  const sweep = (host: Host) => {
    const pairs = host.placed.map(({ candidate, opening }) => ({
      candidate,
      opening: { type: opening.type, width: opening.width, height: opening.height, sillHeight: opening.sillHeight ?? 0, offset: opening.offset, wallIndex: 0, swing: 'NONE' as const },
      meta: opening.captureConfidence ? { confidence: opening.captureConfidence } : {},
    }));
    const resolved = resolveOpeningOverlaps(pairs, [{ index: 0 }]);
    merged += resolved.merged;
    for (const { pair, byType } of resolved.dropped) if (!isHarmlessCover(pair.opening.type, byType)) drop(pair.candidate, 'COVERED');
    host.placed = resolved.pairs.flatMap(({ candidate, opening, meta }) => {
      if (opening.width < MIN_SIZE - EPS || opening.height < MIN_SIZE - EPS) { drop(candidate, 'FIT'); return []; }
      const height = Math.min(opening.height, ceilingHeight - opening.sillHeight);
      if (height < MIN_SIZE - EPS) { drop(candidate, 'FIT'); return []; }
      return [{ candidate, opening: {
        structureId: host.key, type: opening.type, width: opening.width, height, sillHeight: opening.sillHeight, offset: opening.offset, swing: 'NONE' as const,
        ...(meta.confidence ? { captureConfidence: meta.confidence } : {}),
      } }];
    });
  };
  hosts.forEach(sweep);

  // §4.7 validation, one host at a time: the largest kept-opening area first, then raw-wall order.
  const area = (host: Host) => host.placed.reduce((sum, { opening }) => sum + opening.width * opening.height, 0);
  const ordered = hosts.filter((host) => host.placed.length).sort((a, b) => area(b) - area(a) || a.order - b.order);
  const outer = outerWithIds(openings);
  const accepted: { host: Host; structure: RoomStructure }[] = [];
  /** Shifts a door by up to 0.10 m out of the junctions (§4.7); false when no such place is free. */
  const shiftOut = (host: Host, placed: PlacedOpening, junctions: { from: number; to: number }[]) => {
    const { offset, width } = placed.opening;
    const options = junctions.flatMap((j) => [j.to, j.from - width])
      .filter((next) => Math.abs(next - offset) <= MAX_SHIFT + EPS && next >= -EPS && next + width <= host.length + EPS
        && !junctions.some((j) => next < j.to - 1e-6 && j.from < next + width - 1e-6))
      .sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset) || a - b);
    if (!options.length) return false;
    placed.opening = { ...placed.opening, offset: clamp(options[0]!, 0, host.length - width) };
    return true;
  };
  ordered.forEach((host, k) => {
    if (accepted.length >= MAX_STRUCTURES) { host.placed.forEach(({ candidate }) => drop(candidate, 'LIMIT')); return; }
    const structure = structureOf(host.start, host.dir, host.length, host.depth, `host-${k}`);
    const issue = validateStructures({ floorPolygon: polygon, openings: outer, structures: [...accepted.map((entry) => entry.structure), structure] })
      .find((candidate) => candidate.structureId === structure.id);
    if (issue) { host.placed.forEach(({ candidate }) => drop(candidate, issueOf(issue.code))); return; }
    // The candidate's openings, and those of accepted hosts it now meets (a T into their door), are checked together.
    const entries = [...accepted, { host, structure }];
    // Rolled back when this host is not kept: the accepted hosts' openings (shifts), the drops and the merge count.
    const snapshot = accepted.map((entry) => entry.host.placed.map((placed) => ({ ...placed, opening: { ...placed.opening } })));
    const own = host.placed.map(({ candidate }) => candidate);
    const dropsBefore = new Map(drops);
    const mergedBefore = merged;
    const failedWith = new Map<InteriorCandidate, HostIssue>();
    const issuesNow = () => validateStructureOpenings({
      ceilingHeight, structures: entries.map((entry) => entry.structure),
      structureOpenings: entries.flatMap((entry) => entry.host.placed.map(({ opening }, i) => withDefaults({ ...opening, structureId: entry.structure.id }, `${entry.structure.id}-${i}`))),
    });
    const shifted = new Set<InteriorCandidate>();
    let rejected = false;
    for (let round = 0, issues = issuesNow(); round < 6 && issues.length && !rejected; round++, issues = issuesNow()) {
      const failing = new Map(issues.map((entry) => [entry.openingId, entry.code] as const));
      for (const entry of entries) {
        const junctions = interiorWallJunctions(entry.structure, entries.map((other) => other.structure));
        let moved = false;
        entry.host.placed = entry.host.placed.filter((placed, i) => {
          const code = failing.get(`${entry.structure.id}-${i}`);
          if (!code) return true;
          // JUNCTION: shift up to 0.10 m away from it, then re-run the sweep, the size floor and FIT (§4.7).
          if (code === 'STRUCTURE_OPENING_JUNCTION' && !shifted.has(placed.candidate)) {
            shifted.add(placed.candidate);
            if (shiftOut(entry.host, placed, junctions)) { moved = true; return true; }
          }
          // An accepted host's opening that still fails: the candidate host is not kept.
          if (entry.host !== host) { rejected = true; return true; }
          drop(placed.candidate, issueOf(code));
          failedWith.set(placed.candidate, issueOf(code));
          return false;
        });
        if (moved) sweep(entry.host);
      }
    }
    // A later host may not cost an accepted host an opening (a shift re-swept into a cover or under the size floor); a
    // merge with its neighbour is no loss.
    if (snapshot.some((list) => list.some(({ candidate }) => drops.has(candidate.slot) && !dropsBefore.has(candidate.slot)))) rejected = true;
    if (rejected || issuesNow().length || !host.placed.length) {
      accepted.forEach((entry, i) => { entry.host.placed = snapshot[i]!; });
      drops.clear();
      dropsBefore.forEach((value, key) => drops.set(key, value));
      merged = mergedBefore;
      // Its own openings drop with the rule they failed, else as JUNCTION (the host was not kept for a junction).
      own.forEach((candidate) => drop(candidate, (!rejected && failedWith.get(candidate)) || 'JUNCTION'));
      host.placed = [];
    }
    // Empty hosts are removed (Q1, Q10).
    if (host.placed.length) accepted.push({ host, structure });
  });

  // §4.7 limits: at most 20 structure openings, by area (the DTO maximum).
  const all = accepted.flatMap(({ host }) => host.placed.map((placed) => ({ host, placed })))
    .sort((a, b) => b.placed.opening.width * b.placed.opening.height - a.placed.opening.width * a.placed.opening.height || a.placed.candidate.slot - b.placed.candidate.slot);
  for (const { host, placed } of all.slice(MAX_STRUCTURE_OPENINGS)) {
    drop(placed.candidate, 'LIMIT');
    host.placed = host.placed.filter((entry) => entry !== placed);
  }
  const kept = accepted.filter(({ host }) => host.placed.length);
  const structures: StructureInput[] = [];
  const structureOpenings: StructureOpeningInput[] = [];
  kept.forEach(({ host, structure }, k) => {
    const id = `w-${k}`;
    structures.push({ ...structure, id });
    for (const { opening } of [...host.placed].sort((a, b) => a.opening.offset - b.opening.offset))
      structureOpenings.push({ ...opening, id: `so-${structureOpenings.length}`, structureId: id });
  });
  const sillsClamped = kept.reduce((count, { host }) => count + host.placed.filter(({ candidate }) => sillClamped.has(candidate)).length, 0);
  return { structures, structureOpenings, drops, merged, sillsClamped };
}

/**
 * §6.1 defence re-check (and §6.2's rule): the hosts and their openings against the current outer openings, one host
 * at a time in order. A failing host is left out with its openings; an opening that breaks a rule is left out. Both
 * come back as `INTERIOR_WALL` drops with the §4.7 `hostIssue`. A host left with no opening is removed.
 */
export function recheckInteriorWalls(room: {
  floorPolygon: Vec2[];
  ceilingHeight: number;
  openings: CaptureRoomInput['openings'];
  structures: readonly StructureInput[];
  structureOpenings: readonly StructureOpeningInput[];
}): { structures: StructureInput[]; structureOpenings: StructureOpeningInput[]; dropped: DroppedOpening[] } {
  const polygon = room.floorPolygon.map(([x, z]): Vec2 => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000]);
  const outer = outerWithIds(room.openings);
  const dropped: DroppedOpening[] = [];
  const dropAll = (list: readonly StructureOpeningInput[], issue: HostIssue) =>
    list.forEach((opening) => dropped.push({ type: opening.type, width: opening.width, reason: 'INTERIOR_WALL', hostIssue: issue }));
  // The ceiling may have been lowered in the review: an opening is clamped to it (as in §4.6), and drops as FIT only
  // when it would be under 0.3 m.
  const clamped = room.structureOpenings.flatMap((opening) => {
    const height = Math.min(opening.height, room.ceilingHeight - (opening.sillHeight ?? 0));
    if (height < MIN_SIZE - EPS) { dropAll([opening], 'FIT'); return []; }
    return [height < opening.height ? { ...opening, height } : opening];
  });
  const hosts: StructureInput[] = [];
  for (const host of room.structures) {
    const own = clamped.filter((opening) => opening.structureId === host.id);
    const issue = validateStructures({ floorPolygon: polygon, openings: outer, structures: [...hosts, host] as RoomStructure[] })
      .find((candidate) => candidate.structureId === host.id || (!candidate.structureId && hosts.length >= MAX_STRUCTURES));
    if (issue) dropAll(own, issueOf(issue.code));
    else hosts.push(host);
  }
  let structureOpenings = clamped.filter((opening) => hosts.some((host) => host.id === opening.structureId));
  const issues = validateStructureOpenings({
    ceilingHeight: room.ceilingHeight, structures: hosts as RoomStructure[],
    structureOpenings: structureOpenings.map((opening, i) => withDefaults(opening, `check-${i}`)),
  });
  const failing = new Map(issues.map((issue) => [issue.openingId, issue.code] as const));
  structureOpenings = structureOpenings.filter((opening, i) => {
    const code = failing.get(`check-${i}`);
    if (code) dropAll([opening], issueOf(code));
    return !code;
  });
  return {
    structures: hosts.filter((host) => structureOpenings.some((opening) => opening.structureId === host.id)),
    structureOpenings,
    dropped,
  };
}

/** §6.4: the openings removed when the API refused the interior walls, as `INTERIOR_WALL` / `API` drops. */
export function apiDrops(structureOpenings: readonly StructureOpeningInput[]): DroppedOpening[] {
  return structureOpenings.map((opening) => ({ type: opening.type, width: opening.width, reason: 'INTERIOR_WALL', hostIssue: 'API' }));
}
