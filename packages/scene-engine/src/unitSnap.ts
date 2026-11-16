import pc from 'polygon-clipping';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanSpace } from './homePlan';
import { normalisePoly, polyArea, type MultiPoly2, type Poly2 } from './offsetRing';
import {
  PLACEMENT_PAIR_SWITCH_RATIO,
  PLACEMENT_SNAP_RELEASE,
  placementSnap,
  type PlacementSnapBand,
  type PlacementSnapKind,
  type PlacementSnapState,
} from './placementSnap';
import {
  createPlacementHistory,
  placementNormaliseAngle,
  placementPivot,
  placementToHome,
  rotateAbout,
  type PlacementDraft,
  type PlacementHistory,
  type PlacementPose,
  type PlacementSpaceLike,
} from './placementDraft';
import { signedArea } from './polygon';

/**
 * R3-2 (docs/tasks/mobile/P3-8a-building-model.md, Rev 3): the unit drag maths of the building layout mode. Pure; no DOM, no network.
 *
 * A UNIT is a home placed on a building level. Its OUTLINE is the home's closed footprint outline on that level in the HOME frame (the
 * `outline` of `GET /buildings/:id/footprints`: a multi-polygon, outer rings counter-clockwise, holes clockwise). Its POSE is the
 * stored placement, `(x, z, rotationY) = (bx, bz, bRotationY)`: building point = `R(rotationY)(home point) + (x, z)`, exactly the
 * `placementToHome` / `spaceToHome` convention of the room placement, so `placementDraft.ts` (drafts, undo history, `rotateAbout`)
 * is reused as it is.
 *
 * - `snapUnit`: the dragged unit's outline snaps to the outlines of the other units on the same building level. Each OUTER ring is a
 *   door-less pseudo-space handed to `placementSnap` with the PARTY band (`UNIT_PARTY_BAND`: a gap of 0.15 - 0.40 m is accepted and
 *   held while sliding, a closer pair goes to 0.20 m), and the unit's own area centroid as the pivot of the parallel turn. Holes are
 *   never snap targets. A wall pair that engages decides the rotation; only without one does the rotation go to the 90 degree grid
 *   (within `UNIT_GRID_TOLERANCE`), measured against the unit's own dominant wall direction (`unitGridOffset`), so a home scanned at
 *   16 degrees ends up with its walls square to the building grid.
 * - `unitOverlapMarks`: where two units overlap on one level. A placement warning only; it never changes any area.
 * - `unitPlacementBase` / `createUnitPlacementHistory`: the `placementDraft` history keyed by home id.
 *
 * Stacking snaps (aligning with the unit above or below), alignment proposals and doors are not part of this module.
 */

/** The party band between two units, metres (spec section 7: 0.15 - 0.40 m, default 0.20 m); `hintMax` as the room band. */
export const UNIT_PARTY_BAND: Readonly<PlacementSnapBand> = Object.freeze({ flagMax: 0.15, max: 0.4, hintMax: 0.5, gapTarget: 0.2 });
/** The 90 degree grid snaps a rotation within this many radians (3 degrees). */
export const UNIT_GRID_TOLERANCE = (3 * Math.PI) / 180;
/** Two units overlapping by more than this many m2 on one level get an overlap mark (decision 10: slivers are silent). */
export const UNIT_OVERLAP_MARK_MIN_AREA = 0.05;

/** Neighbours further than this beyond the snap reach are not even looked at (the bounding box prefilter), metres. */
const PREFILTER_MARGIN = 0.1;
const EPS = 1e-9;
const QUARTER = Math.PI / 2;
const UNIT_LEVEL = 'unit-level';

export interface UnitSnapUnit {
  /** The home id. */
  id: string;
  /** Home-frame multi-polygon `[outer, ...holes][]`. Empty or degenerate outlines are skipped. */
  outline: MultiPoly2;
  /** The stored or draft placement; null = not placed (skipped). */
  pose: PlacementPose | null;
}

// ───────────────────────── outlines ─────────────────────────

const finiteRing = (ring: readonly Vec2[]) => ring.length >= 3 && ring.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));

/** The outer rings of a multi-polygon that can carry a wall: at least three finite points and a real area. Holes are dropped. */
function outerRings(outline: MultiPoly2): Vec2[][] {
  const out: Vec2[][] = [];
  for (const poly of outline) {
    const ring = poly[0];
    if (ring && finiteRing(ring) && Math.abs(signedArea(ring as Vec2[])) >= 1e-4) out.push(ring as Vec2[]);
  }
  return out;
}

