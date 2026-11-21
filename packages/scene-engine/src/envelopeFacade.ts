import { effectiveOpeningKind, type OpeningKind, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { isGardenSpace } from './outdoorSpaces';
import { hasFootprint, isOutdoorSpace, roomInfo, SHELL_CAP_THICKNESS, TALL_MARGIN } from './homeShell';
import {
  ENVELOPE_OPENING_MIN,
  ENVELOPE_SEGMENT_TOLERANCE,
  ENVELOPE_SILL_GUARD,
  type Envelope,
  type EnvelopeEntrance,
  type EnvelopeLevel,
  type EnvelopeNote,
  type EnvelopeNoteCode,
  type EnvelopeOptions,
  type EnvelopeRoom,
  type FacadeOpening,
  type FacadeOpeningKind,
  type FacadeProfilePart,
  type FacadeSegment,
  type UndecidedDoor,
} from './envelopeTypes';
import { boundaryIntervals, coveredRanges, edgesOf, finite, pointInMulti, rightNormal, type Edge } from './envelopeGeometry';
import { envelopeLevels, resolveWallThickness } from './envelopeLevels';
import { simplifyRing } from './offsetRing';

export interface FacadeOptions extends EnvelopeOptions {
  /** Every level of the envelope (the facade of a level looks at the one above and below it); default only the level itself. */
  levels?: readonly EnvelopeLevel[];
  /** The facade segments of the level below, bottom-up (`buildEnvelope` passes them): an upper skin starts where the storey below ends. */
  belowSegments?: readonly FacadeSegment[];
}

/** An exterior wall piece / opening piece is matched to a segment within this (m) at its middle and ends. */
const MATCH_MID = 0.04;
const MATCH_END = 0.06;
/** Query tolerance of the boundary test: two rooms 1 mm out of line still make one boundary. */
const BOUNDARY_TOL = 3e-3;
/** A door whose outer face is this close (m) to a scanned outdoor space opens onto it. */
const OUTDOOR_NEAR = 0.15;
/** A terrace of the level below counts for a door when its cap top is within this of the door's floor (m). */
const TERRACE_REACH = 0.5;
/** Above this a floor is above the ground (m): a sill guard is a note there. */
const GROUND_STEP = 0.5;

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Compass label of an outward normal: plan azimuth (0 = -z, 90 = +x, clockwise) plus the north angle (counter-clockwise from -z, radians). A label only. */
function compassOf(n: Vec2, north: number | null | undefined): string | null {
  if (typeof north !== 'number' || !finite(north)) return null;
  const az = (Math.atan2(n[0], -n[1]) * 180) / Math.PI + (north * 180) / Math.PI;
  const a = ((az % 360) + 360) % 360;
  return COMPASS[Math.round(a / 45) % 8]!;
}

const KIND_OF: Readonly<Record<OpeningKind, FacadeOpeningKind>> = {
  DOOR: 'DOOR',
  SLIDING_DOOR: 'SLIDING',
  WINDOW: 'WINDOW',
  FIXED_GLAZING: 'FIXED',
  FOLDING_GLAZING: 'FOLDING',
  PASSAGE: 'PASSAGE',
};

// ───────────────────────────── exterior wall pieces ─────────────────────────────

interface WallRef {
  room: EnvelopeRoom;
  index: number;
  /** Unit direction of the wall, its outward normal and its length (inner face). */
  u: Vec2;
  out: Vec2;
  len: number;
  /** The wall's start vertex on the inner face. */
  h0: Vec2;
  /** The parts `[s0, s1]` (metres from the wall start) of the wall whose outer face lies on the level's closed outline. */
  intervals: [number, number][];
}

/** The point of the OUTER face of a wall at `s` metres from its start. */
const faceAt = (w: WallRef, s: number, t: number): Vec2 => [w.h0[0] + w.u[0] * s + w.out[0] * t, w.h0[1] + w.u[1] * s + w.out[1] * t];

function exteriorWalls(lv: EnvelopeLevel, edges: readonly Edge[]): WallRef[] {
  const out: WallRef[] = [];
  const ext = 0.5;
  for (const room of lv.rooms) {
    const n = room.poly.length;
    for (let i = 0; i < n; i++) {
      const h0 = room.poly[i]!, h1 = room.poly[(i + 1) % n]!;
      const len = Math.hypot(h1[0] - h0[0], h1[1] - h0[1]);
      if (!(len > 1e-6)) continue;
      const u: Vec2 = [(h1[0] - h0[0]) / len, (h1[1] - h0[1]) / len];
      const o: Vec2 = [u[1], -u[0]];
      const w: WallRef = { room, index: i, u, out: o, len, h0, intervals: [] };
      const a = faceAt(w, -ext, lv.thickness), b = faceAt(w, len + ext, lv.thickness);
      for (const [q0, q1] of boundaryIntervals(a, b, edges, BOUNDARY_TOL)) {
        const s0 = Math.max(0, q0 - ext), s1 = Math.min(len, q1 - ext);
        if (s1 - s0 > 1e-3) w.intervals.push([s0, s1]);
      }
      if (w.intervals.length > 0) out.push(w);
    }
  }
  return out;
}

interface Hit {
  seg: FacadeSegment;
  /** Range on the segment, metres from `a`. */
  u0: number;
  u1: number;
  /** The coordinates of the piece's two ends on this segment (before clipping). */
  ua: number;
  ub: number;
}

/** The segments a straight piece `pa`-`pb` of the outer face lies on (normally one; a piece across two collinear-ish segments is split), with its range on each. */
function matchSegments(pa: Vec2, pb: Vec2, out: Vec2, segs: readonly FacadeSegment[], minLen: number): Hit[] {
  const hits: Hit[] = [];
  const mid: Vec2 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
  for (const seg of segs) {
    if (seg.normal[0] * out[0] + seg.normal[1] * out[1] < 0.95) continue;
    const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
    const dist = (p: Vec2) => Math.abs(dx * (p[1] - seg.a[1]) - dz * (p[0] - seg.a[0]));
    if (dist(mid) > MATCH_MID || dist(pa) > MATCH_END || dist(pb) > MATCH_END) continue;
    const ua = dx * (pa[0] - seg.a[0]) + dz * (pa[1] - seg.a[1]);
    const ub = dx * (pb[0] - seg.a[0]) + dz * (pb[1] - seg.a[1]);
    const u0 = Math.max(0, Math.min(ua, ub)), u1 = Math.min(seg.length, Math.max(ua, ub));
    if (u1 - u0 >= minLen) hits.push({ seg, u0, u1, ua, ub });
  }
  return hits;
}

// ───────────────────────────── context ─────────────────────────────

interface Ctx {
  lv: EnvelopeLevel;
  levels: readonly EnvelopeLevel[];
  walls: WallRef[];
  groundY: number;
  outdoors: Vec2[][];
  spaces: Map<string, DollhouseSpace>;
  order: Map<string, number>;
  below: EnvelopeLevel | undefined;
}

function contextOf(lv: EnvelopeLevel, input: Pick<DollhouseInput, 'levels' | 'spaces'>, o: FacadeOptions): Ctx {
  const levels = o.levels && o.levels.length > 0 ? o.levels : [lv];
  const lowestFloor = Math.min(...levels.flatMap((l) => l.rooms.map((r) => r.y0)), ...lv.rooms.map((r) => r.y0));
  const groundY = (finite(lowestFloor) ? lowestFloor : 0) - Math.max(0, o.floorAboveGround ?? 0);
  const elevation = input.levels.find((l) => l.id === lv.levelId)?.elevation;
  const outdoors: Vec2[][] = [];
  if (elevation !== undefined && finite(elevation)) {
    for (const s of input.spaces) {
      // P3-2m: a garden is not a balcony: a door next to it stays a plain door (no BALCONY_DOOR).
      if (s.levelId !== lv.levelId || !isOutdoorSpace(s) || isGardenSpace(s) || !s.placed || s.room.invalid) continue;
      try {
        const info = roomInfo(s, elevation);
        if (hasFootprint(info) && info.poly.every((p) => finite(p[0]) && finite(p[1]))) outdoors.push(info.poly);
      } catch {
        /* a degraded outdoor space is left out */
      }
    }
  }
  return {
    lv,
    levels,
    walls: exteriorWalls(lv, edgesOf(lv.outer)),
    groundY,
    outdoors,
    spaces: new Map(input.spaces.map((s) => [s.id, s])),
    order: new Map(input.spaces.map((s, i) => [s.id, i])),
    below: lv.belowLevelId ? levels.find((l) => l.levelId === lv.belowLevelId) : undefined,
  };
}

/** Distance between the segment `a`-`b` and a polygon (0 when they meet). */
function segmentPolygonDistance(a: Vec2, b: Vec2, poly: readonly Vec2[]): number {
  const cross = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const dPoint = (p: Vec2, c: Vec2, d: Vec2) => {
    const dx = d[0] - c[0], dz = d[1] - c[1], l2 = dx * dx + dz * dz;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - c[0]) * dx + (p[1] - c[1]) * dz) / l2));
    return Math.hypot(p[0] - (c[0] + k * dx), p[1] - (c[1] + k * dz));
  };
  if (pointInMulti(a, [[poly as Vec2[]]]) || pointInMulti(b, [[poly as Vec2[]]])) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i]!, d = poly[(i + 1) % poly.length]!;
    if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
    best = Math.min(best, dPoint(a, c, d), dPoint(b, c, d), dPoint(c, a, b), dPoint(d, a, b));
  }
  return best;
}

