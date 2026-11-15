import type { PlacedItem, RoomDocument, SceneDocument, Vec3 } from '@keyif/scene-schema';
import {
  clampFootprintClear,
  designOf,
  effectiveRoom,
  capturedBoxBackPoint,
  FLOOR_PLACEMENT,
  floorElevationAt,
  geometricSize,
  isHeightAdjustable,
  resolveFloorPlacement,
  productDimsOf,
  productKind,
  structureCorners,
  wallForCapturedBox,
  wallsOf,
} from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { joineryPlacementInput } from './designWalls/placementObstacles';
import { lowestCeilingOverFootprint } from './lowestCeilingOverItem';
import { clearAlong, wallHasRoomFor } from './wallSpans';

export interface PlacementPose {
  position: Pick<Vec3, 'x' | 'z'> & Partial<Pick<Vec3, 'y'>>;
  rotationY: number;
  /**
   * The scanned box's depth (a captured replacement passes its object, which has one). A wall box touches its wall with its BACK face, half a depth behind its
   * centre, so the wall is chosen from that point (`wallForCapturedBox`, the rule the matcher's hints use too). Without it the point is the pose centre.
   */
  depth?: number;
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
  // The scan's local +Z is its front (measured, M9-7a); a matched or replacing product's yaw is chosen by `resolveMatchYaw` (scene-engine matchYaw.ts)
  // and arrives here in `pose.rotationY`.
  let rotationY = pose?.rotationY ?? 0;
  let wallIndex: number | undefined;
  if (anchor === 'WALL') {
    const allWalls = wallsOf(room.floorPolygon);
    // Task 64: a wall whose free stretch a column or interior wall blocks for this item is not a candidate (all walls when none is).
    const usableWalls = allWalls.filter((wall) => wallHasRoomFor(wall, room.structures, size));
    const walls = usableWalls.length > 0 ? usableWalls : allWalls;
    // The nearest wall to the box's back face (the centre without a depth), the wall it faces on a tie (`wallForCapturedBox`, shared with the matcher's hints).
    // Without a pose (an ordinary add) the first candidate wall is used and nudged along it.
    const chosen = pose
      ? wallForCapturedBox(walls, capturedBoxBackPoint({ x: cx, z: cz, depth: pose.depth ?? 0, rotationY }), rotationY)!
      : { wall: walls[0]!, along: Math.min(walls[0]!.length, walls[0]!.length / 2 + (scene.items.length % 3) * 0.3) };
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
