/**
 * CV2-12b — keeping wall items (and floor items standing against a wall) attached when a room is
 * resized. Pure and shared by the editor's `setRoom`/`load` and, later, the server fan-out.
 *
 * Owner decisions (2026-10-28): a wall item keeps its RELATIVE position along its wall
 * (`f = along_old / L_old` from the wall's start, in the wall's own frame); a curtain follows the
 * window (or, CV2-16g1b-3, the outer-wall door) it hung in front of; a wall too short for an item keeps it centred (never deleted, the
 * validator warns); a floor item standing against a wall (Q8) moves with that wall and slides
 * proportionally along it, every other floor item keeps its world position.
 */
import {
  type CurtainRail,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { openingOfRail, openingTakesCurtainRail, railAt } from './curtainRails';
import { footprintCorners, placedItemRotationY } from './geometry';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';
import { CURTAIN_CATEGORIES } from './mountRules';
import { WALL_LENGTH_EPSILON, wallCentreDistance, type ProductDims } from './validation';
import { alongWall, backFaceMidpoint, nearestMountWall } from './wallMount';
import { itemDims } from './itemDims';
import { runOwnedPredicate } from './runs/frame';

/** Metres: a correction smaller than this is not applied, so repeated calls are identity. */
export const REPROJECT_EPSILON = 1e-4;
/** Metres: a floor item whose back face is this close to a wall counts as standing against it. */
export const WALL_CONTACT_BAND = 0.05;
/** cos(~10 degrees): how squarely a floor item must face into the room to count as "against" a wall. */
const FACING_DOT = 0.985;

type Dims = Pick<ProductDims, 'width' | 'depth' | 'height' | 'categorySlug'>;
type ProductMap = ReadonlyMap<string, Dims>;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The item centre for a back face flush on `wall` at `along` metres from its start. Kept whole inside
 * the wall's ends; when the item is wider than the wall it is centred on it (the `max` in
 * `wallMountPoint` would pin it to the wall start instead). `gap` is extra room between wall and back face.
 */
export function wallItemPoint(
  wall: WallSegment,
  along: number,
  size: { width: number; depth: number },
  gap = 0,
): { x: number; z: number } {
  const t =
    size.width > wall.length + WALL_LENGTH_EPSILON
      ? wall.length / 2
      : Math.max(size.width / 2, Math.min(wall.length - size.width / 2, along));
  const out = size.depth / 2 + gap;
  return {
    x: wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * out,
    z: wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * out,
  };
}

const samePolygon = (a: readonly Vec2[], b: readonly Vec2[]) =>
  a.length === b.length &&
  a.every(([x, z], i) => Math.abs(x - b[i]![0]) < 1e-9 && Math.abs(z - b[i]![1]) < 1e-9);

const ceilingKey = (room: RoomDocument) =>
  JSON.stringify([room.ceilingHeight, room.ceilingAreas, room.ceilingFrame ?? null]);

const normalizeAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/**
 * The opening a curtain hung over. On a rail owned by an outer-wall DOOR (CV2-16g1b-3, `openingOfRail`) that door. Otherwise the window of
 * `openings` on `wallIndex` that overlaps the span `[from, to]` most (the rule rails and curtains always had, so a wide curtain on a window
 * rail stays with its window even when its centre lies beside a door), else the door whose span holds the curtain's centre, or null.
 * A curtain over a door follows the door when the room is resized (the room form keeps opening offsets), so it stays on its rail.
 */
function bestRailOpening(
  openings: readonly RoomOpening[],
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number,
  from: number,
  to: number,
): RoomOpening | null {
  const rail = railAt(rails, wallIndex, (from + to) / 2);
  const owner = rail ? openingOfRail(rail, openings) : null;
  if (owner?.type === 'DOOR') return owner;
  let best: RoomOpening | null = null;
  let bestOverlap = 0;
  for (const o of openings) {
    if (o.type !== 'WINDOW' || o.wallIndex !== wallIndex) continue;
    const overlap = Math.min(to, o.offset + o.width) - Math.max(from, o.offset);
    if (overlap > bestOverlap) {
      best = o;
      bestOverlap = overlap;
    }
  }
  if (best) return best;
  const centre = (from + to) / 2;
  return openings.find((o) => o.type === 'DOOR' && openingTakesCurtainRail(o) && o.wallIndex === wallIndex && centre >= o.offset && centre <= o.offset + o.width) ?? null;
}

/** Lowers `y` so the item's top stays under the lowest ceiling over its footprint (ceiling shrink). */
function clampUnderCeiling(room: RoomDocument, item: PlacedItem, dims: Dims, y: number): number {
  const rotationY = placedItemRotationY(item, ensureCounterClockwise(room.floorPolygon));
  const corners = footprintCorners({
    cx: item.position.x,
    cz: item.position.z,
    width: dims.width,
    depth: dims.depth,
    rotationY,
  });
  const ceiling = Math.min(
    ceilingElevationAt(room, item.position.x, item.position.z),
    ...corners.map(([x, z]) => ceilingElevationAt(room, x, z)),
  );
  return y + dims.height > ceiling + 1e-6 ? Math.max(0, ceiling - dims.height) : y;
}