function ringSpace(id: string, ring: readonly Vec2[], pose: PlacementPose | null): HomePlanSpace {
  return {
    id, levelId: UNIT_LEVEL, kind: 'UNIT', roomType: null,
    x: pose?.x ?? 0, z: pose?.z ?? 0, rotationY: pose?.rotationY ?? 0, elevation: 0, placed: pose !== null,
    room: { id, name: id, floorPolygon: ring, openings: [], structureOpenings: [], structures: [], invalid: false },
  };
}

/** Pseudo-space ids are `<homeId>#<outer ring index>`. */
const spaceIdOf = (homeId: string, ring: number) => `${homeId}#${ring}`;
const homeIdOf = (spaceId: string) => spaceId.slice(0, spaceId.lastIndexOf('#'));

/**
 * One door-less pseudo-space per OUTER ring of each unit, carrying the unit's pose (`placed: false` for an unplaced unit), which is
 * the form `placementSnap` takes. Ids are `<homeId>#<ring index>`.
 */
export function unitSnapSpaces(units: readonly UnitSnapUnit[]): HomePlanSpace[] {
  const out: HomePlanSpace[] = [];
  for (const u of units) outerRings(u.outline).forEach((ring, i) => out.push(ringSpace(spaceIdOf(u.id, i), ring, u.pose)));
  return out;
}

// ───────────────────────── pivot and grid ─────────────────────────

/**
 * The rotation pivot of a unit: the area centroid of its multi-polygon in the home frame (holes subtract; the vertex mean of the outer
 * rings when the area is degenerate; the origin for no outline). Pose rotations (`unitTurn`, the parallel and grid turns of
 * `snapUnit`) keep this point where it is.
 */
