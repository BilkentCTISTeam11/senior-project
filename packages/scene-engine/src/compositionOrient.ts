/**
 * MOD-9b (spec MOD-9 §3, binding §8.3) — orient-to-wall for a NEW modular storage group: the group turns so its back
 * (−Z of the anchor frame) faces a room wall and stands flush against it (with the MOD-7 7a-5 clearance, applied by the
 * caller's padded clamp). Used only by the editor's `addComposition` for a system of kind `STORAGE`; never at drop, move,
 * nudge, rotate or remove-module (a deliberate user turn must survive, MOD-FIX-01 C), and never for sofas.
 *
 * Its own module (not `compositions.ts`) because it judges candidates with `validation.ts` (`itemRoomIssues`), which
 * itself imports `compositions.ts`. Pure; no I/O.
 */
import type { Composition, ModularSystemRevPayload, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import {
  applyCompositionLayout,
  compositionSpotProbe,
  layoutComposition,
  normaliseAngle,
  rotateComposition,
  type CompositionSpotProbe,
} from './compositions';
import { distancePointToSegment } from './geometry';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';
import { itemRoomChecker, type IssueCode, type ProductDims } from './validation';

/** §8.3: only walls within this of the room axes (1°) are oriented to; the clamp works on the axis-aligned rectangle. */
export const STORAGE_WALL_AXIS_TOLERANCE = Math.PI / 180;

/** Step of the search along a wall, metres (as `findCompositionSpot`'s grid). */
const ALONG_STEP = 0.1;

/** How far inside the wall line the searched rectangle stands; the caller's clamp then snaps it flush (with the clearance). */
const INSET = 1e-6;

/** §8.3: a candidate stretch is skipped when a member would get one of these (the validation codes, judged by validation). */
export const STORAGE_SKIP_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>(['OPENING_FRAME_COLLISION', 'DOOR_SWING']);

/** {@link orientedStorageSpot}'s answer: the new anchor pose. `corner` is true when an L group stands in a room corner. */
export interface StorageWallSpot {
  position: { x: number; z: number };
  rotationY: number;
  corner: boolean;
}

const axisAligned = (wall: WallSegment): boolean => {
  const off = Math.abs(Math.atan2(wall.dir[1], wall.dir[0])) % (Math.PI / 2);
  return Math.min(off, Math.PI / 2 - off) <= STORAGE_WALL_AXIS_TOLERANCE;
};

/** The wall's inward normal snapped to the nearest room axis (the clamp and the search work on axis-aligned rectangles). */
const axisNormal = (wall: WallSegment): Vec2 =>
  Math.abs(wall.inwardNormal[0]) >= Math.abs(wall.inwardNormal[1])
    ? [Math.sign(wall.inwardNormal[0]), 0]
    : [0, Math.sign(wall.inwardNormal[1])];

/** The anchor rotation whose front (+Z) points along `n` (so its back faces the wall): `mountOnWall`'s formula. */
const facing = (n: Vec2): number => normaliseAngle(Math.atan2(n[0], n[1]));

/** `[along, across]` coordinate helpers of an axis-aligned wall: `across` is measured along the inward normal. */
const frameOf = (wall: WallSegment) => {
  const n = axisNormal(wall);
  const alongX = n[0] === 0;
  const along = (p: Vec2): number => (alongX ? p[0] : p[1]);
  const lo = Math.min(along(wall.start), along(wall.end));
  const hi = Math.max(along(wall.start), along(wall.end));
  // The wall's line coordinate on the normal axis (the mean, so a wall within 1° of the axis counts as on the axis).
  const line = alongX ? (wall.start[1] + wall.end[1]) / 2 : (wall.start[0] + wall.end[0]) / 2;
  return { n, alongX, lo, hi, line };
};

/** Back direction (−Z) of each laid-out member of `comp`. */
function backDirections(comp: Composition, rev: ModularSystemRevPayload): Vec2[] {
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) return [];
  return [...layout.transforms.values()].map(({ rotationY: t }) => [-Math.sin(t), -Math.cos(t)] as Vec2);
}

/** The second back direction of an L group (a member's back perpendicular to the anchor's), or null for a straight run. */
function secondBack(comp: Composition, rev: ModularSystemRevPayload, head: Vec2): Vec2 | null {
  for (const b of backDirections(comp, rev)) if (Math.abs(b[0] * head[0] + b[1] * head[1]) < 1e-6) return b;
  return null;
}

