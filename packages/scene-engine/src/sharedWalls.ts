import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isDollhouseDrawable, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homeStairs, type HomeStair } from './homeStairs';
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
 * - Stair hall (section 5): a STAIR_HALL whose top is above the next floor (0.5 m tolerance) gets an INFERRED opening on the wall
 *   its stair's top edge reaches, only when no body already covers that spot, an upper-level room contains the stair's arrival
 *   point (or lies within 0.5 m of it: an assumed hole is never punched into a facade) and the upper level has no wall edge there
 *   (or one with a door/opening): the stair width plus 0.30 m each side, from the upper floor to 2.10 m above it. Never the whole wall.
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
/** A stair hall counts as reaching into the next level above this many metres past that floor. */
export const SHARED_HALL_TOLERANCE = 0.5;
/** The inferred stair opening reaches this far past the stair's width on each side. */
export const SHARED_STAIR_MARGIN = 0.3;
/** Height of the inferred stair opening above the upper floor (a lintel stays above). */
export const SHARED_STAIR_OPENING_HEIGHT = 2.1;
/** The least solid wall kept above an inferred opening, metres. */
export const SHARED_STAIR_LINTEL = 0.1;
/** How far from a hall wall the stair's top edge may sit and still count as reaching it (metres, perpendicular). */
export const SHARED_TOP_EDGE_REACH = 0.5;

const EPS = 1e-3;
const SIN_PARALLEL = Math.sin((SHARED_PARALLEL_DEG * Math.PI) / 180);
const finite = (n: number) => Number.isFinite(n);

/** An opening cut through a shared body (or a room's own wall), `u` along the wall and `y` in the frame named by the holder. */
export interface SharedOpening {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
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

/** An opening in a stair hall's own wall that the scan does not have (derived from the stair, never stored). */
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
  /** Inferred stair-hall openings on this room's walls. */
  inferred: InferredOpening[];
}

export interface SharedWalls {
  bodies: SharedWallBody[];
  notes: SharedWallNote[];
  /** Per room (space id); rooms with nothing to replace are absent. */
  byRoom: Map<string, RoomSharedWalls>;
  /** Inferred openings, all rooms. */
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
    out.push({ u0, u1, y0: f.y0 + Math.max(0, o.sillHeight), y1: f.y0 + Math.min(f.space.room.ceilingHeight, o.sillHeight + o.height) });
  }
  return out.filter((o) => o.y1 > o.y0);
}

/** A's openings and B's (mapped on A's axis); two that overlap by half of the narrower are one (their common span). */
function mergeOpenings(fromA: SharedOpening[], fromB: SharedOpening[]): SharedOpening[] {
  const rest = [...fromB];
  const out: SharedOpening[] = [];
  for (const o of fromA) {
    const i = rest.findIndex((p) => overlapLen(o.u0, o.u1, p.u0, p.u1) >= SHARED_OPENING_MERGE_RATIO * Math.min(o.u1 - o.u0, p.u1 - p.u0) - EPS && overlapLen(o.u0, o.u1, p.u0, p.u1) > EPS);
    if (i < 0) {
      out.push(o);
      continue;
    }
    const p = rest.splice(i, 1)[0]!;
    const y0 = Math.max(o.y0, p.y0), y1 = Math.min(o.y1, p.y1);
    out.push({ u0: Math.max(o.u0, p.u0), u1: Math.min(o.u1, p.u1), y0: y1 > y0 ? y0 : Math.min(o.y0, p.y0), y1: y1 > y0 ? y1 : Math.max(o.y1, p.y1) });
  }
  return [...out, ...rest].sort((x, y) => x.u0 - y.u0);
}

/** Distance from `p` to the segment `a`-`b`. */
function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t));
}

/** True when `p` is inside the polygon or within `reach` metres of its outline. */
function insideOrNear(poly: readonly Vec2[], p: Vec2, reach: number): boolean {
  let inside = false;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i]!, b = poly[(i + 1) % n]!;
    if (distToSegment(p, a, b) <= reach) return true;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

const boxesNear = (a: Frame, b: Frame, pad: number) =>
  a.box[0] - pad <= b.box[2] && b.box[0] - pad <= a.box[2] && a.box[1] - pad <= b.box[3] && b.box[1] - pad <= a.box[3];

