import {
  effectiveAnchor,
  captureKeyLabel,
  getCaptureKeyDef,
  toCaptureKey,
  type CapturedEdit,
  type CapturedObject,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { clampFootprintToPolygon } from '@keyif/scene-engine';

/** World-frame deltas always refer to the raw scan, including after rotation. */
export function clampCapturedMove(
  room: RoomDocument,
  raw: CapturedObject,
  move: NonNullable<CapturedEdit['move']>,
): NonNullable<CapturedEdit['move']> {
  const { cx, cz } = clampFootprintToPolygon(
    {
      cx: raw.position.x + move.dx,
      cz: raw.position.z + move.dz,
      width: raw.width,
      depth: raw.depth,
      rotationY: raw.rotationY + move.dRotationY,
    },
    room.floorPolygon,
  );
  return {
    ...move,
    dx: Math.round((cx - raw.position.x) * 1000) / 1000 || 0,
    dz: Math.round((cz - raw.position.z) * 1000) / 1000 || 0,
  };
}

export function capturedPermissions(object: CapturedObject) {
  const role = getCaptureKeyDef(toCaptureKey(object.category, undefined, object.rawCategory))?.role;
  const item = role === 'item' || role === 'fixture';
  const anchor = effectiveAnchor(object);
  return {
    move: item && anchor === 'FLOOR',
    replace: item && ['FLOOR', 'WALL', 'CEILING'].includes(anchor),
  };
}

/** Undefined fields clear overrides; zero moves and false hides are canonical absence. */
export function withCapturedEdit(
  scene: SceneDocument,
  id: string,
  patch: Partial<Omit<CapturedEdit, 'capturedId'>> | null,
): SceneDocument {
  const previous = scene.capturedEdits?.find((edit) => edit.capturedId === id);
  const edit: CapturedEdit =
    patch === null ? { capturedId: id } : { ...previous, capturedId: id, ...patch };
  if (!edit.hidden) delete edit.hidden;
  if (!edit.colorHex) delete edit.colorHex;
  if (!edit.replacedByItemId || !scene.items.some((item) => item.id === edit.replacedByItemId))
    delete edit.replacedByItemId;
  if (!edit.move || (!edit.move.dx && !edit.move.dz && !edit.move.dRotationY)) delete edit.move;
  const populated = Object.keys(edit).length > 1;
  if (JSON.stringify(previous) === JSON.stringify(populated ? edit : undefined)) return scene;
  const edits = scene.capturedEdits?.filter((candidate) => candidate.capturedId !== id) ?? [];
  if (populated) edits.push(edit);
  const next = { ...scene };
  if (edits.length) next.capturedEdits = edits;
  else delete next.capturedEdits;
  return next;
}

export function capturedLabel(object: CapturedObject, locale: string) {
  return captureKeyLabel(
    toCaptureKey(object.category, undefined, object.rawCategory),
    locale.startsWith('tr') ? 'tr' : 'en',
  );
}