function moved(item: PlacedItem, next: PlacedItem): PlacedItem {
  return Math.abs(item.position.x - next.position.x) > REPROJECT_EPSILON ||
    Math.abs(item.position.y - next.position.y) > REPROJECT_EPSILON ||
    Math.abs(item.position.z - next.position.z) > REPROJECT_EPSILON ||
    item.wallIndex !== next.wallIndex ||
    Math.abs(item.rotationY - next.rotationY) > 1e-9
    ? next
    : item;
}

/** A floor item standing with its back against one of `walls` (its front facing into the room). */
function wallBehind(
  item: PlacedItem,
  dims: Dims,
  walls: readonly WallSegment[],
): { wall: WallSegment; gap: number } | null {
  const fx = Math.sin(item.rotationY);
  const fz = Math.cos(item.rotationY);
  let best: { wall: WallSegment; gap: number } | null = null;
  for (const wall of walls) {
    if (fx * wall.inwardNormal[0] + fz * wall.inwardNormal[1] < FACING_DOT) continue;
    const along = alongWall(wall, item.position.x, item.position.z);
    if (along < 0 || along > wall.length) continue;
    const distance =
      (item.position.x - wall.start[0]) * wall.inwardNormal[0] +
      (item.position.z - wall.start[1]) * wall.inwardNormal[1];
    const gap = distance - dims.depth / 2;
    if (Math.abs(gap) > WALL_CONTACT_BAND) continue;
    if (!best || Math.abs(gap) < Math.abs(best.gap) - 1e-9) best = { wall, gap };
  }
  return best;
}

/**
 * Re-attaches wall items after a room edit. Order of use in the editor: this -> `pinFixedItems` ->
 * floor relevel -> `carryGuests`. Returns the same scene object when nothing moves.
 *
 * - Same wall count: a wall item on wall `i` goes to `f * newLength_i` along the new wall `i`, back face flush
 *   (a curtain in front of a window keeps its place relative to that window). Y is kept, but lowered under a
 *   shrunk ceiling.
 * - Different wall count (no index mapping): every wall item re-attaches to the nearest wall of the new room.
 * - A wall shorter than the item centres it (never deleted; validation says `WALL_TOO_SHORT`).
 * - A floor item against a wall (back within {@link WALL_CONTACT_BAND}, facing in) is carried to the moved wall
 *   keeping its gap and its relative position along it; same wall count only.
 */
