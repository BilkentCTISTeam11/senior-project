import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanSpace } from './homePlan';
import {
  placementPivot,
  placementToHome,
  rotateAbout,
  translatePose,
  placementNormaliseAngle,
  type PlacementPose,
} from './placementDraft';
import { ensureCounterClockwise, signedArea, wallsOf, type WallSegment } from './polygon';
import { SHARED_D_HINT_MAX, SHARED_D_MAX, SHARED_D_FLAG_MAX, SHARED_MIN_OVERLAP, SHARED_MIN_OVERLAP_RATIO, SHARED_PARALLEL_DEG } from './sharedWalls';
import { interiorWallAxis } from './structureOpenings';

/**
 * P3-3d (spec section 6, "Snaps"): what a dragged room snaps to while the user places it by hand. Pure; the caller passes the
 * pointer-derived pose, the other rooms of the level and a snap radius, and draws what comes back.
 *
 * - Parallel only: a wall of the dragged room that faces a neighbour's wall and is within `SHARED_PARALLEL_DEG` (3 degrees) of
 *   parallel is turned parallel (about the room's centroid). No snap to a made-up wall thickness.
 * - Distance: the inner-face distance d of the pair. When d was already 0.10 to 0.30 m at the start of the gesture it is HELD while
 *   the room slides along the wall; below 0.10 m it goes to 0.10 (the band edge of `sharedWalls`); otherwise it is left free.
 * - Doors: for matched DOOR connections only, the door centres line up along the wall; the across-wall axis keeps the rule above.
 *   With several doors between the two rooms the nearest one is aligned and the others report their offset.
 * - Hysteresis: a snap that was active in `previous` is kept until the raw pose is 1.5 radii (4.5 degrees) away.
 *
 * R3-2: the distance band is a parameter (`options.band`, `PlacementSnapBand`); without one it is the room band above. The unit drag
 * (`unitSnap.ts`) passes the party band (0.15 - 0.40 m, closer pairs go to 0.20 m) and its own pivot (`input.pivot`).
 *
 * Frames follow `sharedWalls`: the polygon is made counter-clockwise first, then mapped with the pose, so wall `i` here is wall `i`
 * of `sharedWalls` and of the dollhouse. The result never moves a room's own shape, only its pose.
 */

/** Snap radius, metres: 0.10 m and at most 24 screen pixels. `pxPerMetre` is the plan's current scale. */
export function placementSnapRadius(pxPerMetre: number): number {
  return Number.isFinite(pxPerMetre) && pxPerMetre > 0 ? Math.min(0.1, 24 / pxPerMetre) : 0.1;
}

/** Release distance of an engaged snap, in radii. */
export const PLACEMENT_SNAP_RELEASE = 1.5;
/** Two door centres closer than this along the wall count as matched, metres. */
export const PLACEMENT_DOOR_MATCH = 0.02;
/** A door snap that would move the room by less than this (m) after being kept off the held distance is not made. */
export const PLACEMENT_DOOR_MIN_SHIFT = 0.001;
/** A pair other than the engaged one takes over the snap only when its overlap is at least this many times the engaged pair's. */
export const PLACEMENT_PAIR_SWITCH_RATIO = 1.2;
/** Door centres further than this across the wall are not one passage and never snap. */
export const PLACEMENT_DOOR_ACROSS_MAX = 0.5;

const SIN_PARALLEL = Math.sin((SHARED_PARALLEL_DEG * Math.PI) / 180);
const EPS = 1e-9;

export type PlacementSnapKind = 'parallel' | 'gap' | 'hold' | 'door';

export interface PlacementSnapLine {
  kind: PlacementSnapKind;
  /** The neighbour the snap relates to. */
  spaceId: string;
  /** Home-frame segment to draw (the shared stretch of the facing walls; for a door, own centre to the other's). */
  a: Vec2;
  b: Vec2;
  /** Inner-face distance after the snap (wall snaps), metres. */
  distance?: number;
}