/** The rectangle centre (on the normal axis) of a rectangle flush to `wall` (its back side on the wall line, `INSET` inside). */
const acrossCentre = (frame: ReturnType<typeof frameOf>, probe: CompositionSpotProbe): number => {
  const halfAcross = frame.alongX ? probe.half.d : probe.half.w;
  const sign = frame.alongX ? frame.n[1] : frame.n[0];
  return frame.line + sign * (halfAcross + INSET);
};

/**
 * MOD-9b §8.3: where a NEW storage group stands with its back to a wall, or null when no wall works (the caller then uses
 * today's placement, `findCompositionSpot`, unchanged).
 *
 * `scene` holds the group's member items (their poses are rewritten here per candidate) and everything else in the room;
 * `comp` is the new group (any position and rotation); `dims` the productId-keyed product dims (`dimsOf`); `start` where the
 * caller would otherwise centre the group. Walls are the room's segments within 1° of the room axes, nearest to `start`
 * first. For each wall the group is turned about its member centre so its anchor's back faces the wall (`mountOnWall`'s
 * rotation), then the stretch along that wall is searched outward from `start`'s projection (`ALONG_STEP`) for a spot whose
 * rectangle lies flush to the wall and within its ends and passes `findCompositionSpot`'s fit test
 * ({@link compositionSpotProbe}: inside the room, clear of floor items, columns and interior walls) and validation's own
 * opening-frame and door-swing checks for every member (`itemRoomIssues`). The caller then clamps the result with the
 * padded placement rectangle (MOD-7 7a-5), which leaves it `MODULAR_WALL_CLEARANCE` off the wall.
 *
 * L groups (a member's back perpendicular to the anchor's, e.g. a `CORNER_UNIT` run): first every convex room corner whose
 * two walls meet at 90° and match the group's handedness (the head arm's back on one wall, the other arm's back on the
 * neighbouring wall) is tried, the corner nearest `start` first, with the group's rectangle flush to both walls; when none
 * fits, the head arm alone is oriented as for a straight run.
 *
 * `options.accept` (MOD-9b review): a final say on each spot that passed; returning false continues the search with the
 * next one. The editor uses it to re-check the spot after its clamp, whose wall snap may slide the group up to 12 cm (into a
 * corner) and so into an opening frame or a door swing.
 *
 * Limitations (v1): slanted walls are never oriented to, and a wall up to 1° off the axis is treated as on the axis, so
 * the group loses a few cm at one end of it; a curved or reflex corner is not a corner; WALL-anchored items (radiators,
 * wall shelves) are not obstacles (validation then reports `ITEM_OVERLAP` as a WARNING); members missing from `scene` are
 * not checked against openings.
 */
