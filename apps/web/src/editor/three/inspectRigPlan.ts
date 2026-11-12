import { itemDims, itemWallSegment, placedItemRotationY, wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { RunFade } from '../runs';
import type { CameraMode, InspectState } from '../editor.store';
import { compositionOfItem } from '../modularEditing';
import type { SheetSnap } from '../sheets/sheetSnap';
import type { CameraPose } from './cameraTransition';
import {
  boxCenter,
  cameraOutsideRoom,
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
  type Vec3,
  wallsCutAway,
} from './inspectCamera';

/** What the rig knows about the item(s) being inspected: the box, the anchor and the walls, derived from the scene. */
export interface InspectSubject {
  /** The oriented-box union of the item, or of every member of its composition. */
  box: InspectBox;
  anchor: PlacedItem['anchor'];
  wallInwardNormal: Vec2 | undefined;
  footprints: Vec2[][];
  /** Every inspected item: the target, or every member of its composition. INS-4 keeps these at alpha 1. */
  itemIds: string[];
  /** The room walls the inspected items hang on or are recessed in (INS-4: never cut away), sorted. */
  ownWalls: number[];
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
  fade: Pick<RunFade, 'walls' | 'layout'> | null = null,
): InspectSubject | null {
  const target = scene.items.find((item) => item.id === inspect.itemId);
  if (!target) return null;
  const composition = inspect.compositionId ? compositionOfItem(scene, inspect.itemId) : null;
  const memberIds = composition ? new Set(composition.modules.map((m) => m.itemId)) : null;
  const members = memberIds ? scene.items.filter((item) => memberIds.has(item.id)) : [target];
  const walls = wallsOf(room.floorPolygon);
  const boxes: InspectBox[] = [];
  const footprints: Vec2[][] = [];
  const own = new Set<number>();
  for (const item of members) {
    // CV3-03d: a wall is read through the one resolver. A run member hangs on its run frame's wall, so it is resolved with the run
    // layout: `fadeWall` names the ROOM wall of a member (or of a guest of one), also for a member that carries only `runId`.
    // A run member on an interior-wall face has no room wall: it owns none, and the face index must never be taken for a room wall.
    const layout = fade?.layout ?? null;
    const roomWall = fade?.walls.get(item.id);
    if (roomWall !== undefined) own.add(roomWall);
    else if (!(item.runId !== undefined && layout?.memberOf.get(item.id) === item.runId) && (item.anchor === 'WALL' || item.wallIndex !== undefined)) {
      const hung = itemWallSegment(item, room, layout, walls);
      if (hung) own.add(hung.index);
    }
    const size = itemDims(item, dims);
    if (!size) continue;
    const placed = { position: item.position, rotationY: placedItemRotationY(item, room.floorPolygon), size };
    boxes.push(itemBox(placed));
    footprints.push(itemFootprint(placed));
  }
  if (boxes.length === 0) return null;
  const wall = target.anchor === 'WALL' || target.runId !== undefined ? (itemWallSegment(target, room, fade?.layout ?? null, walls) ?? undefined) : undefined;
  return {
    box: unionBox(boxes),
    anchor: target.anchor,
    wallInwardNormal: wall?.inwardNormal,
    footprints,
    itemIds: members.map((item) => item.id),
    ownWalls: [...own].sort((a, b) => a - b),
  };
}

/** What the visual treatment of INS-4 does to the room shell for one camera position. */
export interface InspectShellTreatment {
  /** Walls that fade because the camera-to-item segment crosses them (never an own wall). */
  cutWalls: number[];
  /** The camera is outside the room (outside the floor polygon or above the ceiling). */
  outside: boolean;
  /** Hide the ceiling: the camera is outside and the item is not a ceiling item. */
  hideCeiling: boolean;
}

/**
 * INS-00 3.8: the shell treatment while inspecting. Pure; RoomShell calls it every frame with the live camera.
 * The wall segment test replaces the camera-facing wall fade (`nextWallVisibility`). Outside the room the test also uses the
 * four top corners of the box and the ceiling goes, except for a ceiling item, whose ceiling keeps the normal camera-height fade.
 */
export function inspectShellTreatment(
  subject: Pick<InspectSubject, 'box' | 'anchor' | 'ownWalls'>,
  camera: Vec3,
  walls: readonly InspectWall[],
  ceilingHeight: number,
): InspectShellTreatment {
  const outside = cameraOutsideRoom(camera, walls, ceilingHeight);
  const cutWalls = wallsCutAway(camera, boxCenter(subject.box), walls, ceilingHeight, subject.ownWalls, outside ? subject.box : undefined);
  return { cutWalls, outside, hideCeiling: outside && subject.anchor !== 'CEILING' };
}

export interface InspectPlanInput {
  scene: SceneDocument;
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>;
  dims: DimsMap;
  inspect: Pick<InspectState, 'itemId' | 'compositionId'>;
  /** The run layout of the scene (run members resolve their wall through it); null without runs. */
  fade?: Pick<RunFade, 'walls' | 'layout'> | null;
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
  const subject = inspectSubject(input.scene, input.room, input.dims, input.inspect, input.fade ?? null);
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