// ───────────────────────────── opening pieces ─────────────────────────────

interface Piece {
  spaceId: string;
  wallIndex: number;
  openingId: string;
  part: number;
  type: 'WINDOW' | 'DOOR' | 'OPENING';
  kind: FacadeOpeningKind;
  pa: Vec2;
  pb: Vec2;
  out: Vec2;
  sill: number;
  head: number;
  y0: number;
  y1: number;
  confidence: FacadeOpening['confidence'];
  notes: EnvelopeNoteCode[];
  opensOnto: FacadeOpening['opensOnto'];
  clipped: boolean;
}

function openingPieces(ctx: Ctx): Piece[] {
  const pieces: Piece[] = [];
  const t = ctx.lv.thickness;
  for (const w of ctx.walls) {
    const space = ctx.spaces.get(w.room.spaceId);
    if (!space) continue;
    for (const o of space.room.openings as readonly RoomOpening[]) {
      if (o.wallIndex !== w.index || !finite(o.offset) || !finite(o.width) || !finite(o.height) || !finite(o.sillHeight)) continue;
      const s0 = Math.max(0, o.offset), s1 = Math.min(w.len, o.offset + o.width);
      const yLo = w.room.y0 + Math.max(0, o.sillHeight);
      const yHi = Math.min(w.room.y0 + o.sillHeight + o.height, w.room.top);
      if (!(s1 - s0 > ENVELOPE_OPENING_MIN) || !(yHi - yLo > ENVELOPE_OPENING_MIN)) continue;
      const spans: [number, number][] = [];
      for (const [i0, i1] of w.intervals) {
        const lo = Math.max(s0, i0), hi = Math.min(s1, i1);
        if (hi - lo >= ENVELOPE_OPENING_MIN) spans.push([lo, hi]);
      }
      if (spans.length === 0) continue;
      const covered = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
      const clipped = covered < s1 - s0 - 1e-3;
      const kind = KIND_OF[effectiveOpeningKind(o)];
      spans.forEach(([a, b], part) => {
        const pa = faceAt(w, a, t), pb = faceAt(w, b, t);
        let opensOnto: FacadeOpening['opensOnto'] = null;
        let outKind = kind;
        if (o.type === 'DOOR') {
          if (ctx.outdoors.some((poly) => segmentPolygonDistance(pa, pb, poly) <= OUTDOOR_NEAR)) opensOnto = 'OUTDOOR';
          else if (ctx.below) {
            const mid: Vec2 = [(pa[0] + pb[0]) / 2 + w.out[0] * OUTDOOR_NEAR, (pa[1] + pb[1]) / 2 + w.out[1] * OUTDOOR_NEAR];
            if (pointInMulti(mid, ctx.below.capRegion) && Math.abs(ctx.below.capTopY - w.room.y0) <= TERRACE_REACH) opensOnto = 'TERRACE';
          }
          if (opensOnto && outKind === 'DOOR') outKind = 'BALCONY_DOOR';
        }
        const notes: EnvelopeNoteCode[] = [];
        const aboveGround = w.room.y0 - ctx.groundY > GROUND_STEP;
        if ((o.type === 'WINDOW' || o.type === 'DOOR') && opensOnto === null && o.sillHeight < ENVELOPE_SILL_GUARD && aboveGround) notes.push('NEEDS_GUARD');
        pieces.push({
          spaceId: w.room.spaceId,
          wallIndex: w.index,
          openingId: o.id,
          part,
          type: o.type,
          kind: outKind,
          pa,
          pb,
          out: w.out,
          sill: Math.max(0, o.sillHeight),
          head: yHi - w.room.y0,
          y0: yLo,
          y1: yHi,
          confidence: o.captureConfidence ?? null,
          notes,
          opensOnto,
          clipped,
        });
      });
    }
  }
  return pieces;
}

