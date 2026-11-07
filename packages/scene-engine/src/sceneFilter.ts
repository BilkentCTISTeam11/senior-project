/**
 * CV3-01a Part B — removing items from a scene without leaving dangling custom-furniture references: an item goes
 * together with its slot guests, a kitchen run left without items is dropped, and so is a corner that joined it.
 * Lighting references to removed items stay (as with the raw filter before; they are not CV3 content). Used where a scene is narrowed
 * for someone else (the public share shows published products only). MOD-1a §4.2: a modular group that loses a member
 * is dissolved into loose items.
 */
import type { SceneDocument } from '@keyif/scene-schema';

export function filterSceneItems<S extends Pick<SceneDocument, 'items' | 'kitchenRuns' | 'compositions'>>(
  scene: S,
  keep: (item: SceneDocument['items'][number]) => boolean,
): S {
  return withoutBrokenCompositions(scene, filterCustomFurniture(scene, keep));
}

/**
 * MOD-1a §4.2, after the slot cascade: a composition that lost any member is dropped and the survivors lose their
 * `compositionId` (they become loose items); a composition that lost none is kept, also when it has issues.
 */
function withoutBrokenCompositions<S extends Pick<SceneDocument, 'items' | 'compositions'>>(original: S, filtered: S): S {
  if (!original.compositions) return filtered;
  const kept = new Set(filtered.items.map((item) => item.id));
  const removed = new Set(original.items.filter((item) => !kept.has(item.id)).map((item) => item.id));
  const dropped = new Set(
    original.compositions.filter((c) => c.modules.some((m) => removed.has(m.itemId))).map((c) => c.id),
  );
  if (!dropped.size) return filtered;
  const items = filtered.items.map((item) => {
    if (item.compositionId === undefined || !dropped.has(item.compositionId)) return item;
    const { compositionId: _compositionId, ...rest } = item;
    return rest;
  });
  return { ...filtered, items, compositions: original.compositions.filter((c) => !dropped.has(c.id)) };
}

function filterCustomFurniture<S extends Pick<SceneDocument, 'items' | 'kitchenRuns'>>(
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
  // A corner entry that names a dropped run is removed with it (CV3-03: `corners.start` / `corners.end`).
  const kitchenRuns = scene.kitchenRuns
    .filter((run) => runs.has(run.id))
    .map((run) => {
      if (!run.corners) return run;
      const { start, end } = run.corners;
      const keepStart = start !== undefined && runs.has(start);
      const keepEnd = end !== undefined && runs.has(end);
      if (keepStart === (start !== undefined) && keepEnd === (end !== undefined)) return run;
      const { corners: _corners, ...rest } = run;
      const corners = { ...(keepStart ? { start } : {}), ...(keepEnd ? { end } : {}) };
      return Object.keys(corners).length ? { ...rest, corners } : rest;
    });
  return { ...scene, items, kitchenRuns };
}
