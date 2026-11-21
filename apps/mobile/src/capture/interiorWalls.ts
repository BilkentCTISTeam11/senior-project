import {
  apertureRectanglesOverlap,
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
 * P3-2g-g: every other RoomPlan wall that is not part of the floor outline is kept too, as a "plain" interior wall
 * with no opening (`placeInteriorWalls`); a mostly-open line between two areas is left out as open plan.
 *
 * P3-2g-h B: a wall seen from one side keeps the thickness its other pieces show. A second face that is dropped thickens
 * the wall it lies beside (B1), and a short piece square across a wall's free end is an end cap whose length becomes
 * the wall's thickness (B2). A thicker wall that is refused falls back to the thin one (B3).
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
  sourceIndex?: number;
  /** The scanned bottom lay below the floor and was lifted to it (counted as `SILLS_CLAMPED` when the opening is kept). */
  sillClamped?: boolean;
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
  /**
   * P3-2g-g R1: the raw walls of the kept story that are not curved and reach 0.8 × the ceiling (railings and half walls
   * never become walls). The parents of `candidates` may be among them; they are hosts, never plain walls.
   */
  walls?: InteriorParent[];
}
export interface InteriorWallsResult {
  structures: StructureInput[];
  structureOpenings: StructureOpeningInput[];
  structureOpeningSources: number[][];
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
/** P3-2g-g R3: a wider pair (a thick wall seen from both sides) only with these overlap and end rules. */
const WIDE_PAIR_GAP = 0.5;
const WIDE_PAIR_OVERLAP = 0.8;
const WIDE_PAIR_ENDS = 0.15;
/** P3-2g-g: a plain piece shorter than this share of a parallel wall ≤ 0.30 m away, and overlapping it by this share of
 * itself, is a second face of it. */
const FACE_SHARE = 0.8;
/** P3-2g-g R4: a plain wall this close to a parallel outline edge is a second face of it. */
const DUPLICATE_GAP = 0.3;
/** P3-2g-g R4: a plain wall shorter than this with both ends free is a stub. */
const STUB = 0.5;
/** P3-2g-g R6: an open-plan line (OPENING cover and the longest solid piece). */
const OPEN_PLAN_COVER = 0.85;
const OPEN_PLAN_SOLID = 0.45;
const MAX_TRIM = 0.1;
const SHORT_WALL = 0.1;
const MIN_SIZE = 0.3;
const MAX_SHIFT = 0.1;
export const MAX_STRUCTURE_OPENINGS = 20;
const DEFAULT_DEPTH = 0.1;
const MIN_DEPTH = 0.08;
const MIN_WALL = 0.2;
/** P3-2g-h B1/B2: a face or cap changes a wall only when it thickens it by more than this (a face inside the wall's own
 * 0.10 m tells nothing new). */
const THICKEN_MIN = 0.01;
const MAX_DEPTH = 0.5;
/** P3-2g-h B2 (R7): an end cap is square to its wall within 5°, 0.20–0.50 m long (0.35 m without a parallel face about
 * one cap length from the wall), and meets the wall's free end within half its thickness plus 2 cm. */
const SQUARE_SIN = Math.sin((5 * Math.PI) / 180);
const CAP_MAX = 0.5;
const CAP_ALONE = 0.35;
const CAP_MEET = 0.02;
const CAP_FACE = 0.05;
const EPS = 1e-9;

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const along = (origin: Vec2, dir: Vec2, t: number): Vec2 => [origin[0] + dir[0] * t, origin[1] + dir[1] * t];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/**
 * P3-2g-h: a wall between face offsets `lo` and `hi` (across its axis): its depth (0.08–0.50 m) and centre offset. Within
 * the range it is centred halfway; clamped, it keeps the `anchor` face (the kept wall's own face) where it is.
 */
const faceBand = (lo: number, hi: number, anchor: 'lo' | 'hi') => {
  const depth = clamp(hi - lo, MIN_DEPTH, MAX_DEPTH);
  return { depth, centre: anchor === 'lo' ? lo + depth / 2 : hi - depth / 2 };
};
const unit = (v: Vec2): Vec2 | null => {
  const length = Math.hypot(v[0], v[1]);
  return length > EPS ? [v[0] / length, v[1] / length] : null;
};

/** How a span end was found (§4.2–4.3). `edge`: on the outline (clipped or extended); `host`: on another interior wall's face. */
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
  /** P3-2g-g: the plain pieces in this span (none for a host alone), and those it met at a T. */
  sources: Set<string>;
  links: Set<string>;
  /** P3-2g-h: whether `depth` is measured (the wall's faces lie at ± depth/2), not the default for a single face. */
  thick: boolean;
  /** P3-2g-h B1/B2: the dropped second faces and end caps that gave it its thickness (also in `links`). */
  thickeners: Set<string>;
  /** A plain piece's raw extent on its axis (before `clipSpan` extended an end to the outline). */
  rawLo?: number;
  rawHi?: number;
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
  STRUCTURE_DROP_KIND: 'HEIGHT', STRUCTURE_DROP_RANGE: 'HEIGHT', STRUCTURE_DROP_HEADROOM: 'HEIGHT',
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
  sourceIndices?: number[];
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
  /** P3-2g-g: a plain wall (no opening candidate), its plain pieces, and the plain pieces it met at a T. */
  plain: boolean;
  sources: Set<string>;
  links: Set<string>;
  thickeners: Set<string>;
}

/** P3-2g-g R2: a piece of a plain raw wall that lies inside the room and off the outline (one per clipped interval). */
interface PlainPiece {
  id: string;
  key: string;
  order: number;
  origin: Vec2;
  dir: Vec2;
  lo: number;
  hi: number;
  loEnd: SpanEnd;
  hiEnd: SpanEnd;
  rawLo: number;
  rawHi: number;
}

