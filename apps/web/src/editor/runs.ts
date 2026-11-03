/**
 * CV3-03c (§8) — the editor side of the kitchen run engine: locks until 05a, the generic commit guard, the geometric
 * baseline (memoised on the room and the saved scene), guests the run engine already carried, and the D10 fade map.
 */
import {
  applyRunPoses,
  customFurnitureBaselineOf,
  layoutRuns,
  runGeometryBaselineOf,
  runOwnedPredicate,
  type CustomFurnitureBaseline,
  type ProductDims,
  type TemplateCatalog,
} from '@keyif/scene-engine';
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';

/** The notice of a refused edit of a run member or its slot guest (tr/en `editor.run.locked`). */
export const RUN_LOCKED = 'editor.run.locked';

/** True when `id` is a run member or a slot guest of one: until 05a only deletion may change it. */
export function isRunLocked(scene: Pick<SceneDocument, 'items'> | null | undefined, id: string): boolean {
  if (!scene) return false;
  const item = scene.items.find((i) => i.id === id);
  return !!item && runOwnedPredicate(scene)(item);
}

/** What a run-owned item may not change before 05a: its product, place, run fields and size. */
const lockedFields = (i: PlacedItem) =>
  JSON.stringify([
    i.productId, i.anchor, i.position, i.rotationY, i.wallIndex ?? null, i.runId ?? null, i.runOffset ?? null, i.slot ?? null,
    i.parentItemId ?? null, i.config ? [i.config.width, i.config.height, i.config.depth] : null,
  ]);

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
/** A run of `after` is unchanged, or only lost `corners` entries (the partner of a deleted run, m10). */
function prunedOnly(before: KitchenRun, after: KitchenRun): boolean {
  const { corners: a, ...restAfter } = after;
  const { corners: b, ...restBefore } = before;
  if (stable(restAfter) !== stable(restBefore)) return false;
  return (['start', 'end'] as const).every((side) => a?.[side] === undefined || a[side] === b?.[side]);
}

/**
 * §8.5 (m9): a generic `commit` that changes run content other than by deletion: a run-owned item moved, resized,
 * re-anchored or swapped, a new item put into a run, or a run edited. Deleting members (and with the last one the run
 * and the partner's corner entry) is allowed.
 */
export function changesRunContent(before: SceneDocument, after: SceneDocument): boolean {
  const owned = runOwnedPredicate(before);
  const afterById = new Map(after.items.map((i) => [i.id, i] as const));
  for (const item of before.items) {
    if (!owned(item)) continue;
    const next = afterById.get(item.id);
    if (next && next !== item && lockedFields(next) !== lockedFields(item)) return true;
  }
  const beforeIds = new Set(before.items.map((i) => i.id));
  const nowOwned = runOwnedPredicate(after);
  if (after.items.some((i) => !beforeIds.has(i.id) && (nowOwned(i) || i.runOffset !== undefined))) return true;
  const beforeRuns = new Map((before.kitchenRuns ?? []).map((r) => [r.id, r] as const));
  return (after.kitchenRuns ?? []).some((r) => {
    const old = beforeRuns.get(r.id);
    return !old || (old !== r && !prunedOnly(old, r));
  });
}

/** The editor's custom-furniture baseline: the server's, plus the saved scene the geometric baseline is built from. */
export type EditorFurnitureBaseline = CustomFurnitureBaseline & { saved?: SceneDocument };

export function editorFurnitureBaseline(saved: SceneDocument, templates: TemplateCatalog): EditorFurnitureBaseline {
  return { ...customFurnitureBaselineOf(saved, templates), saved };
}

const geometryMemo = new WeakMap<SceneDocument, WeakMap<RoomDocument, { dims: ReadonlyMap<string, ProductDims>; keys: Set<string> }>>();

/**
 * §8.8: the same S and geometric baselines as the server. The geometric one depends on the current room and the saved
 * scene; it is memoised on both (and the catalogue), so a drag never recomputes it.
 */
export function withGeometry(
  baseline: EditorFurnitureBaseline,
  room: RoomDocument,
  dims: ReadonlyMap<string, ProductDims>,
): CustomFurnitureBaseline {
  const saved = baseline.saved;
  if (!saved?.kitchenRuns?.length) return baseline;
  let byRoom = geometryMemo.get(saved);
  if (!byRoom) geometryMemo.set(saved, (byRoom = new WeakMap()));
  let hit = byRoom.get(room);
  if (!hit || !sameDims(hit.dims, dims)) {
    hit = { dims, keys: runGeometryBaselineOf(room, saved, dims, baseline.templates ?? null) };
    byRoom.set(room, hit);
  }
  return { ...baseline, geometry: hit.keys };
}

const sameDims = (a: ReadonlyMap<string, ProductDims>, b: ReadonlyMap<string, ProductDims>) =>
  a === b || (a.size === b.size && [...a].every(([id, d]) => b.get(id) === d));

/** The scene with its run poses derived (I5, I6), as the server stores it (§7). */
export function deriveRunPoses(
  room: RoomDocument,
  scene: SceneDocument,
  dims: ReadonlyMap<string, ProductDims>,
  templates: TemplateCatalog,
  before: SceneDocument = scene,
): SceneDocument {
  return scene.kitchenRuns?.length ? applyRunPoses(room, scene, dims, templates, before) : scene;
}

/**
 * The guests `applyRunPoses` already carries with their host (rev 2.1 I6): slot guests and SURFACE guests whose host chain
 * reaches a run member. The editor's own `carryGuests` must leave them alone, or they would move twice.
 */
export function runCarriedGuests(scene: Pick<SceneDocument, 'items'>): Set<string> {
  const byId = new Map(scene.items.map((i) => [i.id, i] as const));
  const carried = new Set<string>();
  for (const item of scene.items) {
    let hostId = item.runId === undefined ? item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined) : undefined;
    for (let depth = 0; hostId !== undefined && depth < 16; depth++) {
      const host = byId.get(hostId);
      if (!host) break;
      if (host.runId !== undefined) {
        carried.add(item.id);
        break;
      }
      hostId = host.slot?.hostItemId ?? (host.anchor === 'SURFACE' ? host.parentItemId : undefined);
    }
  }
  return carried;
}

const fadeMemo = new WeakMap<SceneDocument, WeakMap<RoomDocument, { templates: TemplateCatalog; walls: ReadonlyMap<string, number> }>>();
const EMPTY: ReadonlyMap<string, number> = new Map();

/**
 * §8.6 (D10): item id → the room wall whose fade it follows: members of resolved runs on room walls, their slot guests
 * and the SURFACE guests whose root is a member. Interior-wall runs and free items have no entry. Memoised on the
 * scene and room objects (both change only on an edit).
 */
export function runFadeWalls(room: RoomDocument | null, scene: SceneDocument | null, templates: TemplateCatalog): ReadonlyMap<string, number> {
  if (!room || !scene?.kitchenRuns?.length) return EMPTY;
  let byRoom = fadeMemo.get(scene);
  if (!byRoom) fadeMemo.set(scene, (byRoom = new WeakMap()));
  const hit = byRoom.get(room);
  if (hit && hit.templates === templates) return hit.walls;
  const walls = layoutRuns(room, scene, null, templates).fadeWall;
  byRoom.set(room, { templates, walls });
  return walls;
}