export function orientedStorageSpot(
  scene: SceneDocument,
  room: RoomDocument,
  comp: Composition,
  rev: ModularSystemRevPayload,
  dims: ReadonlyMap<string, ProductDims>,
  start: { x: number; z: number },
  options: { accept?: (spot: StorageWallSpot) => boolean } = {},
): StorageWallSpot | null {
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const candidates = walls
    .filter(axisAligned)
    .map((wall) => ({ wall, distance: distancePointToSegment([start.x, start.z], wall.start, wall.end) }))
    .sort((a, b) => a.distance - b.distance)
    .map((c) => c.wall);
  if (!candidates.length) return null;

  const memberIds = comp.modules.map((m) => m.itemId);
  const others = (scene.compositions ?? []).filter((c) => c.id !== comp.id);
  const check = itemRoomChecker(room, scene, dims);
  /** Validation's opening-frame / door-swing verdict for the group with its anchor at `turned` + the given position. */
  const blocked = (turned: Composition, position: { x: number; z: number }): boolean => {
    const at: Composition = { ...turned, position };
    const laid = applyCompositionLayout({ ...scene, compositions: [...others, at] }, at.id, rev, room);
    return check(laid, memberIds).some((i) => STORAGE_SKIP_CODES.has(i.code));
  };
  const turnedTo = (wall: WallSegment): Composition =>
    rotateComposition(comp, rev, normaliseAngle(facing(axisNormal(wall)) - comp.rotationY));
  /** The anchor position for a rectangle centred at `(cx, cz)` when it fits and is not blocked, else null. */
  const tryAt = (turned: Composition, probe: CompositionSpotProbe, cx: number, cz: number) => {
    if (!probe.fits(cx, cz)) return null;
    const position = { x: cx - probe.offset.x, z: cz - probe.offset.z };
    return blocked(turned, position) ? null : position;
  };

  // L groups: a convex 90° room corner with the group's handedness first, nearest corner to `start` first.
  const head0 = axisNormal(candidates[0]!);
  if (secondBack(turnedTo(candidates[0]!), rev, [-head0[0], -head0[1]]) !== null) {
    const corners: { wall: WallSegment; other: WallSegment; vertex: Vec2 }[] = [];
    for (const wall of candidates) {
      const n1 = axisNormal(wall);
      const back2 = secondBack(turnedTo(wall), rev, [-n1[0], -n1[1]]);
      if (!back2) continue;
      const prev = walls[(wall.index - 1 + walls.length) % walls.length]!;
      const next = walls[(wall.index + 1) % walls.length]!;
      for (const [other, convex, vertex] of [
        [prev, cross(prev.dir, wall.dir) > 0, wall.start],
        [next, cross(wall.dir, next.dir) > 0, wall.end],
      ] as const) {
        if (!convex || !axisAligned(other)) continue;
        // Handedness: the other arm's back faces this neighbour (its back direction is the neighbour's outward normal).
        const n2 = axisNormal(other);
        if (Math.abs(n2[0] + back2[0]) > 1e-6 || Math.abs(n2[1] + back2[1]) > 1e-6) continue;
        corners.push({ wall, other, vertex });
      }
    }
    corners.sort((a, b) => Math.hypot(a.vertex[0] - start.x, a.vertex[1] - start.z) - Math.hypot(b.vertex[0] - start.x, b.vertex[1] - start.z));
    for (const { wall, other } of corners) {
      const turned = turnedTo(wall);
      const probe = compositionSpotProbe(scene, room, turned, rev, dims);
      if (!probe) continue;
      const f1 = frameOf(wall);
      const c1 = acrossCentre(f1, probe);
      const c2 = acrossCentre(frameOf(other), probe);
      const [cx, cz] = f1.alongX ? [c2, c1] : [c1, c2];
      const position = tryAt(turned, probe, cx, cz);
      const spot = position && { position, rotationY: turned.rotationY, corner: true };
      if (spot && (!options.accept || options.accept(spot))) return spot;
    }
  }

  // A straight run (or an L whose corner did not work): the head arm's back to the nearest wall that has room.
  for (const wall of candidates) {
    const turned = turnedTo(wall);
    const probe = compositionSpotProbe(scene, room, turned, rev, dims);
    if (!probe) continue;
    const frame = frameOf(wall);
    const halfAlong = frame.alongX ? probe.half.w : probe.half.d;
    const min = frame.lo + halfAlong;
    const max = frame.hi - halfAlong;
    if (min > max + 1e-9) continue;
    const across = acrossCentre(frame, probe);
    const from = Math.min(Math.max(frame.alongX ? start.x : start.z, min), max);
    for (const along of alongOrder(from, min, max)) {
      const [cx, cz] = frame.alongX ? [along, across] : [across, along];
      const position = tryAt(turned, probe, cx, cz);
      const spot = position && { position, rotationY: turned.rotationY, corner: false };
      if (spot && (!options.accept || options.accept(spot))) return spot;
    }
  }
  return null;
}

const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];

/** Positions along a wall outward from `from` in `ALONG_STEP` steps, both ends of `[min, max]` included. */
function alongOrder(from: number, min: number, max: number): number[] {
  const out = [from];
  const steps = Math.ceil((max - min) / ALONG_STEP) + 1;
  for (let k = 1; k <= steps; k++) {
    if (from - k * ALONG_STEP >= min - 1e-9) out.push(from - k * ALONG_STEP);
    if (from + k * ALONG_STEP <= max + 1e-9) out.push(from + k * ALONG_STEP);
  }
  // The exact ends (flush into the corners), nearest first.
  for (const end of Math.abs(from - min) <= Math.abs(max - from) ? [min, max] : [max, min])
    if (!out.some((v) => Math.abs(v - end) < 1e-9)) out.push(end);
  return out;
}