/**
 * P3-2g-g R1, R2, R4: the plain walls' pieces. A raw wall that is the parent of an opening candidate is a host (or drops
 * with its openings, as before) and is never a plain wall. The axis is cut at every outline crossing; the parts inside
 * the room, less the parallel bands of the outline (the parts on it), are clipped as hosts are (`clipSpan`). A piece
 * shorter than `MIN_WALL`, or a duplicate face of an outline edge (within 0.30 m, parallel within 5°, overlapping it by
 * at least half the piece), is left out.
 */
function plainPieces(walls: readonly WallSegment[], polygon: Vec2[], parents: readonly InteriorParent[], hostKeys: ReadonlySet<string>, ceilingHeight: number): PlainPiece[] {
  const pieces: PlainPiece[] = [];
  const duplicate = (origin: Vec2, dir: Vec2, lo: number, hi: number) => walls.some((wall) => {
    if (Math.abs(dot(dir, wall.dir)) < PAIR_COS) return false;
    if (Math.abs(dot(sub(along(origin, dir, (lo + hi) / 2), wall.start), wall.inwardNormal)) > DUPLICATE_GAP + EPS) return false;
    const ends = [lo, hi].map((t) => dot(sub(along(origin, dir, t), wall.start), wall.dir));
    return Math.min(wall.length, Math.max(...ends)) - Math.max(0, Math.min(...ends)) >= 0.5 * (hi - lo) - EPS;
  });
  for (const parent of [...parents].sort((a, b) => a.order - b.order)) {
    if (hostKeys.has(parent.key) || parent.curved || !(parent.length > 0) || parent.top < 0.8 * ceilingHeight - EPS) continue;
    const { centre: origin, dir } = parent;
    const rawLo = -parent.length / 2, rawHi = parent.length / 2;
    const cuts = crossings(walls, origin, dir).map((hit) => hit.t).sort((a, b) => a - b)
      .filter((t, i, all) => i === 0 || t - all[i - 1]! > 1e-6);
    const parallel = bands(walls, origin, dir);
    let n = 0;
    for (let i = 0; i + 1 < cuts.length; i++) {
      // A raw end up to 0.15 m short of a crossing still reaches it (`clipSpan` extends it).
      const from = Math.max(cuts[i]!, rawLo - NEAR_MISS), to = Math.min(cuts[i + 1]!, rawHi + NEAR_MISS);
      if (to - from < MIN_WALL - EPS || !pointInPolygon(along(origin, dir, (cuts[i]! + cuts[i + 1]!) / 2), polygon)) continue;
      let free: [number, number][] = [[from, to]];
      for (const band of parallel) {
        free = free.flatMap(([a, b]): [number, number][] => band.hi <= a || band.lo >= b ? [[a, b]]
          : ([[a, Math.min(b, band.lo)], [Math.max(a, band.hi), b]] as [number, number][]).filter(([x, y]) => y - x > EPS));
      }
      for (const [a, b] of free) {
        const t0 = (Math.max(a, rawLo) + Math.min(b, rawHi)) / 2;
        if (Math.min(b, rawHi) - Math.max(a, rawLo) < MIN_WALL - EPS) continue;
        const span = clipSpan(walls, origin, dir, rawLo, rawHi, t0);
        if (!span || span === 'band' || span.hi - span.lo < MIN_WALL - EPS || duplicate(origin, dir, span.lo, span.hi)) continue;
        pieces.push({ id: `${parent.key}#${n++}`, key: parent.key, order: parent.order, origin, dir, ...span, rawLo, rawHi });
      }
    }
  }
  return pieces;
}

interface PassInput {
  polygon: Vec2[];
  walls: WallSegment[];
  ceilingHeight: number;
  openings: CaptureRoomInput['openings'];
  candidates: InteriorCandidate[];
  pieces: PlainPiece[];
  openPlanSlots: ReadonlySet<number>;
  /** P3-2g-h B3: pieces that may not thicken a wall (its thicker form was refused). */
  noThicken: ReadonlySet<string>;
}
interface PassOutcome {
  result: InteriorWallsResult;
  /** The slots of the kept structure openings. */
  kept: Set<number>;
  /** Per candidate slot: the plain pieces its wall was merged with or met at a T (the culprits if it is lost). */
  links: Map<number, Set<string>>;
  /** Walls found open plan in this pass: their candidates, plain pieces, and plain pieces merged or met at a T. */
  openPlan: { slots: number[]; pieces: string[]; linked: string[] }[];
  /** Plain walls refused (their pieces): a failed fit, `validateStructures`, a new junction, the limit. */
  refused: string[][];
  /** Plain pieces left out after the T passes: under `MIN_WALL`, or a stub (R4). Not counted as refused. */
  discarded: string[];
  /** P3-2g-h B3: the second faces and caps of thickened plain walls that were refused (retried thin). */
  thinned: string[];
  /** Every piece that thickened a wall in this pass. */
  thickeners: Set<string>;
}

/**
 * §4 pipeline (P3-2g-g: walls, not only hosts): candidates and plain pieces → spans → face pairs → ends and square snap
 * → T ends → open plan → sweep and size floor → validation (hosts, then plain walls) → limits.
 *
 * Plain walls are decided after the hosts and never cost one of their openings (R5): a plain wall that is refused, or
 * whose merge or T would lose an opening the hosts keep without plain walls, is left out and the pass is re-run without
 * it, so the T ends made towards it are undone. An open-plan wall (R6) is re-run the same way, its openings dropped as
 * `OPEN_PLAN`.
 *
 * P3-2g-h B3: thickness never costs a wall or an opening. When a wall thickened by a dropped face or an end cap is
 * refused, or costs an opening, the pass is re-run with those pieces barred from thickening: the face is dropped as
 * before and the cap stays a piece of its own.
 */