/** The openings of one segment, overlaps resolved (the first wins); the losers and the clipped ones come back as notes. */
function resolveOnSegment(seg: FacadeSegment, pieces: readonly Piece[]): { openings: FacadeOpening[]; notes: EnvelopeNote[] } {
  const kept: FacadeOpening[] = [];
  const notes: EnvelopeNote[] = [];
  for (const p of pieces) {
    for (const h of matchSegments(p.pa, p.pb, p.out, [seg], ENVELOPE_OPENING_MIN)) {
      const o: FacadeOpening = {
        id: `${p.spaceId}:${p.openingId}:${p.part}`,
        openingId: p.openingId,
        spaceId: p.spaceId,
        wallIndex: p.wallIndex,
        part: p.part,
        kind: p.kind,
        type: p.type,
        u0: h.u0,
        u1: h.u1,
        sill: p.sill,
        head: p.head,
        y0: p.y0,
        y1: p.y1,
        confidence: p.confidence,
        notes: [...p.notes],
        opensOnto: p.opensOnto,
      };
      const clash = kept.find((k) => Math.min(k.u1, o.u1) - Math.max(k.u0, o.u0) > 1e-6 && Math.min(k.y1, o.y1) - Math.max(k.y0, o.y0) > 1e-6);
      if (clash) {
        notes.push({ code: 'FACADE_OPENING_OVERLAP', levelId: seg.levelId, segmentId: seg.id, spaceId: o.spaceId, openingId: o.openingId });
        continue;
      }
      kept.push(o);
      if (p.clipped) notes.push({ code: 'FACADE_OPENING_CLIPPED', levelId: seg.levelId, segmentId: seg.id, spaceId: o.spaceId, openingId: o.openingId });
    }
  }
  return { openings: kept.sort((a, b) => a.u0 - b.u0 || a.y0 - b.y0), notes };
}

