import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isOutdoorSpace } from './outdoorSpaces';
import { isDollhouseDrawable, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import type { HomeStair } from './homeStairs';
import { ensureCounterClockwise, signedArea, wallsOf, type WallSegment } from './polygon';

/**
 * P3-3f (spec rev 2, section 5): shared walls between separately scanned rooms (pure; the caller caches per home `updatedAt`).
 *
 * Rooms are scanned one by one, so where two rooms meet their wall bodies (each grows 0.10 m OUTWARD from its inner-face
 * polygon, `extrude.ts`) are shifted or leave a slot. For an inner-face distance `d` two rooms render 0.20 m of wall: d = 0.20
 * fits, d > 0.20 leaves a slot, d < 0.20 makes overlapping bodies. This module finds the wall pairs that are one real wall and
 * returns the display data; it changes no room document and moves no inner face (net areas and the survey rest on them).
 *
 * - A pair is two walls parallel within 3 degrees that face each other, overlap by at least min(0.60 m, half the shorter wall)
 *   and whose `d` is within one band at both ends of the overlap, varying by at most 0.08 m. The body exists only over the
 *   height range both rooms share (at least 0.30 m).
 * - Bands of `d` (mean of the two ends): 0.10 to 0.30 m: one body, faces on the two inner faces; 0.05 to 0.10 m: the same body
 *   (drawn `d` wide, the inner faces never move) but flagged (placement issue, lighter in the plan); under 0.05 m (the faces cross): not merged, listed as a crossing; over
 *   0.30 m up to 0.50 m: not merged, listed with the hint "thick wall or void"; over 0.50 m: nothing. `d` >= 0.20 m carries
 *   `loadBearingNote`.
 * - Openings: a door, opening or window on either side cuts the whole body. Two openings that overlap by at least half of the
 *   narrower one are one opening (their common span, not the union).
 *
 * Frames: everything is derived in the home frame exactly like `homeShell`'s `roomInfo` (`ensureCounterClockwise`, then
 * `spaceToHome`), so wall `i` here is wall `i` of `extrudeRoom` and of `DollhouseRoomGeometry.walls`. Intervals are in the
 * room's own wall parameters: `u` metres from the wall's start vertex, `y` metres above the room's floor.
 */

export const SHARED_PARALLEL_DEG = 3;
export const SHARED_MIN_OVERLAP = 0.6;
export const SHARED_MIN_OVERLAP_RATIO = 0.5;
export const SHARED_D_MIN = 0.05;
export const SHARED_D_FLAG_MAX = 0.1;
export const SHARED_D_MAX = 0.3;
export const SHARED_D_HINT_MAX = 0.5;
export const SHARED_D_VARY_MAX = 0.08;
export const SHARED_LOAD_BEARING_D = 0.2;
export const SHARED_MIN_HEIGHT = 0.3;
export const SHARED_OPENING_MERGE_RATIO = 0.5;
const EPS = 1e-3;
const SIN_PARALLEL = Math.sin((SHARED_PARALLEL_DEG * Math.PI) / 180);
const finite = (n: number) => Number.isFinite(n);

/** An opening cut through a shared body (or a room's own wall), `u` along the wall and `y` in the frame named by the holder. */
export interface SharedOpening {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  sources?: { spaceId: string; openingId: string; wallIndex: number; type: DollhouseSpace['room']['openings'][number]['type']; kind?: DollhouseSpace['room']['openings'][number]['kind'] }[];
}

/** The part of one room's wall that a shared body replaces. `u` and `y` (above the room's floor) are in the room's own wall frame. */
export interface ReplacedInterval {
  wallIndex: number;
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  bodyId: string;
  /** The body's openings in this wall's frame (the union of both rooms' doors and windows over the interval). */
  openings: SharedOpening[];
}

export interface SharedWallBody {
  id: string;
  /** The level of the room whose floor is `yMin`. */
  levelId: string;
  a: { spaceId: string; wallIndex: number };
  b: { spaceId: string; wallIndex: number };
  /** Plan quad in the home frame: A's inner-face segment (start, end), then B's (end, start). Counter-clockwise from above. */
  polygon: [Vec2, Vec2, Vec2, Vec2];
  /** Home-frame heights of the body: the range both rooms share. */
  yMin: number;
  yMax: number;
  /** Mean inner-face distance, metres. */
  thickness: number;
  /** Where wall A's interval runs, `u` from A's wall start (so `polygon[0]` is at `u0` and `polygon[1]` at `u1`). */
  u0: number;
  u1: number;
  /** Where wall B's interval runs, `u` from B's wall start. */
  bInterval: [number, number];
  /** Openings through the whole body: `u` in wall A's frame, `y` ABSOLUTE (home frame). */
  openings: SharedOpening[];
  /** 'low' for a placement-flagged body (the plan draws it lighter). */
  confidence: 'normal' | 'low';
  /** 0.05 m <= d < 0.10 m: faces almost touch, a placement issue (P3-3d). */
  placementFlag: boolean;
  /** d >= 0.20 m: "possibly load-bearing, a structural engineer decides" wherever wall properties are shown. */
  loadBearingNote: boolean;
  /** Always false for a merged body (the hint belongs to pairs that were not merged, see `SharedWallNote`). */
  thickHint: boolean;
}

export type SharedWallNoteKind = 'CROSSING' | 'THICK_HINT';

/** A wall pair that is not merged but worth saying something about. */
export interface SharedWallNote {
  kind: SharedWallNoteKind;
  a: { spaceId: string; wallIndex: number };
  b: { spaceId: string; wallIndex: number };
  /** Mean inner-face distance (negative when the rooms interpenetrate). */
  distance: number;
  /** Overlap along wall A, metres. */
  overlap: number;
  /** CROSSING: the faces cross or touch (placement issue, P3-3d). THICK_HINT: "thick wall or void (shaft, duct, double wall)". */
  placementFlag: boolean;
  thickHint: boolean;
}

/** Deprecated compatibility shape; stair-derived wall openings are never produced. */
export interface InferredOpening {
  spaceId: string;
  connectionId: string;
  wallIndex: number;
  /** In the hall's wall frame; `y` above the hall's floor. */
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  /** The opening's two ends on the wall's inner face (home frame), for the plan. */
  line: [Vec2, Vec2];
  inferred: true;
}

export interface RoomSharedWalls {
  /** Disjoint (per wall: not overlapping in both `u` and `y`) intervals this room's own wall pieces skip. */
  intervals: ReplacedInterval[];
  /** Deprecated; always empty. */
  inferred: InferredOpening[];
}

export interface SharedWalls {
  bodies: SharedWallBody[];
  notes: SharedWallNote[];
  /** Per room (space id); rooms with nothing to replace are absent. */
  byRoom: Map<string, RoomSharedWalls>;
  /** Deprecated; always empty. */
  inferred: InferredOpening[];
  /** Space ids of drawable STAIR_HALL rooms with no opening at all in their document (a scan gap, not evidence). */
  emptyStairHalls: string[];
}

interface Frame {
  space: DollhouseSpace;
  poly: Vec2[];
  walls: WallSegment[];
  y0: number;
  top: number;
  box: [number, number, number, number];
}

function frameOf(s: DollhouseSpace, elevation: number): Frame | null {
  const ccw = ensureCounterClockwise(s.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const poly = ccw.map((p) => {
    const h = spaceToHome(s, elevation, p);
    return [h.x, h.z] as Vec2;
  });
  if (Math.abs(signedArea(poly)) < 1e-4) return null;
  const walls = wallsOf(poly);
  if (walls.some((w) => !finite(w.length) || w.length <= 0)) return null;
  const y0 = elevation + s.elevation;
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
  return { space: s, poly, walls, y0, top: y0 + s.room.ceilingHeight, box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] };
}

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const at = (o: Vec2, d: Vec2, t: number): Vec2 => [o[0] + d[0] * t, o[1] + d[1] * t];

interface Candidate {
  a: Frame;
  wa: WallSegment;
  b: Frame;
  wb: WallSegment;
  lo: number;
  hi: number;
  dLo: number;
  dHi: number;
  yLo: number;
  yHi: number;
}

/** Evaluates one wall pair; either a merge candidate, a note, or nothing. */
function evaluate(a: Frame, wa: WallSegment, b: Frame, wb: WallSegment, notes: SharedWallNote[]): Candidate | null {
  const cross = wa.dir[0] * wb.dir[1] - wa.dir[1] * wb.dir[0];
  if (dot(wa.dir, wb.dir) > 0 || Math.abs(cross) > SIN_PARALLEL) return null; // must run the opposite way (they face each other)
  const yLo = Math.max(a.y0, b.y0);
  const yHi = Math.min(a.top, b.top);
  if (yHi - yLo < SHARED_MIN_HEIGHT - EPS) return null;
  // B's wall projected on A's axis.
  const s0 = dot(sub(wb.start, wa.start), wa.dir);
  const s1 = dot(sub(wb.end, wa.start), wa.dir);
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.min(wa.length, Math.max(s0, s1));
  const overlap = hi - lo;
  if (overlap < Math.min(SHARED_MIN_OVERLAP, SHARED_MIN_OVERLAP_RATIO * Math.min(wa.length, wb.length)) - EPS) return null;
  const dAt = (u: number): number => -dot(sub(at(wa.start, wa.dir, u), wb.start), wb.inwardNormal);
  const dLo = dAt(lo), dHi = dAt(hi);
  const dMin = Math.min(dLo, dHi), dMax = Math.max(dLo, dHi);
  const mean = (dLo + dHi) / 2;
  if (dMin < -SHARED_D_HINT_MAX) return null; // unrelated geometry
  const ref = (flags: Pick<SharedWallNote, 'placementFlag' | 'thickHint'>, kind: SharedWallNoteKind) =>
    notes.push({ kind, a: { spaceId: a.space.id, wallIndex: wa.index }, b: { spaceId: b.space.id, wallIndex: wb.index }, distance: mean, overlap, ...flags });
  if (dMin < SHARED_D_MIN - EPS) {
    // The faces cross (or touch): never merged, a placement issue. Only when the walls really lie over each other.
    if (dMax - dMin <= SHARED_D_VARY_MAX + EPS || dMax < SHARED_D_MIN) ref({ placementFlag: true, thickHint: false }, 'CROSSING');
    return null;
  }
  if (dMax - dMin > SHARED_D_VARY_MAX + EPS) return null;
  if (dMax > SHARED_D_MAX + EPS) {
    if (mean > SHARED_D_MAX + EPS && dMax <= SHARED_D_HINT_MAX + EPS) ref({ placementFlag: false, thickHint: true }, 'THICK_HINT');
    return null;
  }
  return { a, wa, b, wb, lo, hi, dLo, dHi, yLo, yHi };
}

const overlapLen = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

/** Openings of one wall (as stored) clipped to [lo, hi] in the wall's own `u`, y made absolute with the room's floor `y0`. */
function wallOpenings(f: Frame, wallIndex: number, lo: number, hi: number): SharedOpening[] {
  const out: SharedOpening[] = [];
  for (const o of f.space.room.openings) {
    if (o.wallIndex !== wallIndex) continue;
    const u0 = Math.max(lo, o.offset), u1 = Math.min(hi, o.offset + o.width);
    if (u1 - u0 < 0.02) continue;
    out.push({ u0, u1, y0: f.y0 + Math.max(0, o.sillHeight), y1: f.y0 + Math.min(f.space.room.ceilingHeight, o.sillHeight + o.height), sources: [{ spaceId: f.space.id, openingId: o.id, wallIndex, type: o.type, kind: o.kind }] });
  }
  return out.filter((o) => o.y1 > o.y0);
}

/** A's openings and B's (mapped on A's axis); two that overlap by half of the narrower are one (their common span). */
function mergeOpenings(fromA: SharedOpening[], fromB: SharedOpening[]): SharedOpening[] {
  const rest = [...fromB];
  const out: SharedOpening[] = [];
  for (const o of fromA) {
    const i = rest.findIndex((p) => overlapLen(o.u0, o.u1, p.u0, p.u1) >= SHARED_OPENING_MERGE_RATIO * Math.min(o.u1 - o.u0, p.u1 - p.u0) - EPS && overlapLen(o.u0, o.u1, p.u0, p.u1) > EPS && overlapLen(o.y0, o.y1, p.y0, p.y1) > EPS);
    if (i < 0) {
      out.push(o);
      continue;
    }
    const p = rest.splice(i, 1)[0]!;
    const y0 = Math.max(o.y0, p.y0), y1 = Math.min(o.y1, p.y1);
    out.push({ u0: Math.max(o.u0, p.u0), u1: Math.min(o.u1, p.u1), y0, y1, sources: [...(o.sources ?? []), ...(p.sources ?? [])] });
  }
  return [...out, ...rest].sort((x, y) => x.u0 - y.u0);
}

const boxesNear = (a: Frame, b: Frame, pad: number) =>
  a.box[0] - pad <= b.box[2] && b.box[0] - pad <= a.box[2] && a.box[1] - pad <= b.box[3] && b.box[1] - pad <= a.box[3];

/**
 * The shared walls of a home. `options.stairs` are the home's stairs (`homeStairs(input, isDollhouseDrawable)`); computed on demand
 * (only when a stair hall could be affected) when omitted.
 */
export function sharedWalls(input: DollhouseInput, _options: { stairs?: readonly HomeStair[] } = {}): SharedWalls {
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const frames: Frame[] = [];
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    if (isOutdoorSpace(s)) continue;
    const f = frameOf(s, elevationOf.get(s.levelId)!);
    if (f) frames.push(f);
  }
  // A canonical order (by room id): the pair roles, the body ids and the tie-breaks never depend on the order of the input.
  frames.sort((x, y) => (x.space.id < y.space.id ? -1 : x.space.id > y.space.id ? 1 : 0));
  const notes: SharedWallNote[] = [];
  const candidates: Candidate[] = [];
  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const a = frames[i]!, b = frames[j]!;
      if (Math.min(a.top, b.top) - Math.max(a.y0, b.y0) < SHARED_MIN_HEIGHT - EPS) continue;
      if (!boxesNear(a, b, SHARED_D_HINT_MAX + EPS)) continue;
      for (const wa of a.walls) {
        for (const wb of b.walls) {
          const c = evaluate(a, wa, b, wb, notes);
          if (c) candidates.push(c);
        }
      }
    }
  }
  // Longest overlaps first; a candidate that would overlap an accepted interval on either wall (in `u` and in `y`) is dropped.
  const byId = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);
  candidates.sort((x, y) => y.hi - y.lo - (x.hi - x.lo) || byId(x.a.space.id, y.a.space.id) || byId(x.b.space.id, y.b.space.id) || x.wa.index - y.wa.index || x.wb.index - y.wb.index);
  const taken = new Map<string, { u0: number; u1: number; y0: number; y1: number }[]>();
  const free = (key: string, u0: number, u1: number, y0: number, y1: number) =>
    !(taken.get(key) ?? []).some((t) => overlapLen(t.u0, t.u1, u0, u1) > 0.05 && overlapLen(t.y0, t.y1, y0, y1) > 0.05);
  const bodies: SharedWallBody[] = [];
  const byRoom = new Map<string, RoomSharedWalls>();
  const room = (id: string): RoomSharedWalls => {
    let r = byRoom.get(id);
    if (!r) byRoom.set(id, (r = { intervals: [], inferred: [] }));
    return r;
  };
  for (const c of candidates) {
    const { a, wa, b, wb, lo, hi } = c;
    const pa0 = at(wa.start, wa.dir, lo), pa1 = at(wa.start, wa.dir, hi);
    // B's inner face at the same stations, found along A's normal.
    const along = (pa: Vec2): Vec2 => {
      const lambda = dot(sub(wb.start, pa), wb.inwardNormal) / dot([-wa.inwardNormal[0], -wa.inwardNormal[1]], wb.inwardNormal);
      return [pa[0] - wa.inwardNormal[0] * lambda, pa[1] - wa.inwardNormal[1] * lambda];
    };
    const pb0 = along(pa0), pb1 = along(pa1);
    const bu0 = dot(sub(pb0, wb.start), wb.dir), bu1 = dot(sub(pb1, wb.start), wb.dir);
    const bLo = Math.max(0, Math.min(bu0, bu1)), bHi = Math.min(wb.length, Math.max(bu0, bu1));
    const ya = [c.yLo - a.y0, c.yHi - a.y0] as const;
    const yb = [c.yLo - b.y0, c.yHi - b.y0] as const;
    const ka = `${a.space.id}:${wa.index}`, kb = `${b.space.id}:${wb.index}`;
    if (!free(ka, lo, hi, ya[0], ya[1]) || !free(kb, bLo, bHi, yb[0], yb[1])) continue;
    const mean = (c.dLo + c.dHi) / 2;
    const fromA = wallOpenings(a, wa.index, lo, hi);
    const fromBraw = wallOpenings(b, wb.index, bLo, bHi);
    const fromB = fromBraw.map((o): SharedOpening => {
      const m0 = dot(sub(at(wb.start, wb.dir, o.u0), wa.start), wa.dir), m1 = dot(sub(at(wb.start, wb.dir, o.u1), wa.start), wa.dir);
      return { ...o, u0: Math.max(lo, Math.min(m0, m1)), u1: Math.min(hi, Math.max(m0, m1)), y0: o.y0, y1: o.y1 };
    }).filter((o) => o.u1 - o.u0 > 0.02);
    const openings = mergeOpenings(fromA, fromB).map((o) => ({ ...o, y0: Math.max(o.y0, c.yLo), y1: Math.min(o.y1, c.yHi) })).filter((o) => o.y1 > o.y0);
    const flagged = mean < SHARED_D_FLAG_MAX - EPS;
    const id = `${a.space.id}:${wa.index}|${b.space.id}:${wb.index}`;
    const lowerFirst = a.y0 >= b.y0 ? a : b; // the room whose floor is `yMin`
    const body: SharedWallBody = {
      id,
      levelId: lowerFirst.space.levelId,
      a: { spaceId: a.space.id, wallIndex: wa.index },
      b: { spaceId: b.space.id, wallIndex: wb.index },
      polygon: [pa0, pa1, pb1, pb0],
      yMin: c.yLo,
      yMax: c.yHi,
      thickness: mean,
      u0: lo,
      u1: hi,
      openings,
      confidence: flagged ? 'low' : 'normal',
      placementFlag: flagged,
      loadBearingNote: mean >= SHARED_LOAD_BEARING_D - EPS,
      thickHint: false,
      bInterval: [bLo, bHi],
    };
    bodies.push(body);
    taken.set(ka, [...(taken.get(ka) ?? []), { u0: lo, u1: hi, y0: ya[0], y1: ya[1] }]);
    taken.set(kb, [...(taken.get(kb) ?? []), { u0: bLo, u1: bHi, y0: yb[0], y1: yb[1] }]);
    // Per-room intervals, with the body's openings in each room's own wall frame.
    const inA = openings.map((o): SharedOpening => ({ ...o, u0: o.u0, u1: o.u1, y0: o.y0 - a.y0, y1: o.y1 - a.y0 }));
    const inB = openings.map((o): SharedOpening => {
      const m0 = dot(sub(at(wa.start, wa.dir, o.u0), wb.start), wb.dir), m1 = dot(sub(at(wa.start, wa.dir, o.u1), wb.start), wb.dir);
      return { ...o, u0: Math.max(bLo, Math.min(m0, m1)), u1: Math.min(bHi, Math.max(m0, m1)), y0: o.y0 - b.y0, y1: o.y1 - b.y0 };
    });
    room(a.space.id).intervals.push({ wallIndex: wa.index, u0: lo, u1: hi, y0: ya[0], y1: ya[1], bodyId: id, openings: inA });
    room(b.space.id).intervals.push({ wallIndex: wb.index, u0: bLo, u1: bHi, y0: yb[0], y1: yb[1], bodyId: id, openings: inB });
  }
  bodies.sort((x, y) => byId(x.id, y.id));
  for (const r of byRoom.values()) r.intervals.sort((x, y) => x.wallIndex - y.wallIndex || x.u0 - y.u0);

  // Stair halls.
  const halls = frames.filter((f) => f.space.kind === 'STAIR_HALL');
  const inferred: InferredOpening[] = [];
  const emptyStairHalls = halls.filter((h) => h.space.room.openings.length === 0).map((h) => h.space.id);
  return { bodies, notes, byRoom, inferred, emptyStairHalls };
}