export function placeInteriorWalls({ floorPolygon, ceilingHeight, openings, candidates, walls: parents = [] }: InteriorWallsInput): InteriorWallsResult {
  const polygon = ensureCounterClockwise(floorPolygon);
  const walls = wallsOf(polygon).filter((wall) => wall.length > 0);
  const hostKeys = new Set(candidates.flatMap((candidate) => candidate.parent ? [candidate.parent.key] : []));
  const pieces = plainPieces(walls, polygon, parents, hostKeys, ceilingHeight);
  const excluded = new Set<string>();
  const noThicken = new Set<string>();
  const openPlanSlots = new Set<number>();
  const run = (withPlain: boolean) => wallPass({
    polygon, walls, ceilingHeight, openings, candidates, openPlanSlots, noThicken,
    pieces: withPlain ? pieces.filter((piece) => !excluded.has(piece.id)) : [],
  });
  const done = (outcome: PassOutcome): InteriorWallsResult => outcome.result;
  const commitOpenPlan = (outcome: PassOutcome) => outcome.openPlan.forEach((wall) => {
    wall.slots.forEach((slot) => openPlanSlots.add(slot));
    wall.pieces.forEach((id) => excluded.add(id));
  });
  // The hosts alone first (their open-plan walls settled): the openings a plain wall may never cost.
  let baseline = run(false);
  for (let round = 0; baseline.openPlan.length && round <= candidates.length; round++) {
    commitOpenPlan(baseline);
    baseline = run(false);
  }
  if (!pieces.length) return done(baseline);
  // Each round leaves out a piece, bars one from thickening (at most two rounds per piece) or settles open plan.
  for (let round = 0; round <= 3 * pieces.length + candidates.length + 2; round++) {
    const outcome = run(true);
    // R5: a plain wall may not cost a host an opening. An opening the hosts alone keep is lost (or its wall turned open
    // plan, which the hosts alone did not find, e.g. a host end cut back to a plain wall's face): the plain pieces that
    // wall was merged with or met at a T are refused and the pass is re-run without them.
    const culprits = new Set([
      ...[...baseline.kept].filter((slot) => !outcome.kept.has(slot)).flatMap((slot) => [...(outcome.links.get(slot) ?? [])]),
      ...outcome.openPlan.flatMap((wall) => wall.linked),
    ]);
    // B3: a piece that only thickened the wall is barred from thickening, not left out.
    if (culprits.size) {
      culprits.forEach((id) => (outcome.thickeners.has(id) ? noThicken : excluded).add(id));
      continue;
    }
    if (outcome.refused.length || outcome.discarded.length || outcome.thinned.length) {
      [...outcome.refused.flat(), ...outcome.discarded].forEach((id) => excluded.add(id));
      outcome.thinned.forEach((id) => noThicken.add(id));
      continue;
    }
    // Open plan with no plain wall involved is the hosts' own (normally already found by the baseline).
    if (outcome.openPlan.length) { commitOpenPlan(outcome); continue; }
    return done(outcome);
  }
  // Not reached in practice (every round leaves out or thins at least one piece); the hosts alone are always valid.
  return done(baseline);
}

