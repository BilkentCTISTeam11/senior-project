/**
 * CV3-03c (§8) — the editor side of the kitchen run engine: locks until 05a, the generic commit guard, the geometric
 * baseline (memoised on the room and the saved scene), guests the run engine already carried, and the D10 fade map.
 */
import {
  applyRunPoses,
  customFurnitureBaselineOf,
  deriveRuns,
  isRecessGuest,
  itemDims,
  runCostLinesOf,
  runParts,
  type RunCostLine,
  type RunPartsResult,
  filterSceneItems,
  layoutRuns,
  runGeometryBaselineOf,
  runOwnedPredicate,
  type CustomFurnitureBaseline,
  type ProductDims,
  itemWallSegment,
  type RunMemory,
  type RunsLayout,
  type TemplateCatalog,
  type WallSegment,
} from '@keyif/scene-engine';
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { withCapturedEdit } from './capturedEdits';

/** The notice of a refused edit of a run member or its slot guest (tr/en `editor.run.locked`). */
export const RUN_LOCKED = 'editor.run.locked';
/** CV3-05a m16: with run editing on, a member is edited through the Mutfak tool, not the generic actions. */
export const RUN_USE_KITCHEN = 'editor.run.useKitchen';

/** True when `id` is a run member or a slot guest of one: until 05a only deletion may change it. */
export function isRunLocked(scene: Pick<SceneDocument, 'items'> | null | undefined, id: string): boolean {
  if (!scene) return false;
  const item = scene.items.find((i) => i.id === id);
  return !!item && runOwnedPredicate(scene)(item);
}

/**
 * CV3-05a §5.1 (m16): the notice of a generic action refused on `id`, or null when it is not run-owned. Slot guests
 * stay locked (`editor.run.locked`, until 06); a member refers to the Mutfak tool while run editing is on
 * (`editor.run.useKitchen`) and keeps the 03c delete-only text while the flag is off.
 */
export function runLockNotice(scene: Pick<SceneDocument, 'items'> | null | undefined, id: string, enabled: boolean): string | null {
  if (!scene) return null;
  const item = scene.items.find((i) => i.id === id);
  if (!item || !runOwnedPredicate(scene)(item)) return null;
  return enabled && item.slot === undefined && item.runId !== undefined ? RUN_USE_KITCHEN : RUN_LOCKED;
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
  // New, or newly run-owned (review m2): an item that is owned in `after`, or has a `runOffset`, but was not owned before.
  const beforeById = new Map(before.items.map((i) => [i.id, i] as const));
  const nowOwned = runOwnedPredicate(after);
  if (
    after.items.some((i) => {
      const old = beforeById.get(i.id);
      return (nowOwned(i) || i.runOffset !== undefined) && (!old || !owned(old));
    })
  )
    return true;
  const beforeRuns = new Map((before.kitchenRuns ?? []).map((r) => [r.id, r] as const));
  if (
    (after.kitchenRuns ?? []).some((r) => {
      const old = beforeRuns.get(r.id);
      return !old || (old !== r && !prunedOnly(old, r));
    })
  )
    return true;
  // A run removed while an item still names it (review m2): only deleting its last member removes a run.
  const remaining = new Set((after.kitchenRuns ?? []).map((r) => r.id));
  return after.items.some((i) => i.runId !== undefined && beforeRuns.has(i.runId) && !remaining.has(i.runId));
}

/**
 * CV3-05a m16: the notice of a generic commit refused by `changesRunContent`: `editor.run.locked` when only slot guests
 * changed (they stay locked until 06) or the flag is off, else `editor.run.useKitchen`.
 */