/**
 * P3-9 S1: the room openings that lie on a facade segment, mapped onto it: `u0..u1` along the segment (the outer face, the opening projected
 * out by the wall thickness), the scanned `sill` and `head` carried through, `y0` / `y1` in the home frame. Only WINDOW, DOOR and OPENING (a
 * passage is kept as a void) openings of walls whose outer face lies on the closed outline appear; an opening that straddles two boundary
 * intervals is split (parts 0, 1, ...), one that is partly inside is clipped (`FACADE_OPENING_CLIPPED` on the segment); overlapping apertures:
 * the first (input order) wins. `input` is the home input of the envelope (the spaces carry the openings); `o.levels` lets a door be
 * recognised as a balcony door and the ground be found.
 */
export function facadeOpenings(seg: FacadeSegment, input: Pick<DollhouseInput, 'levels' | 'spaces'>, lv: EnvelopeLevel, o: FacadeOptions = {}): FacadeOpening[] {
  try {
    return resolveOnSegment(seg, openingPieces(contextOf(lv, input, o))).openings;
  } catch {
    return [];
  }
}

// ───────────────────────────── segments ─────────────────────────────

interface Flush {
  u0: number;
  u1: number;
  part: FacadeProfilePart;
}

/** Where the segments of the level below lie flush on this segment's line: the range of each of their profile parts on this segment. */
function flushParts(a: Vec2, b: Vec2, length: number, normal: Vec2, others: readonly FacadeSegment[]): Flush[] {
  const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
  const out: Flush[] = [];
  for (const s of others) {
    if (s.normal[0] * normal[0] + s.normal[1] * normal[1] < 0.99) continue;
    const dist = (p: Vec2) => Math.abs(dx * (p[1] - a[1]) - dz * (p[0] - a[0]));
    if (dist(s.a) > 0.08 || dist(s.b) > 0.08) continue;
    const sx = (s.b[0] - s.a[0]) / s.length, sz = (s.b[1] - s.a[1]) / s.length;
    for (const part of s.profile) {
      const pa: Vec2 = [s.a[0] + sx * part.u0, s.a[1] + sz * part.u0];
      const pb: Vec2 = [s.a[0] + sx * part.u1, s.a[1] + sz * part.u1];
      const ua = dx * (pa[0] - a[0]) + dz * (pa[1] - a[1]);
      const ub = dx * (pb[0] - a[0]) + dz * (pb[1] - a[1]);
      const u0 = Math.max(0, Math.min(ua, ub)), u1 = Math.min(length, Math.max(ua, ub));
      if (u1 - u0 > 1e-4) out.push({ u0, u1, part });
    }
  }
  return out;
}