function wallPass({ polygon, walls, ceilingHeight, openings, candidates, pieces, openPlanSlots, noThicken }: PassInput): PassOutcome {
  const drops = new Map<number, DroppedOpening>();
  const drop = (candidate: InteriorCandidate, reason: 'NO_WALL' | 'OFF_WALL' | 'COVERED' | 'LIMIT' | 'OPEN_PLAN' | HostIssue) => {
    if (reason === 'NO_WALL') drops.set(candidate.slot, candidate.noWall);
    else if (reason === 'OFF_WALL') drops.set(candidate.slot, { ...candidate.noWall, reason: 'OFF_WALL' });
    else if (reason === 'COVERED' || reason === 'LIMIT' || reason === 'OPEN_PLAN') drops.set(candidate.slot, { type: candidate.type, width: candidate.width, reason });
    else drops.set(candidate.slot, { type: candidate.type, width: candidate.width, reason: 'INTERIOR_WALL', hostIssue: reason });
  };
  let merged = 0;
  const sillClamped = new Set<InteriorCandidate>();
  const refused: string[][] = [];
  const discarded: string[] = [];
  const thinned: string[] = [];
  const thickeners = new Set<string>();

  // §4.1 candidates and §4.2 spans, one per parent wall and span; then the plain pieces (P3-2g-g A1).
  const spans: Span[] = [];
  for (const candidate of candidates) {
    if (openPlanSlots.has(candidate.slot)) { drop(candidate, 'OPEN_PLAN'); continue; }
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
    else spans.push({ key: parent.key, order: parent.order, origin: parent.centre, dir: parent.dir, ...span, depth: DEFAULT_DEPTH, members: [member], sources: new Set(), links: new Set(), thick: false, thickeners: new Set() });
  }
  for (const piece of pieces) {
    const { id, ...geometry } = piece;
    spans.push({ ...geometry, depth: DEFAULT_DEPTH, members: [], sources: new Set([id]), links: new Set(), thick: false, thickeners: new Set() });
  }

  // §4.4 face pairs: two walls parallel within 5°, ≤ 0.30 m apart and overlapping by ≥ 50 % of the shorter. P3-2g-g R3:
  // up to 0.50 m apart only when they overlap by ≥ 80 %, both ends line up within 0.15 m and each one's openings are
  // matched on the other (a thick wall seen from both sides). A plain piece that would pair with a wall at least 1.25 ×
  // its length, and lies mostly beside it, is a second face of that wall and is left out, so a short face never moves a
  // longer wall.
  const midpoint = (span: Span) => along(span.origin, span.dir, (span.lo + span.hi) / 2);
  const mergePair = (a: Span, b: Span): Span | 'a' | 'b' | null => {
    const cos = dot(a.dir, b.dir);
    if (Math.abs(cos) < PAIR_COS) return null;
    const bDir: Vec2 = cos < 0 ? [-b.dir[0], -b.dir[1]] : b.dir;
    const normal: Vec2 = [-a.dir[1], a.dir[0]];
    const offset = dot(sub(midpoint(b), a.origin), normal);
    const gap = Math.abs(offset);
    if (gap > WIDE_PAIR_GAP + EPS) return null;
    const ends = (span: Span, axisOrigin: Vec2, axisDir: Vec2) => [span.lo, span.hi]
      .map((t) => dot(sub(along(span.origin, span.dir, t), axisOrigin), axisDir)).sort((x, y) => x - y) as [number, number];
    const [bLo, bHi] = ends(b, a.origin, a.dir);
    const overlap = Math.min(a.hi, bHi) - Math.max(a.lo, bLo);
    const shorter = Math.min(a.hi - a.lo, b.hi - b.lo);
    if (gap <= PAIR_GAP + EPS) {
      if (overlap < 0.5 * shorter - EPS) return null;
      const aLength = a.hi - a.lo, bLength = b.hi - b.lo;
      // Only when the plain piece lies mostly beside the other wall; one that runs on past its end is a pair.
      if (!a.members.length && aLength < FACE_SHARE * bLength - EPS && overlap >= FACE_SHARE * aLength - EPS) return 'a';
      if (!b.members.length && bLength < FACE_SHARE * aLength - EPS && overlap >= FACE_SHARE * bLength - EPS) return 'b';
    } else if (overlap < WIDE_PAIR_OVERLAP * shorter - EPS || Math.abs(a.lo - bLo) > WIDE_PAIR_ENDS + EPS
      || Math.abs(a.hi - bHi) > WIDE_PAIR_ENDS + EPS || !openingsMatch(a, b)) return null;
    const dir = unit([a.dir[0] + bDir[0], a.dir[1] + bDir[1]]);
    if (!dir) return null;
    const ma = midpoint(a), mb = midpoint(b);
    let origin: Vec2 = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2];
    let depth = gap < MIN_DEPTH ? DEFAULT_DEPTH : Math.min(gap, MAX_DEPTH);
    // P3-2g-h: a thick wall (a measured pair, B1 or B2) pairs by its faces, not its axis: the union of both face bands
    // (± depth/2 for a thick wall, the line for a single face), so a later face never thins it again.
    if (a.thick || b.thick) {
      const aHalf = a.thick ? a.depth / 2 : 0, bHalf = b.thick ? b.depth / 2 : 0;
      const band = faceBand(Math.min(-aHalf, offset - bHalf), Math.max(aHalf, offset + bHalf), offset >= 0 ? 'lo' : 'hi');
      origin = along(origin, normal, band.centre - dot(sub(origin, a.origin), normal));
      depth = band.depth;
    }
    const all = [...ends(a, origin, dir), ...ends(b, origin, dir)];
    const members = [...a.members, ...b.members];
    // A host keeps its first opening as the reference point; a plain pair uses the middle of its overlap (R2).
    const reference = members[0]?.point ?? along(a.origin, a.dir, (Math.max(a.lo, bLo) + Math.min(a.hi, bHi)) / 2);
    const span = clipSpan(walls, origin, dir, Math.min(...all), Math.max(...all), dot(sub(reference, origin), dir));
    if (!span || span === 'band') return null;
    return {
      key: a.key, order: Math.min(a.order, b.order), origin, dir, ...span, depth, members,
      sources: new Set([...a.sources, ...b.sources]), links: new Set([...a.links, ...b.links]),
      thick: a.thick || b.thick || gap >= MIN_DEPTH, thickeners: new Set([...a.thickeners, ...b.thickeners]),
    };
  };
  const mayThicken = (span: Span) => ![...span.sources].some((id) => noThicken.has(id));
  /**
   * P3-2g-h B1 (R6): `kept` re-laid with its faces moved out to `lo`/`hi` (offsets across it from its axis): the depth is
   * their distance (0.08–0.50 m), centred halfway (`faceBand`; clamped, its own `anchor` face stays), with the same
   * extent along it (re-clipped on the moved axis). Null when that is no thicker, or the moved axis has no span. A single
   * face's own line is its face (offset 0).
   */
  const relaid = (kept: Span, lo: number, hi: number, anchor: 'lo' | 'hi', ids: Iterable<string>): Span | null => {
    const { depth, centre } = faceBand(lo, hi, anchor);
    if (depth <= kept.depth + THICKEN_MIN + EPS) return null;
    const normal: Vec2 = [-kept.dir[1], kept.dir[0]];
    const origin = along(kept.origin, normal, centre);
    const reference = kept.members[0]?.point ?? along(kept.origin, kept.dir, (kept.lo + kept.hi) / 2);
    const span = clipSpan(walls, origin, kept.dir, kept.lo, kept.hi, dot(sub(reference, origin), kept.dir));
    if (!span || span === 'band') return null;
    const added = [...ids];
    return {
      ...kept, origin, ...span, depth, thick: true,
      thickeners: new Set([...kept.thickeners, ...added]), links: new Set([...kept.links, ...added]),
    };
  };
  /** B1: the wall `kept` with the dropped second face `face` as its other face. */
  const withFace = (kept: Span, face: Span): Span | null => {
    if (!mayThicken(face)) return null;
    const g = dot(sub(midpoint(face), kept.origin), [-kept.dir[1], kept.dir[0]]);
    const half = kept.thick ? kept.depth / 2 : 0;
    const ids = [...face.sources, ...face.thickeners];
    const next = relaid(kept, Math.min(-half, g), Math.max(half, g), g >= 0 ? 'lo' : 'hi', ids);
    if (next) ids.forEach((id) => thickeners.add(id));
    return next;
  };
  const pairs = () => {
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < spans.length && !changed; i++)
        for (let j = i + 1; j < spans.length && !changed; j++) {
          const result = mergePair(spans[i]!, spans[j]!);
          if (result === 'a' || result === 'b') {
            const [face, kept] = result === 'a' ? [i, j] : [j, i];
            spans[kept] = withFace(spans[kept]!, spans[face]!) ?? spans[kept]!;
            spans.splice(face, 1);
          } else if (result) { spans.splice(j, 1); spans[i] = result; }
          changed = !!result;
        }
    }
  };
  pairs();

  // P3-2g-h B2 (R7): end caps, on the raw pieces before the near-miss and L pass. A cap is a single plain piece, square
  // (within 5°) to a longer wall and 0.20–0.50 m long, whose near end lies within half the wall's thickness plus 2 cm of
  // its face and of its free end, and whose far end is free or on the outline. The wall then reaches from its face away
  // from the cap to the cap's far end (at most 0.50 m, that face kept), its end goes out to the cap's line (never back
  // inside its scanned extent), and the cap is dropped. A cap over 0.35 m, or one on a wall that carries openings, also
  // needs a parallel face at the cap's far end (else it is a real L return).
  const capped = (cap: Span): boolean => {
    if (cap.rawLo === undefined || cap.rawHi === undefined || cap.members.length || cap.thick || cap.sources.size !== 1 || !mayThicken(cap)) return false;
    const capLo = Math.max(cap.lo, cap.rawLo), capHi = Math.min(cap.hi, cap.rawHi);
    const length = capHi - capLo;
    if (length < MIN_WALL - EPS || length > CAP_MAX + EPS) return false;
    let best: { wall: Span; next: Span } | null = null;
    for (const wall of spans) {
      if (wall === cap || Math.abs(dot(cap.dir, wall.dir)) > SQUARE_SIN || wall.hi - wall.lo <= length + EPS) continue;
      if (best && wall.hi - wall.lo <= best.wall.hi - best.wall.lo) continue;
      const normal: Vec2 = [-wall.dir[1], wall.dir[0]];
      const half = wall.thick ? wall.depth / 2 : 0;
      const reach = wall.depth / 2 + CAP_MEET;
      const ends = ([[capLo, cap.loEnd], [capHi, cap.hiEnd]] as const).map(([t, end]) => {
        const point = along(cap.origin, cap.dir, t);
        const v = dot(sub(point, wall.origin), normal);
        return { u: dot(sub(point, wall.origin), wall.dir), v, off: Math.max(0, Math.abs(v) - half), end };
      });
      const [near, far] = ends[0]!.off <= ends[1]!.off ? [ends[0]!, ends[1]!] : [ends[1]!, ends[0]!];
      const side = Math.sign(far.v - near.v);
      if (near.off > reach + EPS || side * far.v < half - reach - EPS || near.end.kind !== 'raw' || (far.end.kind !== 'raw' && far.end.kind !== 'edge')) continue;
      const atHi = Math.abs(near.u - wall.hi) <= Math.abs(near.u - wall.lo);
      if (Math.abs(near.u - (atHi ? wall.hi : wall.lo)) > reach + EPS || (atHi ? wall.hiEnd : wall.loEnd).kind !== 'raw') continue;
      if ((length > CAP_ALONE + EPS || wall.members.length) && !spans.some((other) => {
        if (other === wall || other === cap || Math.abs(dot(other.dir, wall.dir)) < PAIR_COS) return false;
        const us = [other.lo, other.hi].map((t) => dot(sub(along(other.origin, other.dir, t), wall.origin), wall.dir));
        return Math.abs(dot(sub(midpoint(other), wall.origin), normal) - far.v) <= CAP_FACE + EPS
          && Math.min(...us) <= near.u + NEAR_MISS && Math.max(...us) >= near.u - NEAR_MISS;
      })) continue;
      const end = atHi ? Math.max(near.u, wall.hi) : Math.min(near.u, wall.lo);
      const moved: Span = { ...wall, ...(atHi ? { hi: end } : { lo: end }) };
      const fixed = -side * half;
      const next = relaid(moved, Math.min(fixed, near.v, far.v), Math.max(fixed, near.v, far.v), side > 0 ? 'lo' : 'hi', cap.sources)
        // A thick wall the cap only closes: the end moves, the thickness stays.
        ?? (wall.thick ? { ...moved, thickeners: new Set([...wall.thickeners, ...cap.sources]), links: new Set([...wall.links, ...cap.sources]) } : null);
      if (next) best = { wall, next };
    }
    if (!best) return false;
    cap.sources.forEach((id) => thickeners.add(id));
    spans[spans.indexOf(best.wall)] = best.next;
    spans.splice(spans.indexOf(cap), 1);
    return true;
  };
  // A capped wall is paired again: the parallel face that backed a long cap is now its second face.
  while ([...spans].sort((a, b) => a.order - b.order).some(capped)) pairs();

  // §4.3 near-miss extension to another wall's face (a T): a free end ≤ 0.15 m short of it. A plain wall also meets a
  // wall whose end it reaches within half its own thickness (an L corner).
  for (const span of spans) {
    const tolerance = span.members.length ? 0 : span.depth / 2;
    for (const sign of [-1, 1] as const) {
      const end = sign < 0 ? span.loEnd : span.hiEnd;
      if (end.kind !== 'raw') continue;
      const at = sign < 0 ? span.lo : span.hi;
      let best: number | null = null;
      let partner: Span | null = null;
      for (const other of spans) {
        if (other === span || Math.abs(dot(span.dir, other.dir)) >= PARALLEL_COS) continue;
        const normal: Vec2 = [-other.dir[1], other.dir[0]];
        const dn = dot(span.dir, normal);
        for (const side of [-1, 1]) {
          const face = along(other.origin, normal, (side * other.depth) / 2);
          const t = dot(sub(face, span.origin), normal) / dn;
          const gap = sign * (t - at);
          const u = dot(sub(along(span.origin, span.dir, t), other.origin), other.dir);
          if (gap > EPS && gap <= NEAR_MISS + EPS && u >= other.lo - tolerance - EPS && u <= other.hi + tolerance + EPS
            && (best === null || gap < sign * (best - at))) { best = t; partner = other; }
        }
      }
      if (best !== null) {
        if (sign < 0) { span.lo = best; span.loEnd = { kind: 'host' }; } else { span.hi = best; span.hiEnd = { kind: 'host' }; }
        partner!.sources.forEach((id) => span.links.add(id));
      }
    }
  }
  const links = new Map<number, Set<string>>();
  for (const span of spans) for (const { candidate } of span.members) links.set(candidate.slot, new Set([...span.sources, ...span.links]));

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
    const fail = (issue: HostIssue) => {
      if (span.members.length) span.members.forEach(({ candidate }) => drop(candidate, issue));
      // B3: a thickened plain wall is retried thin first.
      else if (span.thickeners.size) thinned.push(...span.thickeners);
      else refused.push([...span.sources]);
    };
    const build = (g: typeof geo) => {
      const first = trimOf(g.dir, g.startEnd, span.depth), last = trimOf(g.dir, g.endEnd, span.depth);
      return { first, last, start: along(g.start, g.dir, first.total), length: g.length - first.total - last.total };
    };
    /**
     * Square snap about one attached end: within 3° of square, the wall turns about that end to exactly square; an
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
      placed: [], plain: !span.members.length, sources: span.sources, links: new Set(span.links), thickeners: span.thickeners,
    });
  }

  // §4.3 T ends after the snap and trim: an end extended to another wall's face is put back exactly on it (the snap
  // and trim move it by a few mm), and a raw end that stops inside another wall, or just through it (≤ 0.15 m past its
  // far face), is cut back to its near face. P3-2g-g: plain walls first, so where a plain wall and a host overlap at a
  // corner the plain wall is the one cut back; a plain wall also meets a wall whose end it reaches within half its own
  // thickness (an L corner).
  for (const host of [...hosts.filter((wall) => wall.plain), ...hosts.filter((wall) => !wall.plain)]) {
    const tolerance = host.plain ? host.depth / 2 : 0;
    for (const side of ['start', 'end'] as const) {
      const kind = side === 'start' ? host.startKind : host.endKind;
      if (kind !== 'host' && kind !== 'raw') continue;
      const at = side === 'start' ? 0 : host.length;
      const sign = side === 'start' ? -1 : 1;
      let best: number | null = null;
      let partner: Host | null = null;
      for (const other of hosts) {
        if (other === host || Math.abs(dot(host.dir, other.dir)) >= PARALLEL_COS) continue;
        const normal: Vec2 = [-other.dir[1], other.dir[0]];
        const dn = dot(host.dir, normal);
        const faces = [-1, 1].map((s) => dot(sub(along(other.start, normal, (s * other.depth) / 2), host.start), normal) / dn);
        const near = side === 'start' ? Math.max(...faces) : Math.min(...faces);
        const far = side === 'start' ? Math.min(...faces) : Math.max(...faces);
        const u = dot(sub(along(host.start, host.dir, near), other.start), other.dir);
        if (u < -tolerance - EPS || u > other.length + tolerance + EPS) continue;
        const fits = kind === 'host'
          ? Math.abs(near - at) <= NEAR_MISS + EPS
          : sign * (at - near) > EPS && sign * (at - far) <= NEAR_MISS + EPS;
        if (fits && (best === null || Math.abs(near - at) < Math.abs(best - at))) { best = near; partner = other; }
      }
      if (best === null) continue;
      partner!.sources.forEach((id) => host.links.add(id));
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
  for (const host of hosts) for (const { candidate } of host.members) host.links.forEach((id) => links.get(candidate.slot)?.add(id));
  for (const host of [...hosts]) {
    // R4: a plain wall under 0.5 m with both ends free is a stub.
    const stub = host.plain && host.length < STUB - EPS && host.startKind === 'raw' && host.endKind === 'raw';
    if (host.length >= MIN_WALL - EPS && !stub) continue;
    if (host.plain && host.thickeners.size) thinned.push(...host.thickeners);
    else if (host.plain) discarded.push(...host.sources);
    else host.members.forEach(({ candidate }) => drop(candidate, 'SIZE'));
    hosts.splice(hosts.indexOf(host), 1);
  }

  // §4.5 short walls, §4.6 placement.
  const place = (host: Host, candidate: InteriorCandidate, at: number, width: number): PlacedOpening => {
    const rawSill = candidate.centreY - candidate.height / 2;
    const sillHeight = Math.abs(rawSill) <= 0.01 ? 0 : rawSill;
    // Counted at the end, for kept openings only (`SILLS_CLAMPED`).
    if (candidate.sillClamped) sillClamped.add(candidate);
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
    const pairs = host.placed.map(({ candidate, opening, sourceIndices }) => ({
      candidate,
      opening: { type: opening.type, width: opening.width, height: opening.height, sillHeight: opening.sillHeight ?? 0, offset: opening.offset, wallIndex: 0, swing: 'NONE' as const },
      meta: { ...((sourceIndices ?? (candidate.sourceIndex === undefined ? [] : [candidate.sourceIndex])).length ? { sourceIndices: sourceIndices ?? [candidate.sourceIndex!] } : {}), ...(opening.captureConfidence ? { confidence: opening.captureConfidence } : {}) },
    }));
    const resolved = resolveOpeningOverlaps(pairs, [{ index: 0 }]);
    merged += resolved.merged;
    for (const { pair, byType } of resolved.dropped) if (!isHarmlessCover(pair.opening.type, byType)) drop(pair.candidate, 'COVERED');
    host.placed = resolved.pairs.flatMap(({ candidate, opening, meta }) => {
      if (opening.width < MIN_SIZE - EPS || opening.height < MIN_SIZE - EPS) { drop(candidate, 'FIT'); return []; }
      const height = Math.min(opening.height, ceilingHeight - opening.sillHeight);
      if (height < MIN_SIZE - EPS) { drop(candidate, 'FIT'); return []; }
      return [{ candidate, sourceIndices: meta.sourceIndices, opening: {
        structureId: host.key, type: opening.type, width: opening.width, height, sillHeight: opening.sillHeight, offset: opening.offset, swing: 'NONE' as const,
        ...(meta.confidence ? { captureConfidence: meta.confidence } : {}),
      } }];
    });
  };
  hosts.forEach(sweep);

  // P3-2g-g R6 open plan, on the clipped span after the T passes: only OPENING candidates, which cover ≥ 85 % of it,
  // with no solid piece of 0.45 m or more. Its openings drop as `OPEN_PLAN` and the wall is left out.
  const openPlan: PassOutcome['openPlan'] = [];
  for (const host of [...hosts]) {
    if (host.plain || !host.placed.length || host.members.some(({ candidate }) => candidate.type !== 'OPENING')) continue;
    const intervals = host.placed.map(({ opening }) => [clamp(opening.offset, 0, host.length), clamp(opening.offset + opening.width, 0, host.length)] as const)
      .sort((a, b) => a[0] - b[0]);
    let covered = 0, solid = 0, cursor = 0;
    for (const [from, to] of intervals) {
      solid = Math.max(solid, from - cursor);
      covered += Math.max(0, to - Math.max(from, cursor));
      cursor = Math.max(cursor, to);
    }
    solid = Math.max(solid, host.length - cursor);
    if (covered < OPEN_PLAN_COVER * host.length - EPS || solid >= OPEN_PLAN_SOLID - EPS) continue;
    openPlan.push({ slots: host.members.map(({ candidate }) => candidate.slot), pieces: [...host.sources], linked: [...host.sources, ...host.links] });
    host.members.forEach(({ candidate }) => drop(candidate, 'OPEN_PLAN'));
    hosts.splice(hosts.indexOf(host), 1);
  }

  // §4.7 validation, one host at a time: the largest kept-opening area first, then raw-wall order.
  const area = (host: Host) => host.placed.reduce((sum, { opening }) => sum + opening.width * opening.height, 0);
  const ordered = hosts.filter((host) => !host.plain && host.placed.length).sort((a, b) => area(b) - area(a) || a.order - b.order);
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
    const issue = validateStructures({ floorPolygon: polygon, ceilingHeight, raisedAreas: [], ceilingAreas: [], openings: outer, structures: [...accepted.map((entry) => entry.structure), structure] })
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
    }).filter((issue) => issue.code !== 'STRUCTURE_OPENING_OVERLAP');
    const shifted = new Set<InteriorCandidate>();
    let rejected = false;
    for (let round = 0, issues = issuesNow(); round < 6 && issues.length && !rejected; round++, issues = issuesNow()) {
      const failing = new Map(issues.map((entry) => [entry.openingId, entry.code] as const));
      for (const entry of entries) {
        const structuresNow = entries.map((other) => other.structure);
        let moved = false;
        const overlapsIn = (list: PlacedOpening[]) => list.reduce((count, a, i) => count + list.slice(i + 1).filter((b) => apertureRectanglesOverlap(a.opening, b.opening)).length, 0);
        const overlapsBefore = overlapsIn(entry.host.placed);
        entry.host.placed = entry.host.placed.filter((placed, i) => {
          const code = failing.get(`${entry.structure.id}-${i}`);
          if (!code) return true;
          // JUNCTION: shift up to 0.10 m away from it, then re-run the sweep, the size floor and FIT (§4.7).
          if (code === 'STRUCTURE_OPENING_JUNCTION' && !shifted.has(placed.candidate)) {
            shifted.add(placed.candidate);
            // P3-2g-i R7: the junctions this opening meets (a hanging wall only counts when the opening reaches above its underside).
            const junctions = interiorWallJunctions(entry.structure, structuresNow,
              { top: (placed.opening.sillHeight ?? 0) + placed.opening.height, ceilingHeight });
            if (shiftOut(entry.host, placed, junctions)) { moved = true; return true; }
          }
          // An accepted host's opening that still fails: the candidate host is not kept.
          if (entry.host !== host) { rejected = true; return true; }
          drop(placed.candidate, issueOf(code));
          failedWith.set(placed.candidate, issueOf(code));
          return false;
        });
        if (moved) {
          sweep(entry.host);
          // A shift never creates a conflict between scanned openings of different types: the candidate host is not kept.
          if (overlapsIn(entry.host.placed) > overlapsBefore) rejected = true;
        }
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

  // P3-2g-g A1/R5: plain walls after every host, longest first. Refused, never shifted, when one fails
  // `validateStructures`, meets a kept opening (a new junction) or would exceed `MAX_STRUCTURES`.
  const plainAccepted: { host: Host; structure: RoomStructure }[] = [];
  const hostOpenings = () => accepted.flatMap((entry) => entry.host.placed.map(({ opening }, i) =>
    withDefaults({ ...opening, structureId: entry.structure.id }, `${entry.structure.id}-${i}`)));
  hosts.filter((host) => host.plain).sort((a, b) => b.length - a.length || a.order - b.order).forEach((host, k) => {
    if (accepted.length + plainAccepted.length >= MAX_STRUCTURES) { refused.push([...host.sources]); return; }
    const structure = structureOf(host.start, host.dir, host.length, host.depth, `plain-${k}`);
    const structures = [...accepted, ...plainAccepted].map((entry) => entry.structure).concat(structure);
    const issue = validateStructures({ floorPolygon: polygon, ceilingHeight, raisedAreas: [], ceilingAreas: [], openings: outer, structures })
      .some((candidate) => candidate.structureId === structure.id);
    if (issue || validateStructureOpenings({ ceilingHeight, structures, structureOpenings: hostOpenings() }).some((entry) => entry.code !== 'STRUCTURE_OPENING_OVERLAP')) {
      if (host.thickeners.size) thinned.push(...host.thickeners);
      else refused.push([...host.sources]);
      return;
    }
    plainAccepted.push({ host, structure });
  });

  // §4.7 limits: at most 20 structure openings, by area (the DTO maximum).
  const all = accepted.flatMap(({ host }) => host.placed.map((placed) => ({ host, placed })))
    .sort((a, b) => b.placed.opening.width * b.placed.opening.height - a.placed.opening.width * a.placed.opening.height || a.placed.candidate.slot - b.placed.candidate.slot);
  for (const { host, placed } of all.slice(MAX_STRUCTURE_OPENINGS)) {
    drop(placed.candidate, 'LIMIT');
    host.placed = host.placed.filter((entry) => entry !== placed);
  }
  // Hosts first (their ids `w-0`…), then the plain walls, longest first (R15).
  const kept = [...accepted.filter(({ host }) => host.placed.length), ...plainAccepted];
  const structures: StructureInput[] = [];
  const structureOpenings: StructureOpeningInput[] = [];
  const structureOpeningSources: number[][] = [];
  kept.forEach(({ host, structure }, k) => {
    const id = `w-${k}`;
    structures.push({ ...structure, id });
    for (const { opening, candidate, sourceIndices } of [...host.placed].sort((a, b) => a.opening.offset - b.opening.offset)) {
      structureOpenings.push({ ...opening, id: `so-${structureOpenings.length}`, structureId: id });
      structureOpeningSources.push(sourceIndices ?? (candidate.sourceIndex === undefined ? [] : [candidate.sourceIndex]));
    }
  });
  const sillsClamped = kept.reduce((count, { host }) => count + host.placed.filter(({ candidate }) => sillClamped.has(candidate)).length, 0);
  return {
    result: { structures, structureOpenings, structureOpeningSources, drops, merged, sillsClamped },
    kept: new Set(kept.flatMap(({ host }) => host.placed.map(({ candidate }) => candidate.slot))),
    links, openPlan, refused, discarded, thinned, thickeners,
  };
}

/** P3-2g-g R3: whether every opening one face carries is matched (overlapping by half the narrower) on the other. */
function openingsMatch(a: Span, b: Span): boolean {
  const intervals = (span: Span) => span.members.map(({ candidate, point }) => {
    const t = dot(sub(point, a.origin), a.dir);
    return [t - candidate.width / 2, t + candidate.width / 2] as const;
  });
  const covers = (xs: (readonly [number, number])[], ys: (readonly [number, number])[]) => xs.every(([lo, hi]) =>
    ys.some(([otherLo, otherHi]) => Math.min(hi, otherHi) - Math.max(lo, otherLo) >= 0.5 * Math.min(hi - lo, otherHi - otherLo) - EPS));
  const ia = intervals(a), ib = intervals(b);
  return covers(ia, ib) && covers(ib, ia);
}