export function runContentNotice(before: SceneDocument, after: SceneDocument, enabled: boolean): string {
  if (!enabled) return RUN_LOCKED;
  const owned = runOwnedPredicate(before);
  const afterById = new Map(after.items.map((i) => [i.id, i] as const));
  const changed = before.items.filter((item) => {
    if (!owned(item)) return false;
    const next = afterById.get(item.id);
    return !!next && next !== item && lockedFields(next) !== lockedFields(item);
  });
  return changed.length && changed.every((item) => item.slot !== undefined) ? RUN_LOCKED : RUN_USE_KITCHEN;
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
  memory?: RunMemory,
): SceneDocument {
  return scene.kitchenRuns?.length ? applyRunPoses(room, scene, dims, templates, before, memory) : scene;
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

/** The D10 fade of a scene: the wall each item follows, and the run member each guest hangs on (its fade root). */
export interface RunFade {
  walls: ReadonlyMap<string, number>;
  roots: ReadonlyMap<string, string>;
  /**
   * The run frames and membership the map came from: frames only (03d review n1). Its key leaves out member depth and
   * height, so member poses here may be older than the scene; the wall resolver reads only frames and membership.
   */
  layout: Pick<RunsLayout, 'runs' | 'memberOf'> | null;
}
const EMPTY_FADE: RunFade = { walls: new Map(), roots: new Map(), layout: null };

/**
 * Review m6: the fade depends only on the room, the runs and the run-related items (members, and guests with their
 * hosts), so the memo is keyed on those, not on the scene object: moving an unrelated free item never re-lays the runs.
 */
const fadeMemo = new WeakMap<RoomDocument, { templates: TemplateCatalog; key: string; fade: RunFade }>();

function fadeKey(scene: SceneDocument): string {
  const related = scene.items.filter((i) => i.runId !== undefined || i.slot !== undefined || i.parentItemId !== undefined);
  return JSON.stringify([
    scene.kitchenRuns,
    related.map((i) => [i.id, i.runId, i.runOffset, i.slot?.hostItemId, i.parentItemId, i.anchor, i.productId, i.config?.width, i.rotationY]),
  ]);
}

/**
 * §8.6 (D10): the wall each item follows (members of resolved runs on room walls, their slot guests and the SURFACE
 * guests whose root is a member) and, for every such guest, the member it hangs on. Interior-wall runs and free items
 * have no entry.
 */
const fadeByScene = new WeakMap<SceneDocument, { room: RoomDocument; templates: TemplateCatalog; fade: RunFade }>();

export function runFade(room: RoomDocument | null, scene: SceneDocument | null, templates: TemplateCatalog): RunFade {
  if (!room || !scene?.kitchenRuns?.length) return EMPTY_FADE;
  // Every item's selector asks for the same scene: answer it once per scene object.
  const same = fadeByScene.get(scene);
  if (same && same.room === room && same.templates === templates) return same.fade;
  const fade = fadeFor(room, scene, templates);
  fadeByScene.set(scene, { room, templates, fade });
  return fade;
}

function fadeFor(room: RoomDocument, scene: SceneDocument, templates: TemplateCatalog): RunFade {
  const key = fadeKey(scene);
  const hit = fadeMemo.get(room);
  if (hit && hit.templates === templates && hit.key === key) return hit.fade;
  const layout = layoutRuns(room, scene, null, templates);
  const walls = layout.fadeWall;
  const byId = new Map(scene.items.map((i) => [i.id, i] as const));
  const roots = new Map<string, string>();
  for (const id of walls.keys()) {
    let item = byId.get(id);
    for (let depth = 0; item && item.runId === undefined && depth < 16; depth++) {
      const hostId = item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined);
      item = hostId === undefined ? undefined : byId.get(hostId);
    }
    if (item && item.id !== id) roots.set(id, item.id);
  }
  const fade = { walls, roots, layout };
  fadeMemo.set(room, { templates, key, fade });
  return fade;
}

/** The fade-wall map alone (see `runFade`). */
export const runFadeWalls = (room: RoomDocument | null, scene: SceneDocument | null, templates: TemplateCatalog): ReadonlyMap<string, number> =>
  runFade(room, scene, templates).walls;

/**
 * What deleting `id` removes (review m4/m5): the item, every item standing on or built into a removed one (`parentItemId`
 * and `slot.hostItemId`, transitively), and, through `filterSceneItems`, a run left empty with its partner's corner
 * entry. `scene` is the scene after the removal.
 */
