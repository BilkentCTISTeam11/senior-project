/**
 * CV3-01a Part B — removing items from a scene without leaving dangling custom-furniture references: an item goes
 * together with its slot guests, a kitchen run left without items is dropped, and so is a corner that joined it.
 * Lighting references to removed items stay (as with the raw filter before; they are not CV3 content). Used where a scene is narrowed
 * for someone else (the public share shows published products only).
 */
import type { SceneDocument } from '@keyif/scene-schema';

export function filterSceneItems<S extends Pick<SceneDocument, 'items' | 'kitchenRuns'>>(
  scene: S,
  keep: (item: SceneDocument['items'][number]) => boolean,
): S {
  let items = scene.items.filter(keep);
  // Slot guests follow their host; repeat so a guest of a removed guest goes too (a stored scene may nest them).
  for (;;) {
    const ids = new Set(items.map((item) => item.id));
    const next = items.filter((item) => !item.slot || ids.has(item.slot.hostItemId));
    if (next.length === items.length) break;
    items = next;
  }
  if (!scene.kitchenRuns) return { ...scene, items };
  const runs = new Set(items.flatMap((item) => (item.runId !== undefined ? [item.runId] : [])));
  // A corner that joined a dropped run is removed with it.
  const kitchenRuns = scene.kitchenRuns
    .filter((run) => runs.has(run.id))
    .map((run) => (run.corner && !runs.has(run.corner.runId) ? (({ corner: _corner, ...rest }) => rest)(run) : run));
  return { ...scene, items, kitchenRuns };
}