/**
 * P3-9 S1: the facade segments of one level: the edges of its closed outer outline after Douglas-Peucker simplification at 0.02 m (each
 * segment lies within 2 cm of the true outer face; the ring is the simplified boundary, so the segments' lengths add up to its perimeter).
 * Each segment carries its outward normal, the room walls standing on it (`sources`), the vertical extent of its skin (`profile`), a compass
 * label from the north angle (a label only) and its openings. Pure; never throws (a failing step leaves that part out). `o.levels` (all the
 * envelope's levels) lets the skin stop where the storey above stands over the edge; without it the top is the level's cap top.
 */
export function facadeSegments(lv: EnvelopeLevel, input: DollhouseInput, o: FacadeOptions = {}): FacadeSegment[] {
  const out: FacadeSegment[] = [];
  let ctx: Ctx;
  try {
    ctx = contextOf(lv, input, o);
  } catch {
    return out;
  }
  const above = lv.aboveLevelId ? ctx.levels.find((l) => l.levelId === lv.aboveLevelId) : undefined;
  const t = lv.thickness;
  let pieces: Piece[] = [];
  try {
    pieces = openingPieces(ctx);
  } catch {
    pieces = [];
  }
  const roomOf = new Map(lv.rooms.map((r) => [r.spaceId, r]));

  lv.outer.forEach((poly, pi) => {
    poly.forEach((ringRaw, ri) => {
      const ring = simplifyRing(ringRaw, ENVELOPE_SEGMENT_TOLERANCE, 3);
      const n = ring.length;
      const segs: FacadeSegment[] = [];
      for (let ei = 0; ei < n; ei++) {
        const a = ring[ei]!, b = ring[(ei + 1) % n]!;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!(length > 1e-6)) continue;
        const normal = rightNormal(a, b);
        segs.push({
          id: `${lv.levelId}/${pi}.${ri}.${ei}`,
          levelId: lv.levelId,
          polygon: pi,
          ring: ri,
          edge: ei,
          a: [a[0], a[1]],
          b: [b[0], b[1]],
          length,
          normal,
          y0: lv.baseY,
          y1: lv.capTopY,
          profile: [],
          sources: [],
          compass: compassOf(normal, o.northAngle),
          openings: [],
          notes: [],
        });
      }
      // sources: the exterior wall pieces that stand on each segment (the piece's range on the segment, mapped back to the wall)
      for (const w of ctx.walls) {
        for (const [s0, s1] of w.intervals) {
          for (const h of matchSegments(faceAt(w, s0, t), faceAt(w, s1, t), w.out, segs, 0.02)) {
            const span = h.ub - h.ua;
            if (Math.abs(span) < 1e-9) continue;
            const toWall = (u: number) => s0 + ((u - h.ua) / span) * (s1 - s0);
            const [w0, w1] = [toWall(h.u0), toWall(h.u1)].sort((x, y) => x - y) as [number, number];
            h.seg.sources.push({ spaceId: w.room.spaceId, wallIndex: w.index, u0: w0, u1: w1, seg0: h.u0, seg1: h.u1 });
          }
        }
      }
      for (const seg of segs) {
        seg.sources.sort((x, y) => (ctx.order.get(x.spaceId) ?? 0) - (ctx.order.get(y.spaceId) ?? 0) || x.wallIndex - y.wallIndex || x.u0 - y.u0);
        const cover = coveredRanges(seg.a, seg.b, seg.length, seg.normal, above?.outer);
        const tall: [number, number, number][] = [];
        for (const s of seg.sources) {
          const r = roomOf.get(s.spaceId);
          if (r && lv.nextFloorY !== null && r.top > lv.nextFloorY + TALL_MARGIN) tall.push([s.seg0, s.seg1, r.top + SHELL_CAP_THICKNESS]);
        }
        const flush = flushParts(seg.a, seg.b, seg.length, seg.normal, o.belowSegments ?? []).filter((f) => f.part.y1 > lv.baseY + 1e-3);
        const cuts = new Set<number>([0, seg.length]);
        const add = (v: number) => {
          if (v > 1e-6 && v < seg.length - 1e-6) cuts.add(v);
        };
        for (const [x, y] of cover) { add(x); add(y); }
        for (const [x, y] of tall) { add(x); add(y); }
        for (const f of flush) { add(f.u0); add(f.u1); }
        const us = [...cuts].sort((x, y) => x - y);
        const parts: FacadeProfilePart[] = [];
        for (let i = 0; i + 1 < us.length; i++) {
          const u0 = us[i]!, u1 = us[i + 1]!;
          if (u1 - u0 < 1e-6) continue;
          const mid = (u0 + u1) / 2;
          let y0 = lv.baseY;
          for (const f of flush) if (mid > f.u0 && mid < f.u1) y0 = Math.max(y0, f.part.y1);
          const isCovered = cover.some(([x, y]) => mid > x && mid < y);
          let y1 = isCovered && above ? Math.min(lv.capTopY, above.baseY) : lv.capTopY;
          for (const [x, y, top] of tall) if (mid > x && mid < y) y1 = Math.max(y1, top);
          if (!(y1 > y0 + 1e-3)) continue;
          const last = parts[parts.length - 1];
          if (last && Math.abs(last.u1 - u0) < 1e-9 && last.y0 === y0 && last.y1 === y1) last.u1 = u1;
          else parts.push({ u0, u1, y0, y1 });
        }
        seg.profile = parts;
        if (parts.length > 0) {
          seg.y0 = Math.min(...parts.map((p) => p.y0));
          seg.y1 = Math.max(...parts.map((p) => p.y1));
        }
        if (tall.length > 0 && seg.y1 > lv.capTopY + 1e-6) seg.notes.push({ code: 'TALL_ROOM', levelId: lv.levelId, segmentId: seg.id, value: seg.y1 });
        const res = resolveOnSegment(seg, pieces);
        seg.openings = res.openings;
        seg.notes.push(...res.notes);
      }
      out.push(...segs);
    });
  });

  // an exterior opening piece that found no segment is reported once (on the first segment of the level)
  const first = out[0];
  if (first) {
    for (const p of pieces) {
      if (!out.some((s) => matchSegments(p.pa, p.pb, p.out, [s], ENVELOPE_OPENING_MIN).length > 0)) {
        first.notes.push({ code: 'FACADE_OPENING_UNMAPPED', levelId: lv.levelId, spaceId: p.spaceId, openingId: p.openingId });
      }
    }
  }
  return out;
}