export interface PlacementDoorStatus {
  connectionId: string;
  /** The neighbour behind the door. */
  otherSpaceId: string;
  ownOpeningId: string;
  otherOpeningId: string;
  /** Other door's centre minus own, along the door's wall (m, after the snap); positive = further along the wall direction. */
  along: number;
  /** The same across the wall (m). */
  across: number;
  /** The doors could line up: walls parallel within 3 degrees and `across` within `PLACEMENT_DOOR_ACROSS_MAX`. */
  eligible: boolean;
  /** Eligible and `|along|` within `PLACEMENT_DOOR_MATCH`: "kapi eslesti". */
  matched: boolean;
  /** `round(|along| * 1000)` for "8 cm kayik" readouts. */
  offsetMm: number;
}

/** What was engaged, to give the next call its hysteresis. */
export interface PlacementSnapState {
  /** `otherSpaceId:ownWallIndex:otherWallIndex` of the engaged wall pair. */
  pairKey: string | null;
  /** The distance part of that pair: 'hold' or 'gap'. */
  distance: 'hold' | 'gap' | null;
  /** The engaged door connection. */
  doorKey: string | null;
}

/**
 * R3-2: the wall-distance band of the snap, metres (inner-face distance d of a facing pair). The default is the room band; the unit
 * drag (`unitSnap.ts`) passes the party band 0.15 - 0.40, default 0.20.
 * - `flagMax`: a start gap from here up to `max` is HELD while sliding; a gap below it goes to `gapTarget` (within the radius).
 * - `max`: the widest gap that is still a candidate pair is `max` + radius.
 * - `hintMax`: how far the faces may cross (negative d) and still be a candidate pair for the parallel turn.
 * - `gapTarget`: where a closer pair is brought to. For the room band it is `flagMax`.
 */
export interface PlacementSnapBand {
  flagMax: number;
  max: number;
  hintMax: number;
  gapTarget: number;
}

/** The room band: today's `SHARED_D_*` values; used whenever no `band` is given. */
export const PLACEMENT_ROOM_BAND: Readonly<PlacementSnapBand> = Object.freeze({
  flagMax: SHARED_D_FLAG_MAX,
  max: SHARED_D_MAX,
  hintMax: SHARED_D_HINT_MAX,
  gapTarget: SHARED_D_FLAG_MAX,
});

const bandOf = (band: PlacementSnapBand | undefined): PlacementSnapBand =>
  band && [band.flagMax, band.max, band.hintMax, band.gapTarget].every(Number.isFinite) ? band : PLACEMENT_ROOM_BAND;

export interface PlacementSnapInput {
  /** The dragged space (its room geometry; its stored pose is not read). */
  space: HomePlanSpace;
  /** R3-2: room-local point the parallel turn pivots about; default the polygon's area centroid (`placementPivot`). */
  pivot?: Vec2;
  /** Pose at the start of the gesture: held distances are measured here. */
  start: PlacementPose;
  /** The raw pose of the pointer, before any snap. */
  pose: PlacementPose;
  /** The other spaces of the level at their current (draft) poses; unplaced and invalid ones and the dragged space itself are skipped. */
  others: readonly HomePlanSpace[];
  /** The home's connections; only DOOR rows with both opening ids and not stale count. */
  connections: readonly HomePlanConnection[];
}

export interface PlacementSnapOptions {
  /** Metres, see `placementSnapRadius`. */
  radius: number;
  /** false = no snapping (door statuses are still reported). Default true. */
  enabled?: boolean;
  previous?: PlacementSnapState | null;
  /** R3-2: the distance band; default `PLACEMENT_ROOM_BAND`. */
  band?: PlacementSnapBand;
}

export interface PlacementSnapResult {
  pose: PlacementPose;
  snaps: PlacementSnapLine[];
  doors: PlacementDoorStatus[];
  state: PlacementSnapState;
  /** The result differs from the raw pose. */
  snapped: boolean;
}

