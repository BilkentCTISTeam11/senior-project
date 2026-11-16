import {
  CONFIG_MODULE_ANCHOR,
  type KitchenRun,
  type PlacedItem,
  type PlacedItemConfig,
  type RoomDocument,
  type SceneDocument,
  type Vec3,
} from '@keyif/scene-schema';
import {
  itemWallSegment,
  layoutRuns,
  runMemberRotation,
  type TemplateCatalogEntry,
  clampFootprintClear,
  designOf,
  effectiveRoom,
  FLOOR_PLACEMENT,
  floorElevationAt,
  geometricSize,
  isHeightAdjustable,
  resolveFloorPlacement,
  productDimsOf,
  productKind,
  structureCorners,
  wallsOf,
} from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { joineryPlacementInput } from './designWalls/placementObstacles';
import { lowestCeilingOverFootprint } from './lowestCeilingOverItem';
import { clearAlong, wallHasRoomFor } from './wallSpans';

export interface PlacementPose {
  position: Pick<Vec3, 'x' | 'z'> & Partial<Pick<Vec3, 'y'>>;
  rotationY: number;
}

/** Pure placement defaults shared by add and captured replacement; caller supplies identity. */
export function buildPlacedItem(
  roomFacts: RoomDocument,
  scene: SceneDocument,
  product: EditorProduct,
  pose?: PlacementPose,
): Omit<PlacedItem, 'id'> {
  // LV-8 ADR-1 §3.4: placement reads the room as designed (designed rises are levels; the same object without a layer).
  const room = effectiveRoom(roomFacts, scene);
  const size = geometricSize(product);
  const anchor = product.anchorType;
  const xs = room.floorPolygon.map(([x]) => x),
    zs = room.floorPolygon.map(([, z]) => z);
  let cx =
    pose?.position.x ?? (Math.min(...xs) + Math.max(...xs)) / 2 + (scene.items.length % 3) * 0.3;
  let cz =
    pose?.position.z ?? (Math.min(...zs) + Math.max(...zs)) / 2 + (scene.items.length % 2) * 0.3;
  // Captured rotationY comes from the object local X axis (normalizeCapture); product GLB front is assumed +Z.
  // Whether scan-box yaw also describes the semantic front is an open phone-QA question; no offset is guessed.
  let rotationY = pose?.rotationY ?? 0;
  let wallIndex: number | undefined;
  if (anchor === 'WALL') {
    const allWalls = wallsOf(room.floorPolygon);
    // Task 64: a wall whose free stretch a column or interior wall blocks for this item is not a candidate (all walls when none is).
    const usableWalls = allWalls.filter((wall) => wallHasRoomFor(wall, room.structures, size));
    const walls = usableWalls.length > 0 ? usableWalls : allWalls;
    // Project onto each segment, then choose the nearest one with stable tie-breaking.
    const candidates = walls.map((wall) => {
      const along = pose
        ? Math.max(
            0,
            Math.min(
              wall.length,
              (cx - wall.start[0]) * wall.dir[0] + (cz - wall.start[1]) * wall.dir[1],
            ),
          )
        : Math.min(wall.length, wall.length / 2 + (scene.items.length % 3) * 0.3);
      const x = wall.start[0] + wall.dir[0] * along,
        z = wall.start[1] + wall.dir[1] * along;
      const angle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
      const angularDistance = Math.abs(
        Math.atan2(Math.sin(rotationY - angle), Math.cos(rotationY - angle)),
      );
      return { wall, along, distance: Math.hypot(cx - x, cz - z), angularDistance };
    });
    const chosen = pose
      ? candidates.reduce((best, next) => {
          if (next.distance < best.distance - 1e-9) return next;
          if (
            Math.abs(next.distance - best.distance) <= 1e-9 &&
            next.angularDistance < best.angularDistance
          )
            return next;
          return best;
        })
      : candidates[0]!;
    const { wall } = chosen;
    // Task 64: then moved out of the stretches a column or interior wall blocks (no `from`: nearest allowed).
    const along = clearAlong(
      wall,
      room.structures,
      size,
      Math.max(Math.min(size.width / 2, wall.length / 2), Math.min(wall.length - size.width / 2, chosen.along)),
    );
    wallIndex = wall.index;
    cx = wall.start[0] + wall.dir[0] * along + (wall.inwardNormal[0] * size.depth) / 2;
    cz = wall.start[1] + wall.dir[1] * along + (wall.inwardNormal[1] * size.depth) / 2;
    rotationY = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
  } else {
    // Task 64: a new item dropped on a column or interior wall lands beside it (no `from`: the nearest free position). Rugs are
    // exempt like `STRUCTURE_COLLISION`; a ceiling item avoids them too (they reach the ceiling).
    const obstacles =
      productKind(productDimsOf(product), anchor) === 'rug' ? [] : (room.structures ?? []).map((s) => structureCorners(s));
    const clamped = clampFootprintClear({ cx, cz, width: size.width, depth: size.depth, rotationY }, room.floorPolygon, {
      obstacles,
    });
    cx = clamped.cx;
    cz = clamped.cz;
  }
  // The lowest ceiling over the item's footprint (LV-5e), the same rule the validator applies.
  const maxY = Math.max(
    0,
    lowestCeilingOverFootprint(room, cx, cz, size, rotationY) - size.height,
  );
  const y =
    anchor === 'CEILING'
      ? maxY
      : anchor === 'WALL'
        ? isHeightAdjustable({ ...product, anchor })
          ? Math.max(0, Math.min(pose?.position.y ?? 1.4, maxY))
          : maxY
        : anchor === 'FLOOR' && (room.raisedAreas?.length || designOf(room).obstacles.length > 0)
          ? // LV-8h step 3 (row 9): after the clamp, the level the footprint fits; the small automatic slide (attracted to a riser
            // within the magnet range) as for a new item. A flat room: `floorElevationAt` as before.
            (() => {
              const placed = resolveFloorPlacement({
                room,
                footprint: { cx, cz, width: size.width, depth: size.depth, rotationY },
                attract: true,
                slideBudget: FLOOR_PLACEMENT.MAGNET_RANGE,
                ...(productKind(productDimsOf(product), anchor) === 'rug' ? { ignoreStructures: true } : {}),
                // LV-8f §3.4: the design's joinery boxes (and the item's real height) block the replacement's position too.
                ...joineryPlacementInput(room, size.height),
              });
              [cx, cz] = placed.position;
              // A footprint that fits no level (and cannot be slid onto one) keeps the centre rule it always had: this is a
              // replacement of a scanned object (its pose is the scan's), so a straddler is neither lifted nor buried anew; the
              // validator reports STEP_STRADDLE either way. (Spec says the lowest level; the existing test pins the centre rule.)
              return placed.reason === 'BLOCKED_STRADDLE' ? floorElevationAt(room, cx, cz) : placed.y;
            })()
          : floorElevationAt(room, cx, cz);
  return {
    productId: product.id,
    variantId: null,
    assetVersion: product.asset?.version ?? 1,
    position: { x: cx, y, z: cz },
    rotationY,
    anchor,
    origin: 'MANUAL',
    ...(wallIndex !== undefined ? { wallIndex } : {}),
  };
}