export function unitPivot(outline: MultiPoly2): Vec2 {
  let weight = 0, cx = 0, cz = 0;
  for (const poly of outline) {
    poly.forEach((ring, i) => {
      if (!finiteRing(ring)) return;
      const area = Math.abs(signedArea(ring as Vec2[]));
      if (!(area > 0)) return;
      const c = placementPivot(ring);
      const w = i === 0 ? area : -area;
      weight += w;
      cx += c[0] * w;
      cz += c[1] * w;
    });
  }
  if (weight > EPS) return [cx / weight, cz / weight];
  const points = outline.flatMap((poly) => (poly[0] ?? []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
  if (points.length === 0) return [0, 0];
  return [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length];
}

/** `pose` turned by `delta` radians (counter-clockwise on the plan) about the unit's pivot: the pivot keeps its building position. */
export const unitTurn = (pose: PlacementPose, outline: MultiPoly2, delta: number): PlacementPose =>
  rotateAbout(pose, placementToHome(pose, unitPivot(outline)), delta);

/**
 * The `rotationY` at which the unit's walls are square to the building grid, modulo a quarter turn, in (-45, 45] degrees: the dominant
 * wall direction of the outline (the length-weighted vote of `homeViewAngle`, here over every ring of the outline). A wall at plan
 * angle `w` (atan2(dz, dx)) in the home frame runs at `w - rotationY` in the building frame (`rotateY` turns clockwise for a positive
 * angle), so the walls are axis-aligned when `rotationY = w` (mod 90 degrees) and `w = -homeViewAngle` for the same home. 0 for no
 * wall or a perfect 45 degree tie.
 */
export function unitGridOffset(outline: MultiPoly2): number {
  let sx = 0, sy = 0, total = 0;
  for (const poly of outline) {
    for (const ring of poly) {
      if (!finiteRing(ring)) continue;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (!(len > EPS)) continue;
        const t = Math.atan2(dz, dx);
        sx += len * Math.cos(4 * t);
        sy += len * Math.sin(4 * t);
        total += len;
      }
    }
  }
  if (!(total > 0) || Math.hypot(sx, sy) < 1e-6 * total) return 0;
  return Math.atan2(sy, sx) / 4;
}

/**
 * The nearest rotation at which the walls are grid-square, `offset + k * 90 degrees` (`offset` = `unitGridOffset`), when `rotationY`
 * is within `tolerance` of it. `snapped` = the rotation is within the tolerance (it may already be exact). The result is not
 * normalised: it is `rotationY` moved by the error.
 */
export function gridSnapRotation(rotationY: number, offset = 0, tolerance = UNIT_GRID_TOLERANCE): { rotationY: number; snapped: boolean } {
  const r = placementNormaliseAngle(rotationY - offset);
  const k = Math.round(r / QUARTER);
  const err = r - k * QUARTER;
  if (!(Math.abs(err) <= tolerance + EPS)) return { rotationY, snapped: false };
  return { rotationY: rotationY - err, snapped: true };
}

// ───────────────────────── snap ─────────────────────────

/** What was engaged, to give the next call its hysteresis. */
export interface UnitSnapState {
  /** The dragged unit's outer ring that holds the wall pair; null = none. */
  ring: number | null;
  /** The `placementSnap` state of that ring. */
  place: PlacementSnapState | null;
  /** The 90 degree grid is engaged (no wall pair was). */
  grid: boolean;
}

export interface UnitSnapLine {
  kind: Exclude<PlacementSnapKind, 'door'>;
  /** The neighbour (home id) the snap relates to. */
  homeId: string;
  /** Building-frame segment to draw: the shared stretch of the two facing walls, on the dragged unit's wall. */
  a: Vec2;
  b: Vec2;
  /** Inner-face distance of the pair after the snap, metres. */
  distance?: number;
}

export interface UnitSnapInput {
  /** The dragged unit's home id (other units with this id are skipped). */
  id: string;
  /** Its home-frame outline. */
  outline: MultiPoly2;
  /** Pose at the start of the gesture: held gaps are measured here. */
  start: PlacementPose;
  /** The raw pose of the pointer, before any snap. */
  pose: PlacementPose;
  /** The other units of the same building level (and, later, a fixed exterior outline at the identity pose); unplaced ones are skipped. */
  others: readonly UnitSnapUnit[];
}

export interface UnitSnapOptions {
  /** Metres, see `placementSnapRadius`. */
  radius: number;
  /** false = no snapping at all. Default true. */
  enabled?: boolean;
  previous?: UnitSnapState | null;
  /** Default `UNIT_PARTY_BAND`. */
  band?: PlacementSnapBand;
  /** false = no 90 degree grid. Default true. */
  grid?: boolean;
}

export interface UnitSnapResult {
  /** `(x, z, rotationY)` = `(bx, bz, bRotationY)`. */
  pose: PlacementPose;
  snaps: UnitSnapLine[];
  state: UnitSnapState;
  /** The result differs from the raw pose. */
  snapped: boolean;
  /** The rotation was taken by the 90 degree grid (and no wall pair engaged). */
  gridSnapped: boolean;
}

interface Box {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** Bounding box of the rings under a pose; null when anything is not finite. */
function boxOf(rings: readonly (readonly Vec2[])[], pose: PlacementPose): Box | null {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      const [x, z] = placementToHome(pose, p);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return maxX >= minX ? { minX, minZ, maxX, maxZ } : null;
}

const boxesMeet = (a: Box, b: Box, grow: number) =>
  a.minX <= b.maxX + grow && b.minX <= a.maxX + grow && a.minZ <= b.maxZ + grow && b.minZ <= a.maxZ + grow;

const finitePose = (p: PlacementPose) => Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.rotationY);

interface RingHit {
  ring: number;
  pose: PlacementPose;
  snaps: UnitSnapLine[];
  place: PlacementSnapState;
  /** Length of the shared stretch of the wall pair (the first snap line), metres. */
  stretch: number;
}

/** Snaps the pointer pose of the dragged unit. See the module comment for the rules. */
export function snapUnit(input: UnitSnapInput, options: UnitSnapOptions): UnitSnapResult {
  const raw = input.pose;
  const prev = options.previous ?? null;
  const none: UnitSnapState = { ring: null, place: null, grid: false };
  const result = (pose: PlacementPose, snaps: UnitSnapLine[], state: UnitSnapState, gridSnapped: boolean): UnitSnapResult => ({
    pose, snaps, state, snapped: pose !== raw, gridSnapped,
  });
  const radius = options.radius;
  if (options.enabled === false || !Number.isFinite(radius) || radius <= 0 || !finitePose(raw) || !finitePose(input.start)) return result(raw, [], none, false);
  const rings = outerRings(input.outline);
  if (rings.length === 0) return result(raw, [], none, false);

  const band = options.band ?? UNIT_PARTY_BAND;
  const reach = radius + Math.max(band.max, band.hintMax) + PREFILTER_MARGIN;
  const pivot = unitPivot(input.outline);

  const neighbours: { unit: UnitSnapUnit; box: Box }[] = [];
  for (const unit of input.others) {
    if (unit.id === input.id || unit.pose === null || !finitePose(unit.pose)) continue;
    const r = outerRings(unit.outline);
    if (r.length === 0) continue;
    const box = boxOf(r, unit.pose);
    if (box) neighbours.push({ unit, box });
  }

  /** The wall pair of the best dragged ring at `pose` (the one that shares the longest stretch), or null. */
  const pairPass = (pose: PlacementPose): RingHit | null => {
    const own = boxOf(rings, pose);
    if (!own) return null;
    const near = neighbours.filter((n) => boxesMeet(own, n.box, reach)).map((n) => n.unit);
    if (near.length === 0) return null;
    const others = unitSnapSpaces(near);
    let best: RingHit | null = null;
    let kept: RingHit | null = null;
    rings.forEach((ring, i) => {
      const r = placementSnap(
        { space: ringSpace(spaceIdOf(input.id, i), ring, null), start: input.start, pose, others, connections: [], pivot },
        { radius, enabled: true, previous: prev !== null && prev.ring === i ? prev.place : null, band },
      );
      if (r.state.pairKey === null) return;
      const line = r.snaps[0];
      const hit: RingHit = {
        ring: i,
        pose: r.pose,
        snaps: r.snaps.filter((s): s is typeof s & { kind: UnitSnapLine['kind'] } => s.kind !== 'door').map((s) => ({ kind: s.kind, homeId: homeIdOf(s.spaceId), a: s.a, b: s.b, ...(s.distance !== undefined ? { distance: s.distance } : {}) })),
        place: r.state,
        stretch: line ? Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]) : 0,
      };
      if (prev !== null && prev.ring === i) kept = hit;
      if (!best || hit.stretch > best.stretch + 1e-6) best = hit;
    });
    // The ring that held the pair keeps it unless another one shares at least 20 % more (no flicker between near-equal rings).
    if (best && kept && best !== kept && (best as RingHit).stretch < (kept as RingHit).stretch * PLACEMENT_PAIR_SWITCH_RATIO) best = kept;
    return best;
  };

  // 1. A wall pair (parallel, then the held or party gap) decides the pose.
  const first = pairPass(raw);
  if (first) return result(first.pose, first.snaps, { ring: first.ring, place: first.place, grid: false }, false);

  // 2. No pair: the rotation goes to the 90 degree grid, and the grid-turned unit may then find a pair of its own.
  if (options.grid === false) return result(raw, [], none, false);
  const tolerance = UNIT_GRID_TOLERANCE * (prev?.grid ? PLACEMENT_SNAP_RELEASE : 1);
  const grid = gridSnapRotation(raw.rotationY, unitGridOffset(input.outline), tolerance);
  if (!grid.snapped) return result(raw, [], none, false);
  // an error below a nanoradian is no turn (the offset of an axis-aligned outline carries rounding noise)
  const turned: PlacementPose = Math.abs(grid.rotationY - raw.rotationY) <= EPS ? raw : { ...rotateAbout(raw, placementToHome(raw, pivot), grid.rotationY - raw.rotationY), rotationY: grid.rotationY };
  if (turned !== raw) {
    const second = pairPass(turned);
    if (second) return result(second.pose, second.snaps, { ring: second.ring, place: second.place, grid: false }, false);
  }
  return result(turned, [], { ring: null, place: null, grid: true }, turned !== raw);
}

