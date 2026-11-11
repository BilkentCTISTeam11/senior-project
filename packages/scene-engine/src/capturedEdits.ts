import { effectiveAnchor, getCaptureKeyDef, toCaptureKey } from '@keyif/scene-schema';
import type {
  CapturedEdit,
  CapturedObject,
  RoomDocument,
  SceneDocument,
} from '@keyif/scene-schema';

export function capturedPermissions(object: CapturedObject) {
  const role = getCaptureKeyDef(toCaptureKey(object.category, undefined, object.rawCategory))?.role;
  const item = role === 'item' || role === 'fixture';
  const anchor = effectiveAnchor(object);
  return {
    move: item && anchor === 'FLOOR',
    replace: item && ['FLOOR', 'WALL', 'CEILING'].includes(anchor),
  };
}

export function capturedEditFor(scene: SceneDocument, id: string): CapturedEdit | undefined {
  return scene.capturedEdits?.find((edit) => edit.capturedId === id);
}

/** O(n+m); unchanged objects retain their references. Translation uses the world frame. */
export function effectiveCapturedObjects(
  room: Pick<RoomDocument, 'capturedObjects'>,
  scene: Pick<SceneDocument, 'capturedEdits' | 'items'>,
): CapturedObject[] {
  if (!scene.capturedEdits?.length) return room.capturedObjects;
  const edits = new Map(scene.capturedEdits.map((edit) => [edit.capturedId, edit]));
  const itemIds = new Set(scene.items.map((item) => item.id));
  return room.capturedObjects.flatMap((object) => {
    const edit = edits.get(object.id);
    if (!edit) return [object];
    if (edit.replacedByItemId) {
      if (itemIds.has(edit.replacedByItemId)) return [];
      // A stale replacement ignores the whole edit: the original scan comes back.
      return [object];
    }
    return [
      {
        ...object,
        ...(edit.hidden === true ? { visible: false } : {}),
        ...(edit.colorHex ? { colorHex: edit.colorHex } : {}),
        ...(edit.move && capturedPermissions(object).move
          ? {
              position: {
                ...object.position,
                x: object.position.x + edit.move.dx,
                z: object.position.z + edit.move.dz,
              },
              rotationY: object.rotationY + edit.move.dRotationY,
            }
          : {}),
      },
    ];
  });
}