interface Frame {
  space: HomePlanSpace;
  pose: PlacementPose;
  poly: Vec2[];
  walls: WallSegment[];
}

function frameOf(space: HomePlanSpace, pose: PlacementPose): Frame | null {
  const local = space.room.floorPolygon;
  if (space.room.invalid || local.length < 3) return null;
  const ccw = ensureCounterClockwise(local.map((p) => [p[0], p[1]] as Vec2));
  const poly = ccw.map((p) => placementToHome(pose, p));
  if (!poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) || Math.abs(signedArea(poly)) < 1e-4) return null;
  const walls = wallsOf(poly);
  if (walls.some((w) => !Number.isFinite(w.length) || w.length <= 0)) return null;
  return { space, pose, poly, walls };
}

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const at = (o: Vec2, d: Vec2, t: number): Vec2 => [o[0] + d[0] * t, o[1] + d[1] * t];
const angleOf = (v: Vec2) => Math.atan2(v[1], v[0]);

interface Pair {
  other: Frame;
  wa: WallSegment;
  wb: WallSegment;
  key: string;
  lo: number;
  hi: number;
  overlap: number;
  /** Mean inner-face distance: positive = apart, negative = the faces cross. */
  d: number;
  /** The rotation (rotateY sense) that makes wa exactly anti-parallel to wb. */
  turn: number;
  /** |sin| of the angle between the walls. */
  sin: number;
}

/** One pair of facing walls (the dragged room's wall `wa`, the neighbour's `wb`), or null when they are no candidate. */
function evalPair(own: Frame, wa: WallSegment, other: Frame, wb: WallSegment, maxSin: number): Pair | null {
  const cross = wa.dir[0] * wb.dir[1] - wa.dir[1] * wb.dir[0];
  if (dot(wa.dir, wb.dir) >= 0 || Math.abs(cross) > maxSin) return null; // they must run the opposite way: they face each other
  const s0 = dot(sub(wb.start, wa.start), wa.dir);
  const s1 = dot(sub(wb.end, wa.start), wa.dir);
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.min(wa.length, Math.max(s0, s1));
  const overlap = hi - lo;
  if (overlap < Math.min(SHARED_MIN_OVERLAP, SHARED_MIN_OVERLAP_RATIO * Math.min(wa.length, wb.length)) - 1e-3) return null;
  const dAt = (u: number) => -dot(sub(at(wa.start, wa.dir, u), wb.start), wb.inwardNormal);
  const d = (dAt(lo) + dAt(hi)) / 2;
  const turn = placementNormaliseAngle(angleOf(wa.dir) - angleOf([-wb.dir[0], -wb.dir[1]]));
  return { other, wa, wb, key: `${other.space.id}:${wa.index}:${wb.index}`, lo, hi, overlap, d, turn, sin: Math.abs(cross) };
}

// ───────────────────────── doors ─────────────────────────

export interface PlacementDoorSegment {
  /** Room-local ends and centre of the opening along its host wall. */
  a: Vec2;
  b: Vec2;
  centre: Vec2;
}

/**
 * Room-local door segments by opening id, exactly where `homePlan` puts them (outer openings along the polygon edge, interior
 * openings along their wall's axis), before the pose is applied.
 */