/** The stair hall rule (section 5). Pure; `stairs` come from `homeStairs`. */
function inferStairHalls(frames: Frame[], bodies: SharedWallBody[], stairs: readonly HomeStair[]): InferredOpening[] {
  const out: InferredOpening[] = [];
  const byId = new Map(frames.map((f) => [f.space.id, f]));
  for (const st of stairs) {
    if (!st.layout?.topEdge || st.lowerSpaceId === null || st.upperY === null || st.upperLevelId === null) continue;
    const hall = byId.get(st.lowerSpaceId);
    if (!hall || hall.space.kind !== 'STAIR_HALL') continue;
    const upperY = st.upperY;
    if (!(hall.top > upperY + SHARED_HALL_TOLERANCE)) continue; // the hall does not reach into the next level
    const [p, q] = st.layout.topEdge;
    const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const width = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(width > 0.1)) continue;
    const edgeDir: Vec2 = [(q[0] - p[0]) / width, (q[1] - p[1]) / width];
    // (a) The wall the top edge reaches: parallel to it (within 20 degrees), the mid point within reach and over the wall.
    let best: { w: WallSegment; dist: number; u: number } | null = null;
    for (const w of hall.walls) {
      if (Math.abs(w.dir[0] * edgeDir[1] - w.dir[1] * edgeDir[0]) > Math.sin((20 * Math.PI) / 180)) continue;
      const u = dot(sub(mid, w.start), w.dir);
      if (u < 0 || u > w.length) continue;
      const dist = Math.abs(dot(sub(mid, w.start), w.inwardNormal));
      if (dist <= SHARED_TOP_EDGE_REACH && (!best || dist < best.dist)) best = { w, dist, u };
    }
    if (!best) continue;
    const { w, u: centre } = best;
    const half = width / 2 + SHARED_STAIR_MARGIN;
    const u0 = Math.max(0, centre - half), u1 = Math.min(w.length, centre + half);
    const y0 = upperY - hall.y0;
    // A lintel stays above: the opening never reaches the hall's top.
    const y1 = Math.min(hall.space.room.ceilingHeight - SHARED_STAIR_LINTEL, y0 + SHARED_STAIR_OPENING_HEIGHT);
    if (u1 - u0 < 0.3 || y1 - y0 < 0.5) continue;
    // A real opening of the hall's own on that spot keeps things as they are.
    const ownOpen = hall.space.room.openings.some((o) => o.wallIndex === w.index && overlapLen(u0, u1, o.offset, o.offset + o.width) > 0.1 && o.sillHeight < y1 && o.sillHeight + o.height > y0);
    if (ownOpen) continue;
    // A body already covers the spot: its door (or its absence) is what the scan says.
    const covered = bodies.some((b) => {
      const mine = b.a.spaceId === hall.space.id ? { wall: b.a.wallIndex, side: 'a' } : b.b.spaceId === hall.space.id ? { wall: b.b.wallIndex, side: 'b' } : null;
      if (!mine || mine.wall !== w.index) return false;
      const iv = bodyIntervalOn(b, mine.side as 'a' | 'b');
      return iv !== null && centre >= iv[0] - EPS && centre <= iv[1] + EPS && b.yMax > upperY && b.yMin < upperY + SHARED_STAIR_OPENING_HEIGHT;
    });
    if (covered) continue;
    // (b) What the upper level has there: a room that contains the arrival point (or lies within 0.5 m of it: otherwise it is a
    // facade, never opened on an assumption), and no wall edge, or a wall edge with a door/opening. A solid wall keeps it closed.
    const arrival = at(w.start, w.dir, centre);
    if (!frames.some((f) => f.space.id !== hall.space.id && f.space.levelId === st.upperLevelId && insideOrNear(f.poly, arrival, SHARED_TOP_EDGE_REACH))) continue;
    let wallEdge = false;
    let doorThere = false;
    for (const f of frames) {
      if (f.space.id === hall.space.id || f.space.levelId !== st.upperLevelId) continue;
      for (const uw of f.walls) {
        if (Math.abs(uw.dir[0] * w.dir[1] - uw.dir[1] * w.dir[0]) > Math.sin((20 * Math.PI) / 180)) continue;
        const t = dot(sub(arrival, uw.start), uw.dir);
        if (t < -SHARED_STAIR_MARGIN || t > uw.length + SHARED_STAIR_MARGIN) continue;
        if (Math.abs(dot(sub(arrival, uw.start), uw.inwardNormal)) > SHARED_D_HINT_MAX) continue;
        wallEdge = true;
        // Its openings projected on the hall wall.
        for (const o of f.space.room.openings) {
          if (o.wallIndex !== uw.index) continue;
          const a0 = at(uw.start, uw.dir, o.offset), a1 = at(uw.start, uw.dir, o.offset + o.width);
          const m0 = dot(sub(a0, w.start), w.dir), m1 = dot(sub(a1, w.start), w.dir);
          const floor = f.y0;
          if (overlapLen(u0, u1, Math.min(m0, m1), Math.max(m0, m1)) > 0.1 && floor + o.sillHeight < upperY + SHARED_STAIR_OPENING_HEIGHT && floor + o.sillHeight + o.height > upperY) doorThere = true;
        }
      }
    }
    if (wallEdge && !doorThere) continue;
    out.push({
      spaceId: hall.space.id,
      connectionId: st.connectionId,
      wallIndex: w.index,
      u0,
      u1,
      y0,
      y1,
      line: [at(w.start, w.dir, u0), at(w.start, w.dir, u1)],
      inferred: true,
    });
  }
  return out;
}