export function removalPlan(scene: SceneDocument, id: string): { removed: Set<string>; runsRemoved: string[]; scene: SceneDocument } {
  const gone = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of scene.items) {
      if (gone.has(item.id)) continue;
      const host = item.slot?.hostItemId ?? item.parentItemId;
      if (host !== undefined && gone.has(host)) {
        gone.add(item.id);
        grew = true;
      }
    }
  }
  const after = filterSceneItems(scene, (item) => !gone.has(item.id));
  const kept = new Set(after.items.map((item) => item.id));
  const runs = new Set((after.kitchenRuns ?? []).map((run) => run.id));
  return {
    removed: new Set(scene.items.filter((item) => !kept.has(item.id)).map((item) => item.id)),
    runsRemoved: (scene.kitchenRuns ?? []).filter((run) => !runs.has(run.id)).map((run) => run.id),
    scene: after,
  };
}

/**
 * CV3-03 §9.2 (03d): the wall a WALL item hangs on, through the engine's one resolver: a run member's run frame wall
 * (a room wall or an interior-wall face), else `walls[wallIndex]`.
 */
export function itemWallOf(
  room: RoomDocument,
  scene: SceneDocument | null,
  templates: TemplateCatalog,
  item: Pick<PlacedItem, 'id' | 'runId' | 'wallIndex'>,
): WallSegment | null {
  return itemWallSegment(item, room, runFade(room, scene, templates).layout);
}

/**
 * CV3-04 §8.2 (M1): the run parts of the **current** scene, as `validateScene` builds them (the same derivation, memory
 * and `runParts` call), with its cost lines. One memoised selector serves the run-parts layer, each module's `inRun`, the
 * editor's run W issues (passed to `validateScene` as `runParts`) and the CostSheet. It recomputes only when the room,
 * the catalogue, the dims, the memory, the runs, a member (config, offset, product) or a recess guest (parent, pose)
 * changes, so moving a free item never does.
 */
export interface RunPartsSelection {
  scene: SceneDocument;
  layout: RunsLayout;
  result: RunPartsResult;
  runLines: RunCostLine[];
}

const EMPTY_PARTS: RunPartsSelection = {
  scene: { schemaVersion: 1, roomId: '', items: [], floor: { key: '' }, defaultWall: { key: '' }, walls: [], openings: [] } as unknown as SceneDocument,
  layout: { runs: new Map(), corners: [], memberOf: new Map(), fadeWall: new Map() },
  result: { runs: new Map(), inRun: new Set(), issues: [] },
  runLines: [],
};

/**
 * The selector's key: everything the parts read beyond the room, catalogue, dims and memory (by identity): the runs, the
 * members and the recess guests standing on a member (their holes; 04c review 5: a vase or a slot guest changes no part).
 */
export function runPartsKey(scene: Pick<SceneDocument, 'items' | 'kitchenRuns'>, dims: ReadonlyMap<string, ProductDims>): string {
  const members = new Set(scene.items.filter((i) => i.runId !== undefined).map((i) => i.id));
  const related = scene.items.filter(
    (i) =>
      i.runId !== undefined ||
      (i.anchor === 'SURFACE' && i.parentItemId !== undefined && members.has(i.parentItemId) && isRecessGuest(itemDims(i, dims) ?? undefined)),
  );
  return JSON.stringify([
    scene.kitchenRuns,
    related.map((i) => [i.id, i.productId, i.runId, i.runOffset, i.config, i.slot, i.parentItemId, i.anchor, i.position, i.rotationY, i.wallIndex]),
  ]);
}

const partsMemo = new WeakMap<RoomDocument, { templates: TemplateCatalog; dims: ReadonlyMap<string, ProductDims>; memory: RunMemory | undefined; key: string; value: RunPartsSelection }>();
const partsByScene = new WeakMap<SceneDocument, { room: RoomDocument; templates: TemplateCatalog; dims: ReadonlyMap<string, ProductDims>; memory: RunMemory | undefined; value: RunPartsSelection }>();
/** How often the parts were computed (tests: the key holds). */
export const runPartsComputations = { count: 0 };
/** How often a computation reused a layout the action had already derived (tests: the drag derives once per move). */
export const runLayoutReuses = { count: 0 };

interface LayoutHint { room: RoomDocument; templates: TemplateCatalog; dims: ReadonlyMap<string, ProductDims>; memory: RunMemory | undefined; layout: RunsLayout }
const layoutHints = new WeakMap<SceneDocument, LayoutHint>();