export function placementDoorSegments(room: Pick<HomePlanSpace['room'], 'floorPolygon' | 'openings' | 'structures' | 'structureOpenings'>): Map<string, PlacementDoorSegment> {
  const out = new Map<string, PlacementDoorSegment>();
  const poly = room.floorPolygon;
  const n = poly.length;
  for (const o of room.openings) {
    if (!Number.isInteger(o.wallIndex) || o.wallIndex < 0 || o.wallIndex >= n) continue;
    const start = poly[o.wallIndex]!, end = poly[(o.wallIndex + 1) % n]!;
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    if (!(length > 0)) continue;
    const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
    const pt = (t: number): Vec2 => [start[0] + dir[0] * t, start[1] + dir[1] * t];
    out.set(o.id, { a: pt(o.offset), b: pt(o.offset + o.width), centre: pt(o.offset + o.width / 2) });
  }
  const hosts = new Map(room.structures.filter((s) => s.kind === 'WALL').map((s) => [s.id, s]));
  for (const o of room.structureOpenings) {
    const host = hosts.get(o.structureId);
    if (!host) continue;
    const axis = interiorWallAxis(host);
    const pt = (t: number): Vec2 => [axis.start[0] + axis.dir[0] * t, axis.start[1] + axis.dir[1] * t];
    out.set(o.id, { a: pt(o.offset), b: pt(o.offset + o.width), centre: pt(o.offset + o.width / 2) });
  }
  return out;
}

interface DoorPair {
  connectionId: string;
  other: HomePlanSpace;
  ownId: string;
  otherId: string;
  own: PlacementDoorSegment;
  theirs: PlacementDoorSegment;
}

function doorPairs(space: HomePlanSpace, others: readonly HomePlanSpace[], connections: readonly HomePlanConnection[]): DoorPair[] {
  const own = placementDoorSegments(space.room);
  const cache = new Map<string, Map<string, PlacementDoorSegment>>();
  const segmentsOf = (s: HomePlanSpace) => {
    let m = cache.get(s.id);
    if (!m) cache.set(s.id, (m = placementDoorSegments(s.room)));
    return m;
  };
  const out: DoorPair[] = [];
  for (const c of connections) {
    if (c.kind !== 'DOOR' || c.stale || c.spaceBId === null || c.openingAId === null || c.openingBId === null) continue;
    const mine = c.spaceAId === space.id ? 'A' : c.spaceBId === space.id ? 'B' : null;
    if (!mine) continue;
    const otherId = mine === 'A' ? c.spaceBId : c.spaceAId;
    const ownOpening = mine === 'A' ? c.openingAId : c.openingBId;
    const otherOpening = mine === 'A' ? c.openingBId : c.openingAId;
    const other = others.find((s) => s.id === otherId);
    const a = own.get(ownOpening);
    const b = other ? segmentsOf(other).get(otherOpening) : undefined;
    if (!other || !a || !b) continue;
    out.push({ connectionId: c.id, other, ownId: ownOpening, otherId: otherOpening, own: a, theirs: b });
  }
  return out;
}

interface DoorGeometry {
  pair: DoorPair;
  /** Unit direction of the own door's wall, home frame. */
  dir: Vec2;
  ownCentre: Vec2;
  otherCentre: Vec2;
  along: number;
  across: number;
  eligible: boolean;
}

function doorGeometry(pairs: readonly DoorPair[], pose: PlacementPose, otherPose: (s: HomePlanSpace) => PlacementPose): DoorGeometry[] {
  const out: DoorGeometry[] = [];
  for (const p of pairs) {
    const oa = placementToHome(pose, p.own.a), ob = placementToHome(pose, p.own.b);
    const ownCentre = placementToHome(pose, p.own.centre);
    const op = otherPose(p.other);
    const ta = placementToHome(op, p.theirs.a), tb = placementToHome(op, p.theirs.b);
    const otherCentre = placementToHome(op, p.theirs.centre);
    const len = Math.hypot(ob[0] - oa[0], ob[1] - oa[1]);
    const tlen = Math.hypot(tb[0] - ta[0], tb[1] - ta[1]);
    if (!(len > 0) || !(tlen > 0)) continue;
    const dir: Vec2 = [(ob[0] - oa[0]) / len, (ob[1] - oa[1]) / len];
    const tdir: Vec2 = [(tb[0] - ta[0]) / tlen, (tb[1] - ta[1]) / tlen];
    const delta = sub(otherCentre, ownCentre);
    const along = dot(delta, dir);
    const across = dot(delta, [-dir[1], dir[0]]);
    const sinAngle = Math.abs(dir[0] * tdir[1] - dir[1] * tdir[0]);
    out.push({ pair: p, dir, ownCentre, otherCentre, along, across, eligible: sinAngle <= SIN_PARALLEL && Math.abs(across) <= PLACEMENT_DOOR_ACROSS_MAX });
  }
  return out;
}