/** The interval (in that room's own wall `u`) a body covers on its A or B wall. */
function bodyIntervalOn(b: SharedWallBody, side: 'a' | 'b'): [number, number] | null {
  if (side === 'a') return [b.u0, b.u1];
  return b.bInterval ?? null;
}

/**
 * The shared walls of a home. `options.stairs` are the home's stairs (`homeStairs(input, isDollhouseDrawable)`); computed on demand
 * (only when a stair hall could be affected) when omitted.
 */
export function sharedWalls(input: DollhouseInput, options: { stairs?: readonly HomeStair[] } = {}): SharedWalls {
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const frames: Frame[] = [];
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    if (s.kind === 'OUTDOOR' || s.roomType === 'OUTDOOR') continue;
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
      return { u0: Math.max(lo, Math.min(m0, m1)), u1: Math.min(hi, Math.max(m0, m1)), y0: o.y0, y1: o.y1 };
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
    const inA = openings.map((o): SharedOpening => ({ u0: o.u0, u1: o.u1, y0: o.y0 - a.y0, y1: o.y1 - a.y0 }));
    const inB = openings.map((o): SharedOpening => {
      const m0 = dot(sub(at(wa.start, wa.dir, o.u0), wb.start), wb.dir), m1 = dot(sub(at(wa.start, wa.dir, o.u1), wb.start), wb.dir);
      return { u0: Math.max(bLo, Math.min(m0, m1)), u1: Math.min(bHi, Math.max(m0, m1)), y0: o.y0 - b.y0, y1: o.y1 - b.y0 };
    });
    room(a.space.id).intervals.push({ wallIndex: wa.index, u0: lo, u1: hi, y0: ya[0], y1: ya[1], bodyId: id, openings: inA });
    room(b.space.id).intervals.push({ wallIndex: wb.index, u0: bLo, u1: bHi, y0: yb[0], y1: yb[1], bodyId: id, openings: inB });
  }
  bodies.sort((x, y) => byId(x.id, y.id));
  for (const r of byRoom.values()) r.intervals.sort((x, y) => x.wallIndex - y.wallIndex || x.u0 - y.u0);

  // Stair halls.
  const halls = frames.filter((f) => f.space.kind === 'STAIR_HALL');
  let inferred: InferredOpening[] = [];
  if (halls.length > 0) {
    const stairs = options.stairs ?? homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
    inferred = inferStairHalls(frames, bodies, stairs);
    for (const o of inferred) room(o.spaceId).inferred.push(o);
  }
  const emptyStairHalls = halls.filter((h) => h.space.room.openings.length === 0).map((h) => h.space.id);
  return { bodies, notes, byRoom, inferred, emptyStairHalls };
}