// ───────────────────────────── entrance, envelope ─────────────────────────────

/**
 * P3-9 S1: the entrance: a door of the LOWEST level that lies on the facade and opens onto no balcony or terrace; folding glazing and
 * passages never count (`isEntranceOpening`). It defines the generic "front" (road, driveway side). `null` when the lowest level has none:
 * the surroundings seed decides.
 * S1b: a door the user marked `EXTERIOR_DOOR` on the lowest level is preferred; a door marked `BALCONY` never counts.
 * Review 2: among the rest, a door with an exterior connection (a DOOR connection whose other side is nothing) is preferred over one
 * without; ties go by space id, then the room's opening order, then the facade piece. The answer does not depend on the order of
 * `input.spaces` (it used to be the first door in that order).
 */
export function entranceOf(env: Pick<Envelope, 'levels' | 'segments'>, input: DollhouseInput): EnvelopeEntrance | null {
  const lowest = env.levels[0];
  if (!lowest) return null;
  const slot = (spaceId: string, openingId: string) => input.spaces.find((s) => s.id === spaceId)?.room.openings.findIndex((x) => x.id === openingId) ?? 0;
  const exterior = new Set<string>();
  for (const c of input.connections) {
    if (c.kind !== 'DOOR') continue;
    if (c.spaceAId && c.openingAId && !c.spaceBId) exterior.add(`${c.spaceAId}|${c.openingAId}`);
    if (c.spaceBId && c.openingBId && !c.spaceAId) exterior.add(`${c.spaceBId}|${c.openingBId}`);
  }
  type Key = [number, number, string, number, number];
  const before = (a: Key, b: Key): boolean => {
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      return a[i]! < b[i]!;
    }
    return false;
  };
  let best: { seg: FacadeSegment; o: FacadeOpening; key: Key } | null = null;
  for (const seg of env.segments) {
    if (seg.levelId !== lowest.levelId) continue;
    for (const o of seg.openings) {
      if (o.type !== 'DOOR' || o.opensOnto !== null || !(o.kind === 'DOOR' || o.kind === 'SLIDING' || o.kind === 'ENTRANCE') || o.answer === 'BALCONY') continue;
      const key: Key = [o.answer === 'EXTERIOR_DOOR' ? 0 : 1, exterior.has(`${o.spaceId}|${o.openingId}`) ? 0 : 1, o.spaceId, slot(o.spaceId, o.openingId), o.part];
      if (!best || before(key, best.key)) best = { seg, o, key };
    }
  }
  return best ? { segmentId: best.seg.id, openingId: best.o.id, scannedOpeningId: best.o.openingId, spaceId: best.o.spaceId, levelId: lowest.levelId } : null;
}