const doorStatus = (g: DoorGeometry): PlacementDoorStatus => ({
  connectionId: g.pair.connectionId,
  otherSpaceId: g.pair.other.id,
  ownOpeningId: g.pair.ownId,
  otherOpeningId: g.pair.otherId,
  along: g.along,
  across: g.across,
  eligible: g.eligible,
  matched: g.eligible && Math.abs(g.along) <= PLACEMENT_DOOR_MATCH,
  offsetMm: Math.round(Math.abs(g.along) * 1000),
});

// ───────────────────────── snap ─────────────────────────

/** Snaps the pointer pose of the dragged room. See the module comment for the rules. */
export function placementSnap(input: PlacementSnapInput, options: PlacementSnapOptions): PlacementSnapResult {
  const { space, start, others, connections } = input;
  const radius = options.radius;
  const enabled = options.enabled !== false;
  const prev = options.previous ?? null;
  const band = bandOf(options.band);
  const neighbours = others.filter((s) => s.id !== space.id && s.placed);
  const otherPoseOf = (s: HomePlanSpace): PlacementPose => ({ x: s.x, z: s.z, rotationY: s.rotationY });
  const doors = doorPairs(space, neighbours, connections);
  const state: PlacementSnapState = { pairKey: null, distance: null, doorKey: null };
  const snaps: PlacementSnapLine[] = [];
  let pose = input.pose;
  /** Direction (home frame) of the dragged room's wall of the engaged pair, after step 1; null while no pair is engaged. */
  let pairDir: Vec2 | null = null;

  const finish = (): PlacementSnapResult => ({
    pose,
    snaps,
    doors: doorGeometry(doors, pose, otherPoseOf).map(doorStatus),
    state,
    snapped: pose !== input.pose,
  });
  if (!enabled || !Number.isFinite(radius) || radius <= 0) return finish();

  // 1. Parallel (and distance) against the best facing wall pair.
  const own = frameOf(space, pose);
  const frames = neighbours.map((s) => frameOf(s, otherPoseOf(s))).filter((f): f is Frame => f !== null);
  if (own) {
    const release = Math.sin((SHARED_PARALLEL_DEG * PLACEMENT_SNAP_RELEASE * Math.PI) / 180);
    let best: Pair | null = null;
    let previousPair: Pair | null = null;
    for (const other of frames) {
      for (const wa of own.walls) {
        for (const wb of other.walls) {
          const pair = evalPair(own, wa, other, wb, release);
          if (!pair) continue;
          const limit = prev?.pairKey === pair.key ? release : SIN_PARALLEL;
          if (pair.sin > limit + EPS) continue;
          if (pair.d < -band.hintMax || pair.d > band.max + radius) continue;
          if (prev?.pairKey === pair.key) previousPair = pair;
          if (!best || pair.overlap > best.overlap + 1e-6) best = pair;
        }
      }
    }
    // The pair that was engaged keeps the snap unless another one overlaps at least 20 % more (no flicker between near-equal walls).
    if (best && previousPair && best !== previousPair && best.overlap < previousPair.overlap * PLACEMENT_PAIR_SWITCH_RATIO) best = previousPair;
    if (best) {
      const pivot = placementToHome(pose, input.pivot ?? placementPivot(space.room.floorPolygon));
      let next = Math.abs(best.turn) > EPS ? rotateAbout(pose, pivot, best.turn) : pose;
      const turned = next === pose ? own : frameOf(space, next);
      const again = turned ? evalPair(turned, turned.walls[best.wa.index]!, best.other, best.other.walls[best.wb.index]!, release) : null;
      if (turned && again) {
        state.pairKey = best.key;
        let kind: PlacementSnapKind = 'parallel';
        let d = again.d;
        // Distance: hold the gap the pair had at the start of the gesture, else bring a closer pair to `band.gapTarget`.
        const startFrame = frameOf(space, start);
        const atStart = startFrame ? evalPair(startFrame, startFrame.walls[best.wa.index]!, best.other, best.other.walls[best.wb.index]!, release) : null;
        const d0 = atStart ? atStart.d : null;
        let target: number | null = null;
        const heldBefore = prev?.pairKey === best.key && prev.distance === 'hold';
        const gapBefore = prev?.pairKey === best.key && prev.distance === 'gap';
        if (d0 !== null && d0 >= band.flagMax - 1e-6 && d0 <= band.max + 1e-6 && Math.abs(d - d0) <= radius * (heldBefore ? PLACEMENT_SNAP_RELEASE : 1)) {
          target = d0;
          kind = 'hold';
          state.distance = 'hold';
        } else if (d < band.flagMax && d >= band.flagMax - radius * (gapBefore ? PLACEMENT_SNAP_RELEASE : 1)) {
          target = band.gapTarget;
          kind = 'gap';
          state.distance = 'gap';
        }
        if (target !== null && Math.abs(target - d) > EPS) {
          // The dragged room lies on the far side of the neighbour's inward normal: more distance = along minus that normal.
          const n = best.wb.inwardNormal;
          next = translatePose(next, -n[0] * (target - d), -n[1] * (target - d));
          d = target;
        }
        pose = next;
        const finalFrame = frameOf(space, pose);
        const wa = finalFrame?.walls[best.wa.index];
        if (wa) pairDir = wa.dir;
        if (wa) snaps.push({ kind, spaceId: best.other.space.id, a: at(wa.start, wa.dir, best.lo), b: at(wa.start, wa.dir, best.hi), distance: d });
      }
    }
  }

  // 2. Doors: the nearest eligible matched door lines up along its wall. With a wall pair engaged the shift must not break the
  // distance it holds: it goes along the door's wall only when that wall is parallel (within 3 degrees) to the pair's wall;
  // otherwise it is projected onto the pair wall's direction, and when that leaves less than 1 mm the door is left as it is
  // (its offset is still reported in `doors`).
  const geo = doorGeometry(doors, pose, otherPoseOf).filter((g) => g.eligible);
  if (geo.length > 0) {
    const nearest = geo.reduce((m, g) => (Math.abs(g.along) < Math.abs(m.along) ? g : m));
    const reach = radius * (prev?.doorKey === nearest.pair.connectionId ? PLACEMENT_SNAP_RELEASE : 1);
    if (Math.abs(nearest.along) <= reach) {
      let shift: Vec2 = [nearest.dir[0] * nearest.along, nearest.dir[1] * nearest.along];
      let skip = false;
      if (pairDir && Math.abs(nearest.dir[0] * pairDir[1] - nearest.dir[1] * pairDir[0]) > SIN_PARALLEL) {
        const along = dot(shift, pairDir);
        shift = [pairDir[0] * along, pairDir[1] * along];
        skip = Math.hypot(shift[0], shift[1]) < PLACEMENT_DOOR_MIN_SHIFT;
      }
      if (!skip) {
        state.doorKey = nearest.pair.connectionId;
        if (Math.abs(nearest.along) > EPS) pose = translatePose(pose, shift[0], shift[1]);
        const centre = placementToHome(pose, nearest.pair.own.centre);
        snaps.push({ kind: 'door', spaceId: nearest.pair.other.id, a: centre, b: nearest.otherCentre });
      }
    }
  }
  return finish();
}