// ───────────────────────── overlap marks ─────────────────────────

export interface UnitOverlapMark {
  /** The two home ids, `a < b`. */
  a: string;
  b: string;
  /** Overlap area, m2 (the bounding box overlap when `approximate`). */
  area: number;
  /** The overlap in the building frame (outer counter-clockwise, holes clockwise); empty when `approximate`. */
  polygons: MultiPoly2;
  /** The clipping failed on every grid and the bounding box overlap stands in for it. */
  approximate: boolean;
}

export interface UnitOverlapOptions {
  /** m2; marks need an overlap of MORE than this. Default `UNIT_OVERLAP_MARK_MIN_AREA`. */
  minArea?: number;
  /** Only the marks that involve this home id (the live highlight of the dragged unit). */
  involving?: string;
}

type PcRing = [number, number][];
type PcMulti = PcRing[][];

function toBuildingMulti(unit: UnitSnapUnit): { id: string; geometry: PcMulti; box: Box } | null {
  if (unit.pose === null || !finitePose(unit.pose) || outerRings(unit.outline).length === 0) return null;
  const pose = unit.pose;
  const geometry: PcMulti = [];
  for (const poly of unit.outline) {
    if (!poly[0] || !finiteRing(poly[0])) continue;
    const rings = poly.filter(finiteRing).map((ring) => {
      const pts = ring.map((p) => placementToHome(pose, p) as [number, number]);
      return [...pts, pts[0]!] as PcRing;
    });
    geometry.push(rings);
  }
  const box = boxOf(outerRings(unit.outline), pose);
  return box && geometry.length > 0 ? { id: unit.id, geometry, box } : null;
}

