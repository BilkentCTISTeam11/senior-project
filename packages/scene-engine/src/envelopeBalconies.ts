import { effectiveOpeningKind, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { isGardenSpace } from './outdoorSpaces';
import { hasFootprint, isOutdoorSpace, roomInfo } from './homeShell';
import {
  ENVELOPE_BALCONY_SLAB,
  ENVELOPE_CANTILEVER_MAX,
  ENVELOPE_GUARD_HEIGHT,
  type BalconyEdge,
  type BalconyGuard,
  type BalconyKind,
  type BalconyModel,
  type BalconyOptions,
  type BalconySupport,
  type Envelope,
  type EnvelopeLevel,
  type EnvelopeNote,
  type FacadeOpening,
  type FacadeSegment,
} from './envelopeTypes';
import { along, boundaryIntervals, edgesOf, finite, rightNormal, subtractIntervals, type Edge } from './envelopeGeometry';
import { intersectMulti, multiArea } from './offsetRing';
import { minAreaRect } from './polygon';

/** A balcony edge within this (m) of the building (plus the wall thickness) stands against it: a door opens onto it, no guard. */
const ATTACH_NEAR = 0.15;
/** Scan windows covering this share of an edge glaze it (cam balkon); the threshold is a guess to be tuned on the owner's balconies. */
const GLAZED_SHARE = 0.6;
/** An outdoor polygon this much inside the closed outline of its level is a recess (loggia); a guess, like the glazed share. */
const LOGGIA_SHARE = 0.7;
/** A slab within this of the ground is paved terrace (ON_GROUND). */
const GROUND_NEAR = 0.3;
/** A slab within this of a lower level's cap top is that terrace (ON_TERRACE). */
const TERRACE_NEAR = 0.15;
/** At least this share of the balcony must lie over the lower cap region to be that terrace. */
const TERRACE_SHARE = 0.5;
/** Above this a floor is above the ground (m). */
const GROUND_STEP = 0.5;

/** The total length of the merged intervals. */
function mergedLength(iv: readonly [number, number][]): number {
  const s = [...iv].sort((a, b) => a[0] - b[0]);
  let total = 0, end = -Infinity;
  for (const [a, b] of s) {
    const lo = Math.max(a, end);
    if (b > lo) total += b - lo;
    end = Math.max(end, b);
  }
  return total;
}

/** Windows of the scan that glaze an edge: WINDOW type or fixed / folding glazing, as intervals along the wall. */
function glazingOn(space: DollhouseSpace, wallIndex: number, len: number): [number, number][] {
  const out: [number, number][] = [];
  for (const o of space.room.openings as readonly RoomOpening[]) {
    if (o.wallIndex !== wallIndex || !finite(o.offset) || !finite(o.width)) continue;
    const kind = effectiveOpeningKind(o);
    if (!(o.type === 'WINDOW' || kind === 'FIXED_GLAZING' || kind === 'FOLDING_GLAZING')) continue;
    const a = Math.max(0, o.offset), b = Math.min(len, o.offset + o.width);
    if (b > a) out.push([a, b]);
  }
  return out;
}

interface Piece {
  a: Vec2;
  b: Vec2;
  n: Vec2;
}

/** The segments of the level that balcony edge pieces lie against (`sign` -1: the building face the balcony meets; +1: the face the mouth continues). */
function segmentsFor(env: Envelope, levelId: string, pieces: readonly Piece[], sign: 1 | -1, reach: number): string[] {
  const ids = new Set<string>();
  for (const seg of env.segments) {
    if (seg.levelId !== levelId) continue;
    const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
    for (const p of pieces) {
      if (sign * (seg.normal[0] * p.n[0] + seg.normal[1] * p.n[1]) < 0.9) continue;
      const mid: Vec2 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
      if (Math.abs(dx * (mid[1] - seg.a[1]) - dz * (mid[0] - seg.a[0])) > reach) continue;
      const ua = dx * (p.a[0] - seg.a[0]) + dz * (p.a[1] - seg.a[1]);
      const ub = dx * (p.b[0] - seg.a[0]) + dz * (p.b[1] - seg.a[1]);
      if (Math.min(seg.length, Math.max(ua, ub)) - Math.max(0, Math.min(ua, ub)) >= 0.05) ids.add(seg.id);
    }
  }
  return [...ids].sort();
}

/**
 * P3-9 S1: the balconies, terraces and loggias of the home (OUTDOOR spaces: `kind` or `roomType` OUTDOOR), plus one guard-only item for every
 * door on an upper storey that opens onto no scanned outdoor space.
 *
 * - Edges: each edge of the slab polygon (counter-clockwise, the scan's floor) is `attached` when it runs along the building (within 0.15 m
 *   plus the wall thickness of the closed outer face; for a loggia: along a room wall) and carries free runs elsewhere; an edge is `glazed`
 *   when scan windows cover at least 60 % of it.
 * - Support: `ON_GROUND` (slab within 0.30 m of the ground), `ON_TERRACE` (slab within 0.15 m of a lower level's cap top, at least half over
 *   its cap region: the balcony IS that roof: kind `TERRACE`, no slab, no guard), else `CANTILEVER`, whose depth over 1.50 m gets the note
 *   `CANTILEVER_DEPTH` (PAİY 41, a note never an error) and every cantilever the note `STRUCTURAL_ENGINEER`.
 * - Kind: `GLAZED` (a free edge glazed: glass slot from the slab to the ceiling height, a roof slab), `LOGGIA` (at least 70 % inside the
 *   level's closed outline: a recess, guard on the mouth), else `OPEN`. The guard (1.10 m, PAİY 38) stands on the free runs that are not glazed.
 * - The unscanned balcony (S1b): a door of an upper storey with no outdoor space beyond it is ASKED about (`Envelope.undecidedDoors`); only a
 *   door the user answered `BALCONY` gets a `FRENCH_GUARD` across the opening, the note `BALCONY_NOT_SCANNED` and the hint
 *   `BALCONY_NOT_SCANNED` ("Balkonu tara"); no slab is invented, and an unanswered door gets nothing.
 * Pure and deterministic; never throws (a degraded outdoor space is left out).
 */
export function balconies(input: DollhouseInput, env: Envelope, o: BalconyOptions = {}): BalconyModel[] {
  const out: BalconyModel[] = [];
  const t = env.thickness.value;
  const floorAbove = Math.max(0, o.floorAboveGround ?? env.floorAboveGround);
  const lowest = Math.min(...env.levels.flatMap((l) => l.rooms.map((r) => r.y0)));
  const groundY = (finite(lowest) ? lowest : 0) - floorAbove;
  const guardStyle = o.guardStyle ?? 'SOLID';

  for (const s of input.spaces) {
    // P3-2m: a garden is a yard piece on the ground, never a balcony, terrace slab or loggia.
    if (!isOutdoorSpace(s) || isGardenSpace(s) || !s.placed || s.room.invalid) continue;
    try {
      const m = outdoorModel(s, input, env, groundY, t, guardStyle);
      if (m) out.push(m);
    } catch {
      /* a degraded outdoor space is left out */
    }
  }

  for (const seg of env.segments) {
    for (const op of seg.openings) {
      const floorY = op.y0 - op.sill;
      // S1b: a guard only where the user said BALCONY; an unanswered or other door never gets one (the engine invents nothing)
      if (op.answer !== 'BALCONY' || op.type !== 'DOOR' || op.opensOnto !== null || op.kind === 'ENTRANCE' || op.kind === 'PASSAGE') continue;
      if (!(floorY - groundY > GROUND_STEP)) continue;
      out.push(frenchGuard(seg, op, floorY));
    }
  }
  return out;
}

function outdoorModel(s: DollhouseSpace, input: DollhouseInput, env: Envelope, groundY: number, t: number, guardStyle: 'SOLID' | 'RAILING'): BalconyModel | null {
  const lvl = input.levels.find((l) => l.id === s.levelId);
  if (!lvl || !finite(lvl.elevation)) return null;
  const info = roomInfo(s, lvl.elevation);
  if (!hasFootprint(info) || !info.poly.every((p) => finite(p[0]) && finite(p[1])) || !(s.room.ceilingHeight > 0)) return null;
  const poly = info.poly;
  const area = Math.abs(multiArea([[poly]]));
  const level: EnvelopeLevel | undefined = env.levels.find((l) => l.levelId === s.levelId);
  const slabY = info.y0;
  const notes: EnvelopeNote[] = [];

  // support
  let overTerrace = false;
  for (const lower of env.levels) {
    if (!(lower.floorY < slabY - 0.05) || Math.abs(lower.capTopY - slabY) > TERRACE_NEAR) continue;
    try {
      if (multiArea(intersectMulti([[poly]], lower.capRegion)) / area >= TERRACE_SHARE) overTerrace = true;
    } catch {
      /* not a terrace */
    }
  }
  const baseSupport: BalconySupport = slabY - groundY <= GROUND_NEAR ? 'ON_GROUND' : overTerrace ? 'ON_TERRACE' : 'CANTILEVER';

  // loggia: a recess inside the closed outline of its own level
  let insideShare = 0;
  if (level) {
    try {
      insideShare = multiArea(intersectMulti([[poly]], level.outer)) / area;
    } catch {
      insideShare = 0;
    }
  }
  const loggia = baseSupport !== 'ON_TERRACE' && insideShare >= LOGGIA_SHARE;
  // a recess is carried by the building's own floor, never a cantilever
  const support: BalconySupport = loggia && baseSupport === 'CANTILEVER' ? 'IN_BUILDING' : baseSupport;

  // edges: against the building (balcony: the closed outer face; loggia: the room walls) or free
  const against: readonly Edge[] = level ? (loggia ? level.rooms.flatMap((r) => r.poly.map((p, i) => [p, r.poly[(i + 1) % r.poly.length]!] as Edge)) : edgesOf(level.outer)) : [];
  const tol = loggia ? ATTACH_NEAR : ATTACH_NEAR + t;
  const edges: BalconyEdge[] = [];
  const attachedPieces: Piece[] = [];
  const mouthPieces: Piece[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!, b = poly[(i + 1) % n]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(len > 1e-6)) continue;
    const normal = rightNormal(a, b);
    const iv = boundaryIntervals(a, b, against, tol);
    const free = subtractIntervals([[0, len]], iv);
    const glazed = mergedLength(glazingOn(s, i, len)) / len >= GLAZED_SHARE;
    edges.push({ a: [a[0], a[1]], b: [b[0], b[1]], normal, attached: mergedLength(iv) >= len * 0.5, glazed, free: free.map(([x, y]) => [x, y] as [number, number]) });
    for (const [x, y] of iv) attachedPieces.push({ a: along(a, b, x), b: along(a, b, y), n: normal });
    for (const [x, y] of free) mouthPieces.push({ a: along(a, b, x), b: along(a, b, y), n: normal });
  }
  const glazedKind = support !== 'ON_TERRACE' && edges.some((e) => !e.attached && e.glazed);
  const kind: BalconyKind = support === 'ON_TERRACE' ? 'TERRACE' : glazedKind ? 'GLAZED' : loggia ? 'LOGGIA' : 'OPEN';

  // depth: away from the building (the longest attached edge), for a loggia into the recess (the longest free edge), else the short side;
  // the reference edge's outward normal points toward the building (attached) or out of the mouth (loggia): the extent runs the other way
  const ref = loggia ? edges.filter((e) => !e.attached) : edges.filter((e) => e.attached);
  const elen = (e: BalconyEdge) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
  const longest = ref.reduce<BalconyEdge | null>((best, e) => (!best || elen(e) > elen(best) ? e : best), null);
  const depth = Math.max(0, longest ? Math.max(...poly.map((p) => -((p[0] - longest.a[0]) * longest.normal[0] + (p[1] - longest.a[1]) * longest.normal[1]))) : minAreaRect(poly).width);

  if (support === 'CANTILEVER') {
    if (depth > ENVELOPE_CANTILEVER_MAX) notes.push({ code: 'CANTILEVER_DEPTH', levelId: s.levelId, spaceId: s.id, value: depth });
    notes.push({ code: 'STRUCTURAL_ENGINEER', levelId: s.levelId, spaceId: s.id });
  }

  // guard on the free runs that are not glazed, with the floor on the right (reverse travel of the counter-clockwise polygon)
  let guard: BalconyGuard | null = null;
  if (kind !== 'TERRACE' && support !== 'ON_GROUND') {
    const runs: Vec2[][] = [];
    for (const e of edges) {
      if (e.glazed && kind === 'GLAZED') continue;
      for (const [x, y] of e.free) if (y - x >= 0.05) runs.push([along(e.a, e.b, y), along(e.a, e.b, x)]);
    }
    guard = runs.length > 0 ? { style: guardStyle, height: ENVELOPE_GUARD_HEIGHT, runs } : null;
  }

  const segmentIds = level
    ? [...new Set(loggia ? segmentsFor(env, s.levelId, mouthPieces, 1, t + ATTACH_NEAR + 0.05) : segmentsFor(env, s.levelId, attachedPieces, -1, tol + 0.05))].sort()
    : [];

  return {
    id: s.id,
    spaceId: s.id,
    levelId: s.levelId,
    kind,
    support,
    slab: kind === 'TERRACE' ? null : poly.map((p) => [p[0], p[1]] as Vec2),
    slabY,
    slabThickness: ENVELOPE_BALCONY_SLAB,
    depth,
    edges,
    segmentIds,
    guard,
    glazedHeight: kind === 'GLAZED' ? s.room.ceilingHeight : null,
    hint: null,
    french: null,
    notes,
  };
}

/** A French-balcony guard across a door opening: the run goes along the outer face with the room on its right; a railing, never a solid wall. */
function frenchGuard(seg: FacadeSegment, op: FacadeOpening, floorY: number): BalconyModel {
  const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
  const at = (u: number): Vec2 => [seg.a[0] + dx * u, seg.a[1] + dz * u];
  const a = at(op.u0), b = at(op.u1);
  return {
    id: op.id,
    spaceId: op.spaceId,
    levelId: seg.levelId,
    kind: 'FRENCH_GUARD',
    support: null,
    slab: null,
    slabY: floorY,
    slabThickness: 0,
    depth: 0,
    edges: [],
    segmentIds: [seg.id],
    guard: { style: 'RAILING', height: ENVELOPE_GUARD_HEIGHT, runs: [[b, a]] },
    glazedHeight: null,
    hint: 'BALCONY_NOT_SCANNED',
    french: { segmentId: seg.id, openingId: op.id, a, b, normal: seg.normal },
    notes: [{ code: 'BALCONY_NOT_SCANNED', levelId: seg.levelId, segmentId: seg.id, spaceId: op.spaceId, openingId: op.openingId }],
  };
}