/**
 * §6.1 defence re-check (and §6.2's rule): the hosts and their openings against the current outer openings, one host
 * at a time in order. A failing host is left out with its openings; an opening that breaks a rule is left out. Both
 * come back as `INTERIOR_WALL` drops with the §4.7 `hostIssue`. A host left with no opening is removed.
 *
 * P3-2g-g A4, R7: a plain wall (one that came with no structure opening) is kept without openings. It is checked after
 * the hosts; one that now fails (an outer door or window moved into it in the review) is left out and counted in
 * `wallsRemoved`.
 */
export function recheckInteriorWalls(room: {
  floorPolygon: Vec2[];
  ceilingHeight: number;
  openings: CaptureRoomInput['openings'];
  structures: readonly StructureInput[];
  structureOpenings: readonly StructureOpeningInput[];
}): { structures: StructureInput[]; structureOpenings: StructureOpeningInput[]; dropped: DroppedOpening[]; wallsRemoved: number } {
  const polygon = room.floorPolygon.map(([x, z]): Vec2 => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000]);
  const outer = outerWithIds(room.openings);
  const dropped: DroppedOpening[] = [];
  const dropAll = (list: readonly StructureOpeningInput[], issue: HostIssue) =>
    list.forEach((opening) => dropped.push({ type: opening.type, width: opening.width, reason: 'INTERIOR_WALL', hostIssue: issue }));
  const isHost = (structure: StructureInput) => room.structureOpenings.some((opening) => opening.structureId === structure.id);
  // The ceiling may have been lowered in the review: an opening is clamped to it (as in §4.6), and drops as FIT only
  // when it would be under 0.3 m.
  const clamped = room.structureOpenings.flatMap((opening) => {
    const height = Math.min(opening.height, room.ceilingHeight - (opening.sillHeight ?? 0));
    if (height < MIN_SIZE - EPS) { dropAll([opening], 'FIT'); return []; }
    return [height < opening.height ? { ...opening, height } : opening];
  });
  const kept: StructureInput[] = [];
  let wallsRemoved = 0;
  for (const structure of [...room.structures.filter(isHost), ...room.structures.filter((structure) => !isHost(structure))]) {
    const own = clamped.filter((opening) => opening.structureId === structure.id);
    const issue = validateStructures({ floorPolygon: polygon, ceilingHeight: room.ceilingHeight, raisedAreas: [], ceilingAreas: [], openings: outer, structures: [...kept, structure] as RoomStructure[] })
      .find((candidate) => candidate.structureId === structure.id || (!candidate.structureId && kept.length >= MAX_STRUCTURES));
    if (!issue) kept.push(structure);
    else if (isHost(structure)) dropAll(own, issueOf(issue.code));
    else wallsRemoved++;
  }
  let structureOpenings = clamped.filter((opening) => kept.some((structure) => structure.id === opening.structureId));
  const issues = validateStructureOpenings({
    ceilingHeight: room.ceilingHeight, structures: kept as RoomStructure[],
    structureOpenings: structureOpenings.map((opening, i) => withDefaults(opening, `check-${i}`)),
  });
  const failing = new Map(issues.map((issue) => [issue.openingId, issue.code] as const));
  structureOpenings = structureOpenings.filter((opening, i) => {
    const code = failing.get(`check-${i}`);
    if (code) dropAll([opening], issueOf(code));
    return !code;
  });
  return {
    // The scan order is kept; a host left with no opening is removed (it is not retried as a plain wall, R5).
    structures: room.structures.filter((structure) => kept.includes(structure)
      && (!isHost(structure) || structureOpenings.some((opening) => opening.structureId === structure.id))),
    structureOpenings,
    dropped,
    wallsRemoved,
  };
}

/** §6.4: the openings removed when the API refused the interior walls, as `INTERIOR_WALL` / `API` drops. */
export function apiDrops(structureOpenings: readonly StructureOpeningInput[]): DroppedOpening[] {
  return structureOpenings.map((opening) => ({ type: opening.type, width: opening.width, reason: 'INTERIOR_WALL', hostIssue: 'API' }));
}