/** A scanned door the user can be asked about: a DOOR that opens onto no scanned outdoor space or terrace, on a floor above the ground, that is not the entrance. */
interface Askable {
  openingId: string;
  spaceId: string;
  pieces: { seg: FacadeSegment; op: FacadeOpening }[];
}

const DOOR_ANSWERS: ReadonlySet<string> = new Set(['BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR']);

/**
 * S1b: applies the per-door answers to the segments of a freshly built envelope (mutates those segments only): an unanswered or
 * `UNSCANNED_ROOM` door leaves the facade (plain wall), `BALCONY` / `EXTERIOR_DOOR` keep their aperture and carry the answer. Returns the
 * undecided doors (in space order, then opening order) and the stale keys (sorted). Segments of the lowest level alone are enough to decide the
 * entrance (`entranceOf` reads only that level): `surroundingsGroundOf` applies the answers to those, so its entrance is `buildEnvelope`'s.
 */
export function applyDoorAnswers(levels: EnvelopeLevel[], segments: FacadeSegment[], input: DollhouseInput, o: EnvelopeOptions): { undecided: UndecidedDoor[]; stale: string[] } {
  const answers = o.doorAnswers ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(answers, k);
  const lowestFloor = Math.min(...levels.flatMap((l) => l.rooms.map((r) => r.y0)));
  const groundY = (finite(lowestFloor) ? lowestFloor : 0) - Math.max(0, o.floorAboveGround ?? 0);
  const entrance = o.entrance === 'NONE' ? null : entranceOf({ levels, segments }, input);
  const order = new Map(input.spaces.map((s, i) => [s.id, i]));
  const slot = (spaceId: string, openingId: string) => input.spaces.find((s) => s.id === spaceId)?.room.openings.findIndex((x) => x.id === openingId) ?? 0;
  const askable = new Map<string, Askable>();
  for (const seg of segments) {
    for (const op of seg.openings) {
      if (op.type !== 'DOOR' || op.opensOnto !== null || op.kind === 'PASSAGE') continue;
      if (!(op.y0 - op.sill - groundY > GROUND_STEP)) continue;
      if (entrance && op.openingId === entrance.scannedOpeningId) continue; // the default entrance is never asked
      const a = askable.get(op.openingId) ?? { openingId: op.openingId, spaceId: op.spaceId, pieces: [] };
      a.pieces.push({ seg, op });
      askable.set(op.openingId, a);
    }
  }
  const undecided: UndecidedDoor[] = [];
  const drop = new Set<FacadeOpening>();
  const list = [...askable.values()].sort((x, y) => (order.get(x.spaceId) ?? 1e9) - (order.get(y.spaceId) ?? 1e9) || slot(x.spaceId, x.openingId) - slot(y.spaceId, y.openingId));
  for (const a of list) {
    const given = has(a.openingId) ? (answers[a.openingId] as string) : undefined;
    const answer = given !== undefined && DOOR_ANSWERS.has(given) ? (given as 'BALCONY' | 'UNSCANNED_ROOM' | 'EXTERIOR_DOOR') : undefined; // an unknown value is ignored
    if (answer === 'BALCONY' || answer === 'EXTERIOR_DOOR') {
      for (const p of a.pieces) p.op.answer = answer;
      continue;
    }
    for (const p of a.pieces) drop.add(p.op);
    if (answer === undefined) {
      const first = a.pieces[0]!;
      undecided.push({ openingId: a.openingId, spaceId: a.spaceId, levelId: first.seg.levelId, segmentId: first.seg.id, width: a.pieces.reduce((sum, p) => sum + (p.op.u1 - p.op.u0), 0) });
    }
  }
  if (drop.size > 0) for (const seg of segments) if (seg.openings.some((x) => drop.has(x))) seg.openings = seg.openings.filter((x) => !drop.has(x));
  const stale = Object.keys(answers).filter((k) => !askable.has(k) || !DOOR_ANSWERS.has(answers[k] as string)).sort();
  return { undecided, stale };
}

