import {
  effectiveAnchor,
  captureKeyLabel,
  getCaptureKeyDef,
  toCaptureKey,
  type CapturedEdit,
  type CapturedObject,
  type SceneDocument,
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