/**
 * CV3-05a §5.2 `buildRunMember` (the 03d hand-off): a new member of `run`. Its anchor is the module type's
 * (`CONFIG_MODULE_ANCHOR`), its rotation the run's facing (`runMemberRotation`, MJ3), and its position a finite
 * provisional pose on the run's own frame wall (`itemWallSegment`, never `walls[wallIndex]`); the commit's
 * `applyRunPoses` writes the real pose.
 */
export function buildRunMember(
  room: Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>,
  run: KitchenRun,
  product: { id: string; asset?: { version: number } | null },
  entry: Pick<TemplateCatalogEntry, 'moduleType'>,
  config: PlacedItemConfig,
  runOffset: number,
  id: string,
): PlacedItem {
  const layout = layoutRuns(room as RoomDocument, { items: [], kitchenRuns: [run] });
  const wall = itemWallSegment({ id, runId: run.id }, room, { runs: layout.runs, memberOf: new Map([[id, run.id]]) });
  const along = run.inset + runOffset + config.width / 2;
  const u = wall ? (run.fixedEnd === 'END' ? wall.length - along : along) : 0;
  const x = wall ? wall.start[0] + wall.dir[0] * u + (wall.inwardNormal[0] * config.depth) / 2 : 0;
  const z = wall ? wall.start[1] + wall.dir[1] * u + (wall.inwardNormal[1] * config.depth) / 2 : 0;
  return {
    id,
    productId: product.id,
    variantId: null,
    assetVersion: product.asset?.version ?? 1,
    position: { x: Number.isFinite(x) ? x : 0, y: 0, z: Number.isFinite(z) ? z : 0 },
    rotationY: runMemberRotation(room, run),
    anchor: CONFIG_MODULE_ANCHOR[entry.moduleType],
    origin: 'MANUAL',
    runId: run.id,
    runOffset,
    config,
  };
}