/**
 * P3-9 S1: the whole envelope of a home: its levels (`envelopeLevels`), their facade segments bottom-up (an upper skin starts where the
 * storey below ends), the entrance (its opening takes the kind `ENTRANCE`) and the notes. S1b: the doors that open to an unscanned side are
 * asked about (`o.doorAnswers`): an unanswered or `UNSCANNED_ROOM` door is plain wall, an unanswered one is listed in `undecidedDoors`, an answer
 * that no longer applies in `staleDoorAnswers`. Pure and deterministic; never throws.
 */
export function buildEnvelope(input: DollhouseInput, o: EnvelopeOptions = {}): Envelope {
  const levels = envelopeLevels(input, o);
  const thickness = resolveWallThickness(o.wallThickness);
  const segments: FacadeSegment[] = [];
  let below: FacadeSegment[] = [];
  for (const lv of levels) {
    const segs = facadeSegments(lv, input, { ...o, levels, belowSegments: below });
    segments.push(...segs);
    below = segs;
  }
  const { undecided, stale } = applyDoorAnswers(levels, segments, input, o);
  const entrance = o.entrance === 'NONE' ? null : entranceOf({ levels, segments }, input);
  if (entrance) {
    const seg = segments.find((s) => s.id === entrance.segmentId);
    if (seg) seg.openings = seg.openings.map((x) => (x.id === entrance.openingId ? { ...x, kind: 'ENTRANCE' as const } : x));
  }
  const notes: EnvelopeNote[] = [];
  if (thickness.source === 'DEFAULT') notes.push({ code: 'WALL_THICKNESS_DEFAULT', value: thickness.value });
  for (const d of undecided) notes.push({ code: 'DOOR_UNDECIDED', levelId: d.levelId, spaceId: d.spaceId, segmentId: d.segmentId, openingId: d.openingId, value: d.width });
  for (const k of stale) notes.push({ code: 'DOOR_ANSWER_STALE', openingId: k });
  return { thickness, floorAboveGround: Math.max(0, o.floorAboveGround ?? 0), levels, segments, entrance, undecidedDoors: undecided, staleDoorAnswers: stale, notes };
}