export function reprojectWallItems(
  oldRoom: RoomDocument,
  newRoom: RoomDocument,
  scene: SceneDocument,
  products: ProductMap,
): SceneDocument {
  const oldPolygon = ensureCounterClockwise(oldRoom.floorPolygon);
  const newPolygon = ensureCounterClockwise(newRoom.floorPolygon);
  const geometryUnchanged = samePolygon(oldPolygon, newPolygon);
  const ceilingChanged = ceilingKey(oldRoom) !== ceilingKey(newRoom);
  if (geometryUnchanged && !ceilingChanged) return scene;

  const oldWalls = wallsOf(oldPolygon);
  const newWalls = wallsOf(newPolygon);
  const sameCount = oldWalls.length === newWalls.length;
  let changed = false;

  const runOwned = runOwnedPredicate(scene);
  const items = scene.items.map((item): PlacedItem => {
    // CV3: run members and their slot guests move only with their run (CV3-03 `applyRunPoses`, M2), never on their own.
    // MOD-1a §3.3: composition members move only with their group.
    if (runOwned(item) || item.compositionId !== undefined) return item;
    const dims = itemDims(item, products);
    if (!dims) return item;

    if (item.anchor === 'FLOOR') {
      if (geometryUnchanged || !sameCount) return item;
      const behind = wallBehind(item, dims, oldWalls);
      const wall = behind && newWalls[behind.wall.index];
      if (!behind || !wall) return item;
      const fraction = clamp01(
        alongWall(behind.wall, item.position.x, item.position.z) / behind.wall.length,
      );
      const point = wallItemPoint(wall, fraction * wall.length, dims, behind.gap);
      const turn = normalizeAngle(
        Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) -
          Math.atan2(behind.wall.inwardNormal[0], behind.wall.inwardNormal[1]),
      );
      const next = {
        ...item,
        rotationY: Math.abs(turn) > 1e-9 ? item.rotationY + turn : item.rotationY,
        position: { ...item.position, x: point.x, z: point.z },
      };
      const result = moved(item, next);
      if (result !== item) changed = true;
      return result;
    }

    if (item.anchor !== 'WALL') return item;

    let wall: WallSegment | undefined;
    let along: number;
    let wallIndex = item.wallIndex;
    const oldWall = item.wallIndex === undefined ? undefined : oldWalls[item.wallIndex];
    const sameWall = sameCount && oldWall !== undefined && newWalls[item.wallIndex!] !== undefined;
    if (sameWall) {
      wall = newWalls[item.wallIndex!]!;
      const oldAlong = alongWall(oldWall!, item.position.x, item.position.z);
      const link = CURTAIN_CATEGORIES.has(dims.categorySlug ?? '')
        ? bestRailOpening(
            oldRoom.openings,
            scene.curtainRails,
            item.wallIndex!,
            oldAlong - dims.width / 2,
            oldAlong + dims.width / 2,
          )
        : null;
      const window =
        link && newRoom.openings.find((o) => o.id === link.id && o.wallIndex === link.wallIndex);
      along = window
        ? window.offset + ((oldAlong - link.offset) / link.width) * window.width
        : clamp01(oldAlong / oldWall!.length) * wall.length;
    } else {
      // No index mapping (wall count changed, or the stored index has no wall): nearest wall to where it hung.
      const rotation = placedItemRotationY(item, oldPolygon);
      const centre: Vec2 = [item.position.x, item.position.z];
      const back = backFaceMidpoint(centre[0], centre[1], rotation, dims.depth);
      wall =
        nearestMountWall(newWalls, centre, back, dims.width) ??
        nearestMountWall(newWalls, centre, back, 0) ??
        undefined;
      if (!wall) return item;
      wallIndex = wall.index;
      along = alongWall(wall, item.position.x, item.position.z);
    }

    // Only the ceiling changed: keep the place on the wall, just re-check the height below.
    // AI-07 E6c: a curtain that hung from a rail stays at the rail standoff, like validation expects.
    const oldRailAlong = oldWall ? alongWall(oldWall, item.position.x, item.position.z) : along;
    const gap = wallCentreDistance(dims, scene, item, oldRailAlong) - dims.depth / 2;
    const point = geometryUnchanged
      ? { x: item.position.x, z: item.position.z }
      : wallItemPoint(wall, along, dims, gap);
    const placed: PlacedItem = {
      ...item,
      wallIndex,
      position: { ...item.position, x: point.x, z: point.z },
    };
    const y = clampUnderCeiling(newRoom, placed, dims, item.position.y);
    const result = moved(item, { ...placed, position: { ...placed.position, y } });
    if (result !== item) changed = true;
    return result;
  });
  return changed ? { ...scene, items } : scene;
}

/**
 * The load-time fallback when the previous room is unknown: only wall items that are detached from their wall
 * (`d > depth / 2 + tolerance`; a curtain on a rail: `|d - railLayerStandoff(its layer)| > tolerance`, so a front-layer curtain stays on its own line) or whose wall index has no
 * wall are repaired, by projection to that distance (flush, or the rail standoff) that keeps the item's place along the
 * wall (proportion is unrecoverable). Returns the same scene object when nothing moves.
 */
export function repairDetachedWallItems(
  room: RoomDocument,
  scene: SceneDocument,
  products: ProductMap,
  tolerance = 0.05,
): SceneDocument {
  const walls = wallsOf(ensureCounterClockwise(room.floorPolygon));
  let changed = false;
  const runOwned = runOwnedPredicate(scene);
  const items = scene.items.map((item): PlacedItem => {
    if (item.anchor !== 'WALL' || runOwned(item) || item.compositionId !== undefined) return item;
    const dims = itemDims(item, products);
    if (!dims) return item;
    const current = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    let wall = current;
    // AI-07 E6c: a curtain hanging from a rail on its wall belongs at the rail standoff, not flush (same rule as validation).
    let gap = 0;
    if (current) {
      const distance =
        (item.position.x - current.start[0]) * current.inwardNormal[0] +
        (item.position.z - current.start[1]) * current.inwardNormal[1];
      const expected = wallCentreDistance(dims, scene, item, alongWall(current, item.position.x, item.position.z));
      gap = expected - dims.depth / 2;
      if (expected > dims.depth / 2 ? Math.abs(distance - expected) <= tolerance : distance <= expected + tolerance) return item;
    } else {
      const centre: Vec2 = [item.position.x, item.position.z];
      const back = backFaceMidpoint(centre[0], centre[1], item.rotationY, dims.depth);
      wall =
        nearestMountWall(walls, centre, back, dims.width) ??
        nearestMountWall(walls, centre, back, 0) ??
        undefined;
    }
    if (!wall) return item;
    const point = wallItemPoint(wall, alongWall(wall, item.position.x, item.position.z), dims, gap);
    const result = moved(item, {
      ...item,
      wallIndex: wall.index,
      position: { ...item.position, x: point.x, z: point.z },
    });
    if (result !== item) changed = true;
    return result;
  });
  return changed ? { ...scene, items } : scene;
}