/**
 * CV3-05a §8 fallback 1 (05a3): the scene after a transient run edit and the layout its pose derivation already built.
 * `runPartsFor` of exactly that scene (same room, catalogue, dims and memory) reuses the layout instead of deriving
 * again, so a drag move lays the runs out once.
 */
export function deriveRunPosesWithLayout(
  room: RoomDocument,
  scene: SceneDocument,
  dims: ReadonlyMap<string, ProductDims>,
  templates: TemplateCatalog,
  before: SceneDocument,
  memory?: RunMemory,
): SceneDocument {
  if (!scene.kitchenRuns?.length) return scene;
  const derived = deriveRuns(room, scene, dims, templates, before, memory);
  layoutHints.set(derived.scene, { room, templates, dims, memory, layout: derived.layout });
  return derived.scene;
}

export function runPartsFor(
  room: RoomDocument | null,
  scene: SceneDocument | null,
  templates: TemplateCatalog,
  dims: ReadonlyMap<string, ProductDims>,
  memory?: RunMemory,
): RunPartsSelection {
  if (!room || !scene?.kitchenRuns?.length) return EMPTY_PARTS;
  const same = partsByScene.get(scene);
  if (same && same.room === room && same.templates === templates && same.dims === dims && same.memory === memory) return same.value;
  const key = runPartsKey(scene, dims);
  const hit = partsMemo.get(room);
  let value: RunPartsSelection;
  if (hit && hit.templates === templates && hit.dims === dims && hit.memory === memory && hit.key === key) value = hit.value;
  else {
    runPartsComputations.count++;
    const hint = layoutHints.get(scene);
    const reuse = !!hint && hint.room === room && hint.templates === templates && hint.dims === dims && hint.memory === memory;
    if (reuse) runLayoutReuses.count++;
    // A derived scene is its own fixed point: the pairing (poses applied, layout of the scene before them) is what
    // `deriveRuns` returns for it, so the hinted layout is the one a second derivation would build.
    const derived = reuse ? { scene, layout: hint!.layout } : deriveRuns(room, scene, dims, templates, scene, memory);
    const result = runParts(room, derived.scene, derived.layout, templates, dims);
    value = withLazyLines({ scene: derived.scene, layout: derived.layout, result }, templates, dims);
    partsMemo.set(room, { templates, dims, memory, key, value });
  }
  partsByScene.set(scene, { room, templates, dims, memory, value });
  return value;
}

/** §8 fallback 2: the cost lines are computed on first read (the CostSheet, a drop), never mid-drag by the layer. */
function withLazyLines(
  base: { scene: SceneDocument; layout: RunsLayout; result: RunPartsResult },
  templates: TemplateCatalog,
  dims: ReadonlyMap<string, ProductDims>,
): RunPartsSelection {
  let lines: RunCostLine[] | undefined;
  return {
    ...base,
    get runLines() {
      return (lines ??= runCostLinesOf(base.scene, base.layout, base.result, templates, dims));
    },
  };
}

/**
 * CV3-05a1b review MJ2: the references a deletion must not leave behind: the light fixtures (and the selected fixture)
 * and the captured-object replacements naming a removed item. Shared by `removeItem` and every run action.
 */
export function withoutItemRefs(scene: SceneDocument, removed: ReadonlySet<string>): SceneDocument {
  let next = scene;
  for (const edit of scene.capturedEdits ?? [])
    if (edit.replacedByItemId && removed.has(edit.replacedByItemId)) next = withCapturedEdit(next, edit.capturedId, { replacedByItemId: undefined });
  const lighting = scene.lighting;
  const fixtureGone = !!lighting.fixtureItemId && removed.has(lighting.fixtureItemId);
  const fixtures = lighting.fixtures?.filter((fixture) => !removed.has(fixture.itemId));
  if (!fixtureGone && (!fixtures || fixtures.length === lighting.fixtures!.length)) return next;
  return {
    ...next,
    lighting: { ...lighting, ...(fixtureGone ? { fixtureItemId: null } : {}), ...(fixtures ? { fixtures } : {}) },
  };
}
