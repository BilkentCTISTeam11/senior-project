import { effectiveOpeningKind, toCaptureKey, type RoomDocument, type RoomOpening, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../../capturedEdits';
import { WALKWAY_OBSTACLE_MAX_BASE_Y } from '../../designObstacles';
import { designOf, effectiveRoom } from '../../effectiveRoom';
import { footprintCorners, openingFrameFootprint } from '../../geometry';
import { wallsOf, type WallSegment } from '../../polygon';
import { structureWallCells } from '../../stairSolidObstacles';
import { isHangingWall, structureBottom, structureCorners } from '../../structures';
import { isCapturedFloorObstacle, type ProductDims } from '../../validation';
import { buildPieces, type Piece } from '../graph/measures';

export interface SpatialSolid {
  readonly id: string;
  readonly item: boolean;
  readonly floorObstacle: boolean;
  readonly polygon: readonly Vec2[];
  readonly bottomM: number;
  readonly topM: number;
}

export interface SpatialGeometry {
  readonly solids: readonly SpatialSolid[];
  readonly missingFloorIds: readonly string[];
  readonly missingVolumeIds: readonly string[];
  readonly pieces: ReturnType<typeof buildPieces>;
}

const finitePoint = (point: Vec2) => point.every(Number.isFinite);
const validSize = (piece: Piece) =>
  [piece.dims.width, piece.dims.depth, piece.dims.height].every((n) => Number.isFinite(n) && n > 0)
  && piece.shape.every(finitePoint) && Number.isFinite(piece.item.position.y);

/** Observed plan footprints and absolute height bands. The optional height analysis is advisory. */
export function spatialGeometry(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>): SpatialGeometry {
  const pieces = buildPieces(scene, room, products);
  const solids: SpatialSolid[] = [];
  const missingFloorIds: string[] = [];
  const missingVolumeIds: string[] = [];
  for (const item of scene.items) {
    const piece = pieces.get(item.id);
    if (!piece || !validSize(piece)) {
      pieces.delete(item.id);
      missingVolumeIds.push(item.id);
      if (item.anchor === 'FLOOR') missingFloorIds.push(item.id);
      continue;
    }
    if (!piece.rug) solids.push({ id: item.id, item: true, floorObstacle: piece.floor, polygon: piece.shape,
      bottomM: item.position.y, topM: item.position.y + piece.dims.height });
  }
  for (const item of effectiveCapturedObjects(room, scene)) {
    if (!item.visible) continue;
    const kind = toCaptureKey(item.category, undefined, item.rawCategory);
    if (kind === 'textiles.rug' || kind.startsWith('textiles.rug.')) continue;
    solids.push({ id: item.id, item: false, floorObstacle: isCapturedFloorObstacle(item),
      polygon: footprintCorners({ cx: item.position.x, cz: item.position.z, width: item.width, depth: item.depth, rotationY: item.rotationY }),
      bottomM: item.position.y, topM: item.position.y + item.height });
  }
  for (const structure of room.structures ?? []) {
    const bottomM = structureBottom(structure, room.ceilingHeight);
    const openings = room.structureOpenings?.filter((opening) => opening.structureId === structure.id &&
      ['DOOR', 'SLIDING_DOOR', 'PASSAGE'].includes(effectiveOpeningKind(opening))) ?? [];
    if (structure.kind === 'WALL' && structure.shape === 'RECT' && !isHangingWall(structure) && openings.length) {
      for (const [index, cell] of structureWallCells(structure, openings, bottomM, room.ceilingHeight).entries()) {
        solids.push({ id: `${structure.id}:${index}`, item: false, floorObstacle: cell.minY === 0, polygon: cell.polygon,
          bottomM: cell.minY, topM: cell.maxY });
      }
    } else {
      solids.push({ id: structure.id, item: false, floorObstacle: !isHangingWall(structure), polygon: structureCorners(structure),
        bottomM, topM: room.ceilingHeight });
    }
  }
  for (const [index, box] of designOf(effectiveRoom(room, scene)).obstacles.entries()) {
    solids.push({ id: `design:${box.zoneId}:${index}`, item: false, floorObstacle: box.baseY < WALKWAY_OBSTACLE_MAX_BASE_Y,
      polygon: box.footprint, bottomM: box.baseY, topM: box.topY });
  }
  solids.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { solids, missingFloorIds: missingFloorIds.sort(), missingVolumeIds: missingVolumeIds.sort(), pieces };
}

export const occupiesBand = (solid: SpatialSolid, bottomM: number, topM: number): boolean =>
  solid.bottomM < topM && solid.topM > bottomM;

export function wallOfOpening(polygon: readonly Vec2[], opening: RoomOpening): WallSegment | undefined {
  const wall = wallsOf(polygon)[opening.wallIndex];
  return wall && Number.isFinite(opening.offset) && opening.offset >= 0
    && Number.isFinite(opening.width) && opening.width > 0 && opening.offset + opening.width <= wall.length + 1e-6 ? wall : undefined;
}

/** Centre a plan strip on an existing opening without extrapolating unknown width. */
export function openingStrip(wall: WallSegment, opening: RoomOpening, widthM: number, depthM: number): Vec2[] {
  return openingFrameFootprint(wall, { ...opening, width: widthM, offset: opening.offset + (opening.width - widthM) / 2 }, depthM).corners;
}
