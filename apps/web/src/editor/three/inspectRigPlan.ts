import { itemDims, itemWallSegment, placedItemRotationY, wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { CameraMode, InspectState } from '../editor.store';
import { compositionOfItem } from '../modularEditing';
import type { SheetSnap } from '../sheets/sheetSnap';
import type { CameraPose } from './cameraTransition';
import {
  type CanvasSize,
  enterPose,
  type InspectBox,
  type InspectEnter,
  inspectVisibleWindow,
  itemBox,
  itemFootprint,
  type InspectWall,
  unionBox,
  type Vec2,
} from './inspectCamera';

/** What the rig knows about the item(s) being inspected: the box, the anchor and the walls, derived from the scene. */
export interface InspectSubject {
  /** The oriented-box union of the item, or of every member of its composition. */
  box: InspectBox;
  anchor: PlacedItem['anchor'];
  wallInwardNormal: Vec2 | undefined;
  footprints: Vec2[][];
}

type DimsMap = Parameters<typeof itemDims>[1];

/**
 * INS-00 3.5: the box of the inspected item, or of its whole composition (the union of its members), from the product's
 * effective size (`itemDims`: a configured or stretched size included), the item's position and the rotation it is drawn
 * with. Never from the mesh. Null when the item or every size is missing.
 */
export function inspectSubject(
  scene: SceneDocument,
  room: Pick<RoomDocument, 'floorPolygon'>,
  dims: DimsMap,
  inspect: Pick<InspectState, 'itemId' | 'compositionId'>,
): InspectSubject | null {
  const target = scene.items.find((item) => item.id === inspect.itemId);
  if (!target) return null;
  const composition = inspect.compositionId ? compositionOfItem(scene, inspect.itemId) : null;
  const memberIds = composition ? new Set(composition.modules.map((m) => m.itemId)) : null;
  const members = memberIds ? scene.items.filter((item) => memberIds.has(item.id)) : [target];
  const walls = wallsOf(room.floorPolygon);
  const boxes: InspectBox[] = [];
  const footprints: Vec2[][] = [];
  for (const item of members) {
    const size = itemDims(item, dims);
    if (!size) continue;
    const placed = { position: item.position, rotationY: placedItemRotationY(item, room.floorPolygon), size };
    boxes.push(itemBox(placed));
    footprints.push(itemFootprint(placed));
  }
  if (boxes.length === 0) return null;
  const wall = target.anchor === 'WALL' ? (itemWallSegment(target, room, null, walls) ?? undefined) : undefined;
  return {
    box: unionBox(boxes),
    anchor: target.anchor,
    wallInwardNormal: wall?.inwardNormal,
    footprints,
  };
}

export interface InspectPlanInput {
  scene: SceneDocument;
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>;
  dims: DimsMap;
  inspect: Pick<InspectState, 'itemId' | 'compositionId'>;
  /** The live camera pose: where the azimuth is carried over from, and what exit returns to. */
  current: CameraPose;
  currentMode: CameraMode;
  canvas: CanvasSize;
  sheetSnap: SheetSnap | null;
  sheetOpen: boolean;
  /** The larger side of the room's bounds (m). */
  roomSpan: number;
}

export interface InspectPlan extends InspectEnter<CameraMode> {
  subject: InspectSubject;
  walls: InspectWall[];
}

/**
 * The inspect frame for the item, or null when it cannot be framed (a missing item or size, a non-finite or oversize
 * box, a canvas with no size). Pure: the rig calls it before `enterInspect` (so a null never flips the mode), again
 * when it enters, and for every re-fit.
 */
export function planInspect(input: InspectPlanInput): InspectPlan | null {
  const subject = inspectSubject(input.scene, input.room, input.dims, input.inspect);
  if (!subject) return null;
  const walls = wallsOf(input.room.floorPolygon).map((wall) => ({
    index: wall.index,
    start: wall.start,
    end: wall.end,
    inwardNormal: wall.inwardNormal,
  }));
  const entered = enterPose<CameraMode>({
    anchor: subject.anchor,
    box: subject.box,
    current: input.current,
    currentMode: input.currentMode,
    canvas: input.canvas,
    visible: inspectVisibleWindow(input.canvas, input.sheetSnap, input.sheetOpen),
    roomSpan: input.roomSpan,
    wallInwardNormal: subject.wallInwardNormal,
    walls,
    footprints: subject.footprints,
    ceilingHeight: input.room.ceilingHeight,
  });
  return entered ? { ...entered, subject, walls } : null;
}

const key = (n: number) => Math.round(n * 1e4) / 1e4;

/**
 * A value key of what the fit depends on (the box, the anchor, the wall normal): the rig re-fits when it changes (a rotate,
 * a variant or a replace that changes the size) and not for an unrelated scene change. Null with no subject.
 */
export function inspectSubjectKey(subject: InspectSubject | null): string | null {
  if (!subject) return null;
  const { box } = subject;
  return [...box.min, ...box.max, ...(subject.wallInwardNormal ?? [])].map(key).join(',') + `|${subject.anchor}`;
}