const snapGrid = (g: PcMulti, q: number): PcMulti => g.map((poly) => poly.map((ring) => ring.map(([x, z]) => [Math.round(x / q) * q, Math.round(z / q) * q] as [number, number])));

/** Intersection with the retry of `offsetRing` (a coarse grid of 0.1 then 1 micrometre); null when polygon-clipping throws on every grid. */
function intersect(a: PcMulti, b: PcMulti): PcMulti | null {
  try {
    return pc.intersection(a as never, b as never) as unknown as PcMulti;
  } catch {
    for (const q of [1e-7, 1e-6]) {
      try {
        return pc.intersection(snapGrid(a, q) as never, snapGrid(b, q) as never) as unknown as PcMulti;
      } catch {
        /* next grid */
      }
    }
    return null;
  }
}

/**
 * Where units overlap on ONE building level (pass the units of that level): a mark per overlapping pair with the overlap area and
 * polygon in the building frame. A placement warning only (spec section 7: "shown and saved with a warning"); it never changes any
 * area, and the marks are not subtracted from anything. Only overlaps above `minArea` count, so a sliver is silent and a party wall
 * (a gap, or a bare touch) never marks. Pure and deterministic: units are ordered by id and each pair is always clipped as (a, b)
 * with `a < b`, so the input order does not change a bit and both partners get the same mark. Unplaced units are skipped. A clipping
 * failure degrades to the bounding box overlap (`approximate`), it never throws.
 */
export function unitOverlapMarks(units: readonly UnitSnapUnit[], options: UnitOverlapOptions = {}): UnitOverlapMark[] {
  const minArea = options.minArea ?? UNIT_OVERLAP_MARK_MIN_AREA;
  const prepared = units.map(toBuildingMulti).filter((u): u is NonNullable<typeof u> => u !== null).sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  const out: UnitOverlapMark[] = [];
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const a = prepared[i]!, b = prepared[j]!;
      if (a.id === b.id) continue;
      if (options.involving !== undefined && a.id !== options.involving && b.id !== options.involving) continue;
      if (!boxesMeet(a.box, b.box, 0)) continue;
      const clipped = intersect(a.geometry, b.geometry);
      if (clipped === null) {
        const w = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
        const d = Math.min(a.box.maxZ, b.box.maxZ) - Math.max(a.box.minZ, b.box.minZ);
        if (w > 0 && d > 0 && w * d > minArea) out.push({ a: a.id, b: b.id, area: w * d, polygons: [], approximate: true });
        continue;
      }
      const polygons: MultiPoly2 = clipped
        .map((poly) => normalisePoly(poly.map((ring) => ring.slice(0, -1).map((p) => [p[0], p[1]] as Vec2))) as Poly2)
        .filter((poly) => poly.length > 0 && polyArea(poly) > 1e-9);
      const area = polygons.reduce((s, poly) => s + polyArea(poly), 0);
      if (area > minArea) out.push({ a: a.id, b: b.id, area, polygons, approximate: false });
    }
  }
  return out;
}

// ───────────────────────── history ─────────────────────────

export interface UnitPlacementTriple {
  bx: number;
  bz: number;
  bRotationY: number;
}

/** The pose of a stored placement: `(x, z, rotationY) = (bx, bz, bRotationY)`. */
export const unitPoseOf = (p: UnitPlacementTriple): PlacementPose => ({ x: p.bx, z: p.bz, rotationY: p.bRotationY });
/** The stored placement of a pose. */
export const unitPlacementOf = (pose: PlacementPose): UnitPlacementTriple => ({ bx: pose.x, bz: pose.z, bRotationY: pose.rotationY });

/** The history base of the units: id = home id, `placed` = the unit has a placement (null = not placed, pose zero). */
export function unitPlacementBase(units: readonly { id: string; placement: UnitPlacementTriple | null }[]): PlacementSpaceLike[] {
  return units.map((u) => ({ id: u.id, placed: u.placement !== null, x: u.placement?.bx ?? 0, z: u.placement?.bz ?? 0, rotationY: u.placement?.bRotationY ?? 0 }));
}

/**
 * The undo history of a layout session: `placementDraft`'s own (`placementCommit`, `placementUndo`, `PLACEMENT_HISTORY_CAP` steps,
 * nudge coalescing) over a draft keyed by home id. A draft entry equal to a placed unit's stored triple is no step; undo gives back
 * the earlier draft object, so a stored triple comes back bit for bit.
 */
export function createUnitPlacementHistory(units: readonly { id: string; placement: UnitPlacementTriple | null }[], initial: PlacementDraft = {}): PlacementHistory {
  return createPlacementHistory(initial, unitPlacementBase(units));
}
