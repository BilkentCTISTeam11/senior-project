import type { CapturedObject, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '@keyif/scene-engine';

type State = { room: RoomDocument | null; scene: SceneDocument | null };
const EMPTY: CapturedObject[] = [];
/** Item pose changes cannot affect scans: only presence of referenced replacement ids matters. */
export function createEffectiveCapturedSelector() {
  let previousRoom: RoomDocument | null = null;
  let previousEdits: SceneDocument['capturedEdits'];
  let previousItems: SceneDocument['items'] | undefined;
  let replacementKey = '';
  let result = EMPTY;
  return ({ room, scene }: State): CapturedObject[] => {
    const edits = scene?.capturedEdits;
    let key = replacementKey;
    if (edits !== previousEdits || scene?.items !== previousItems) {
      const referenced =
        edits?.flatMap((edit) => (edit.replacedByItemId ? [edit.replacedByItemId] : [])) ?? [];
      const ids = referenced.length ? new Set(scene?.items.map((item) => item.id)) : null;
      key = JSON.stringify(referenced.filter((id) => ids?.has(id)));
    }
    if (room !== previousRoom || edits !== previousEdits || key !== replacementKey) {
      const next = room
        ? effectiveCapturedObjects(room, { capturedEdits: edits, items: scene?.items ?? [] })
        : EMPTY;
      // The engine rebuilds edited objects; keep unaffected edited scans stable during a drag.
      if (room === previousRoom && key === replacementKey && edits !== previousEdits) {
        const oldEdits = new Map(previousEdits?.map((edit) => [edit.capturedId, edit]));
        const newEdits = new Map(edits?.map((edit) => [edit.capturedId, edit]));
        const oldObjects = new Map(result.map((object) => [object.id, object]));
        result = next.map((object) =>
          oldEdits.get(object.id) === newEdits.get(object.id)
            ? (oldObjects.get(object.id) ?? object)
            : object,
        );
      } else result = next;
    }
    previousRoom = room;
    previousEdits = edits;
    previousItems = scene?.items;
    replacementKey = key;
    return result;
  };
}

/** Shared between 3D, plan, toolbar and announcements. */
export const selectEffectiveCapturedObjects = createEffectiveCapturedSelector();
let hiddenRoom: RoomDocument | null = null;
let hiddenObjects = EMPTY;
let hidden = EMPTY;
export function selectHiddenCapturedObjects(state: State) {
  const objects = selectEffectiveCapturedObjects(state);
  if (state.room !== hiddenRoom || objects !== hiddenObjects) {
    const invisible = new Set(
      objects.filter((object) => !object.visible).map((object) => object.id),
    );
    hidden =
      state.room?.capturedObjects.filter((object) => object.visible && invisible.has(object.id)) ??
      EMPTY;
    hiddenRoom = state.room;
    hiddenObjects = objects;
  }
  return hidden;
}
