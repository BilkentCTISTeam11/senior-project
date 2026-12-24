/**
 * CV3-05a §5 (05a1b) — the kitchen run-action channel of the editor store (ADR-05a-1). Every run edit is a named action
 * on `commitRun`: it derives the poses, keeps the 8-run / 60-module limits and the plan quota (D9), and refuses an
 * action that adds a BLOCK the current scene does not have (the server's engine and baselines, M6). One action is one
 * undo step; a refusal changes nothing. The generic `commit` guard (`changesRunContent`) stays for every other path.
 *
 * The slice is spread into `useEditorStore`; it never imports the store at runtime (the store passes its validator).
 */
import {
  cornerChangePlan,
  editLimits,
  insertIntoRun,
  isCornerModule,
  kitchenAvailable,
  kitchenRoles,
  layoutRuns,
  newModuleConfig,
  runObstacleHit,
  placementCount,
  planEndPanels,
  planKitchen,
  planStorage,
  planRunFill,
  planWallRunsFor,
  resizeInRun,
  runDragCheck,
  runKindAccepts,
  runObstacles,
  RUN_DRAG_SNAP,
  snapAlongRun,
  suggestReattach,
  type CornerChoice,
  type KitchenPlan,
  type KitchenPlanRefusal,
  type KitchenPlanRequest,
  type KitchenRoleEntry,
  type PlannedMember,
  type ProductDims,
  type RunDragResult,
  type RunLayout,
  type RunObstacle,
  type RunsLayout,
  type StoragePlan,
  type StoragePlanRefusal,
  type ValidationResult,
  reseatShelfGuests,
} from '@keyif/scene-engine';
import { CONFIG_MODULE_ANCHOR, type KitchenRun, type PlacedItem, type PlacedItemConfig, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { buildRunMember } from './buildPlacedItem';
import type { KitchenPickerTarget } from './kitchenPickerData';
import { applyLook, applyRunParts, isRefusal, lookOfItems, membersOfRun, neighbourFor, neighbourHeight, reconfigure, round4, runIdsOf } from './kitchenLook';
import type { EditorProduct } from './editor.api';
import type { EditorState } from './editor.store';
import { withCurrentCameras } from './savedCameraSource';
import { differsFromSaved } from './savedContent';
import type { BayPreset, InteriorEdit, InteriorView } from './storageInterior';
import { applyCreationPreset, applyPresetWithTopBox, applyRunInterior, applyStorageRun, availablePresets, engineSpan, fitInteriorOf, STORAGE_PRESETS, storageTemplateCandidates, type StorageDraft, type StorageRunPatch } from './storage';
import {
  KITCHEN_LINE_SLUG,
  STORAGE_LINE_SLUG,
  KITCHEN_MEMBER_LIMIT,
  KITCHEN_RUN_LIMIT,
  STEP_COALESCE_MS,
  mergeCatalogs,
  newBlocks,
  planRefusal,
  refused,
  roundRuns,
  type ModuleConfigPatch,
  type ModuleLookPatch,
  type RunActionResult,
  type RunPartsPatch,
  type RunRefusal,
  type RunScope,
} from './kitchen';
import { deriveRunPoses, deriveRunPosesWithLayout, editorFurnitureBaseline, removalPlan, RUN_LOCKED, withoutItemRefs } from './runs';

export type KitchenCreateRequest = Omit<KitchenPlanRequest, 'lineId'> & { lineId?: string };

/** The run drag in progress (§5.3): the edit layout and obstacles are built once at the start. */
export interface RunDrag {
  id: string;
  runId: string;
  pointerId: number;
  /** The last valid `runOffset` (a drop keeps it). */
  offset: number;
  /** The pointer's last position was refused (the red outline). */
  invalid: boolean;
  start: SceneDocument;
  layout: RunLayout;
  /** The layout without the dragged member, for the snap targets. */
  snapLayout: RunLayout;
  obstacles: RunObstacle[];
}

export interface KitchenSlice {
  /** §6.1: the palette read for the Mutfak tool (C8). `unavailable`: the read failed or the line lacks a role (§4.1). */
  kitchenCatalog: { status: 'idle' | 'loading' | 'ready' | 'unavailable'; lineId: string | null };
  /** CV3-09h: the same read for the storage line; `seedKeys` (product id -> seed key) is how the presets find their templates. */
  storageCatalog: { status: 'idle' | 'loading' | 'ready' | 'unavailable'; lineId: string | null; seedKeys: Record<string, string> };
  runDrag: RunDrag | null;
  /** m6: the scene before a chain of coalesced stepper presses. */
  runSteps: { start: SceneDocument } | null;
  /** CV3-05a §6.1: the Mutfak tool's setup (picked walls and options) while the sheet is open; the ghost previews it. */
  kitchenDraft: KitchenCreateRequest | null;
  setKitchenDraft: (draft: KitchenCreateRequest | null) => void;
  /** §6.1 (M9): the module sheet stacked over the kitchen sheet (the member it edits), or null. */
  kitchenModule: string | null;
  openKitchenModule: (id: string | null) => void;
  /** CV3-05a5b: the option picker (a stacked sheet over the module or kitchen sheet), or null. */
  kitchenPicker: KitchenPickerTarget | null;
  openKitchenPicker: (target: KitchenPickerTarget | null) => void;
  /** CV3-05a5c: the module picker (a stacked sheet of module cards over the kitchen sheet) is open. */
  kitchenModulePicker: boolean;
  /** CV3-05a6: `replaceId` opens it in replace mode for that member ("Değiştir"); else it is the insert picker. */
  openKitchenModulePicker: (open: boolean, replaceId?: string) => void;
  kitchenModuleReplaceId: string | null;
  /** The module picker's selected tab, kept while the kitchen sheet is open (reset with it). */
  kitchenModuleTab: string | null;
  setKitchenModuleTab: (tab: string | null) => void;
  /** §6.2: the palette's "Hedef seçin" mode: the template to insert at a tapped "+" target chip, or null. */
  kitchenInsert: { productId: string } | null;
  setKitchenInsert: (insert: { productId: string } | null) => void;
  /** Review m3: the kitchen panel's measured height (px, 0 when closed); the camera keeps the kitchen above it. */
  kitchenSheetHeight: number;
  setKitchenSheetHeight: (px: number) => void;
  /** The last refusal of a run action (the sheet announces it in its live region). */
  runNotice: { refusal: RunRefusal; seq: number } | null;
  /** Review a11y M4/m3/m11: a polite, spoken-only announcement (a module or run removed, a new position). */
  runAnnouncement: { refusal: RunRefusal; seq: number } | null;
  announceRun: (key: string, params?: RunRefusal['params']) => void;
  /** Review mn10: "+" on the member toolbar while the kitchen sheet is at its pick/setup step: show the palette. */
  kitchenPaletteSeq: number;
  showKitchenPalette: () => void;
  /** Review a11y B1/M3/M4: where focus goes after an action unmounts the control that had it (a module id, or `sheet`). */
  kitchenFocus: { target: string; seq: number } | null;
  focusKitchen: (target: string | null) => void;
  /** §5.1: `customFurnitureEnabled && !readOnly`. */
  runEditingEnabled: () => boolean;
  loadKitchenCatalog: () => Promise<boolean>;
  /** One read per line, keyed by its slug (`renoda-standart` into `kitchenCatalog`, `renoda-dolap` into `storageCatalog`). */
  loadLineCatalog: (slug: string) => Promise<boolean>;
  /** CV3-09h: the storage tool's plan of a draft without writing it (`planStorage`; the main template is the one that fills the walls best). */
  previewStorage: (draft: StorageDraft) => StoragePlan | StoragePlanRefusal;
  /** Writes the previewed storage runs: one undo step, the kitchen's limits and quota. */
  createStorage: (draft: StorageDraft, limit?: number | null) => RunActionResult;
  /** One run-wide change of a storage run (height, "Tavana kadar", depth, declared options); `preview` checks only. */
  setStorageRun: (runId: string, patch: StorageRunPatch, options?: { preview?: boolean }) => RunActionResult;
  /** 09m3: a ready layout with the top cupboard it needs (`applyPresetWithTopBox`), in one undo step; `moduleId`: one bölüm, else every one of the run. */
  setRunPresetWithTopBox: (runId: string, preset: BayPreset, moduleId?: string) => RunActionResult;
  /**
   * 09m2 "Tümü": one interior edit (`edit` gets each module's view and returns its next interior) applied to every storage module of the
   * run that takes it, in one undo step. `reference` limits it to the modules of that module's shape; the others, and any module that
   * refuses, are skipped and counted (`interiorApplied`, `interiorSkipped`). `coalesce` chains stepper presses; `preview` checks only.
   */
  setRunInterior: (runId: string, edit: (view: InteriorView) => InteriorEdit, options?: { reference?: string; coalesce?: boolean; preview?: boolean }) => RunActionResult;
  /** The setup summary: the plan of `request` without writing it. */
  previewKitchen: (request: KitchenCreateRequest) => KitchenPlan | KitchenPlanRefusal;
  commitRun: (mutate: (scene: SceneDocument) => SceneDocument | RunRefusal, options?: { transient?: boolean; limit?: number | null; runDrag?: RunDrag }) => RunActionResult;
  createKitchen: (request: KitchenCreateRequest, limit?: number | null) => RunActionResult;
  insertModule: (runId: string, productId: string, at: number, width?: number) => RunActionResult;
  moveModule: (id: string, t: number, options?: { transient?: boolean; coalesce?: boolean }) => RunActionResult;
  swapModule: (id: string, direction: 1 | -1) => RunActionResult;
  /** `preview`: check only (the module sheet's chips name why a size is not offered). */
  resizeModule: (id: string, size: { width?: number; height?: number; depth?: number }, options?: { coalesce?: boolean; preview?: boolean }) => RunActionResult;
  setModuleConfig: (id: string, patch: ModuleConfigPatch, options?: { coalesce?: boolean; preview?: boolean }) => RunActionResult;
  changeModuleTemplate: (id: string, productId: string, options?: { preview?: boolean }) => RunActionResult;
  removeModule: (id: string, options?: { preview?: boolean }) => RunActionResult;
  setLook: (scope: RunScope, patch: ModuleLookPatch) => RunActionResult;
  setRunParts: (scope: RunScope, patch: RunPartsPatch) => RunActionResult;
  /** `preview`: check only (05a4's confirm lists `removed`). */
  setCorner: (vertex: number, kind: 'BASE' | 'WALL', choice: CornerChoice, options?: { preview?: boolean }) => RunActionResult;
  fillRun: (runId: string) => RunActionResult;
  addEndPanels: (scope: RunScope) => RunActionResult;
  addWallRun: (baseRunId: string, options?: { wallHeight?: 0.72 | 0.9; ceilingClose?: boolean }, limit?: number | null) => RunActionResult;
  reattachRun: (runId: string) => RunActionResult;
  /** MJ3: also clears the partners' corner modules (`cornersCleared`); `preview` checks only (05a4 confirm). */
  removeRun: (runId: string, options?: { preview?: boolean }) => RunActionResult;
  startRunDrag: (id: string, pointerId: number) => RunActionResult;
  /** One pointer move: `t` is quantised to 1 cm and snapped; an invalid `t` keeps the last valid position. */
  moveRunDrag: (t: number) => RunDragResult | null;
  endRunDrag: (pointerId?: number) => RunActionResult;
  cancelRunDrag: () => void;
  /** m6: commits a pending chain of stepper presses now (undo, save and every other run action call it first). */
  flushRunSteps: () => RunActionResult;
}

export interface KitchenDeps {
  /** The full editor validation (`validateEditorScene` with the store's baselines, walkway included). */
  validate: (state: EditorState, room: RoomDocument, scene: SceneDocument) => ValidationResult;
  dimsOf: (products: Record<string, EditorProduct>) => ReadonlyMap<string, ProductDims>;
  newId: () => string;
  undoDepth: number;
}

type SetState = (partial: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)) => void;

const EPS = 1e-6;
const RUN_EPS = 0.001;
/** The narrowest filler (`FILLER_RANGE[0]`): a chain end this close to its far limit is at that limit. */
const FILLER_MIN = 0.03;
const inRange = (v: number, r: { min: number; max: number }) => v >= r.min - EPS && v <= r.max + EPS;

let stepTimer: ReturnType<typeof setTimeout> | null = null;
let noticeSeq = 0;

export function createKitchenSlice(set: SetState, get: () => EditorState, deps: KitchenDeps): KitchenSlice {
  /** Full validations of scenes the channel compares against, memoised per scene and inputs. */
  const validations = new WeakMap<SceneDocument, { key: unknown[]; result: ValidationResult }>();
  const validate = (room: RoomDocument, scene: SceneDocument): ValidationResult => {
    const s = get();
    const key = [room, s.products, s.validationBaseline, s.surfaceValidationBaseline, s.customFurnitureBaseline];
    const hit = validations.get(scene);
    if (hit && hit.key.every((k, i) => k === key[i])) return hit.result;
    const result = deps.validate(s, room, scene);
    validations.set(scene, { key, result });
    return result;
  };

  const notice = (refusal: RunRefusal) => set({ runNotice: { refusal, seq: ++noticeSeq } });
  const fail = (key: string, params?: RunRefusal['params']): RunActionResult => {
    const r = refused(key, params);
    if (!r.ok) notice(r.refusal);
    return r;
  };
  const failWith = (refusal: RunRefusal): RunActionResult => {
    notice(refusal);
    return { ok: false, refusal };
  };

  const enabled = () => get().customFurnitureEnabled && !get().readOnly;
  /** CV3-09h: storage runs additionally need `features.customStorage`. */
  const storageEnabled = () => enabled() && get().customStorageEnabled;

  const env = () => {
    const s = get();
    if (!s.room || !s.scene) return null;
    const dims = deps.dimsOf(s.products);
    const memory = s.customFurnitureBaseline.runPoses;
    return {
      s,
      room: s.room,
      scene: s.scene,
      dims,
      templates: s.templates,
      layout: (scene: SceneDocument): RunsLayout => layoutRuns(s.room!, scene, dims, s.templates, memory),
    };
  };
  type Env = NonNullable<ReturnType<typeof env>>;

  const memberOf = (e: Env, layout: RunsLayout, id: string) => {
    const runId = layout.memberOf.get(id);
    const l = runId === undefined ? undefined : layout.runs.get(runId);
    const m = l?.members.find((x) => x.item.id === id);
    return l && m ? { l, m } : null;
  };

  const lineOf = (l?: RunLayout | null): string | null => l?.members.find((m) => m.lineId)?.lineId ?? get().kitchenCatalog.lineId;

  const lookOf = lookOfItems;

  const roleEntry = (e: Env, productId: string): KitchenRoleEntry | null => {
    const entry = e.templates.get(productId);
    const payload = entry?.revisions.get(entry.currentRev);
    return entry && payload ? { productId, entry, payload } : null;
  };

  /** The edit layout of a run: `editLimits` as its corner limits (§4.2), with `exclude` taken out for its own move. */
  const editLayout = (e: Env, scene: SceneDocument, runId: string, exclude?: { id: string; width: number; depth: number }, preferMoving = false) => {
    const layout = e.layout(scene);
    const l = layout.runs.get(runId)!;
    const without = exclude ? e.layout({ ...scene, items: scene.items.filter((i) => i.id !== exclude.id) }) : layout;
    return { layout, l: { ...l, cornerLimits: editLimits(without, runId, exclude, preferMoving) } as RunLayout };
  };

  /** The first hard obstacle a module of the run meets at its new interval. */
  const obstacleOf = (
    obstacles: readonly RunObstacle[],
    spans: readonly { moduleType: RunLayout['members'][number]['moduleType']; height: number; t0: number; t1: number }[],
  ) => spans.map((s) => runObstacleHit(obstacles, s, s.t0, s.t1)).find((o) => o !== undefined);

  const withOffsets = (scene: SceneDocument, offsets: ReadonlyMap<string, number>): SceneDocument =>
    offsets.size ? { ...scene, items: scene.items.map((i) => (offsets.has(i.id) ? { ...i, runOffset: offsets.get(i.id)! } : i)) } : scene;

  /** Nit: the last check, so an action that checks a variant first (removeModule) does not validate it twice. */
  let lastCheck: { start: SceneDocument; mutated: SceneDocument; limit: number | null | undefined; transient: boolean; result: ReturnType<typeof checkUncached> } | null = null;

  /** §5.1 steps 2–4 without writing: the derived scene, or why it is refused. */
  const checkUncached = (
    start: SceneDocument,
    mutated: SceneDocument,
    options: { transient?: boolean; limit?: number | null } = {},
  ): { next: SceneDocument; validation: ValidationResult | null; reseat?: RunRefusal } | RunRefusal => {
    const s = get();
    const room = s.room!;
    // §8 fallback 1: the transient derive keeps its layout for `runPartsFor` (the layer's parts of this very scene).
    const derive = options.transient ? deriveRunPosesWithLayout : deriveRunPoses;
    const derived = derive(room, roundRuns(mutated), deps.dimsOf(s.products), s.templates, mutated, s.customFurnitureBaseline.runPoses);
    // CV3-09s §3.5: after the run poses, every guest of a storage host that changed (moved, rotated, resized, interior, options,
    // replaced) is put back on a level that still holds it, in this same step (one undo entry). A drag's transient frames are
    // carried rigidly by the derive; the drop (checked in full) re-seats.
    const reseated = options.transient ? null : reseatShelfGuests(start, derived, { room, products: deps.dimsOf(s.products), templates: s.templates });
    let next = reseated?.scene ?? derived;
    if ((next.kitchenRuns?.length ?? 0) > KITCHEN_RUN_LIMIT) return { key: 'editor.kitchen.limit.runs', params: { limit: KITCHEN_RUN_LIMIT } };
    const members = (scene: SceneDocument) => scene.items.filter((i) => i.runId !== undefined && i.slot === undefined).length;
    if (members(next) > KITCHEN_MEMBER_LIMIT && members(next) > members(start)) return { key: 'editor.kitchen.limit.modules', params: { limit: KITCHEN_MEMBER_LIMIT } };
    if (options.limit !== undefined && options.limit !== null) {
      const count = placementCount(next);
      // Refused only when the count grows: a design already over its plan (a downgrade) can still be changed, and
      // reduced, here. It is NOT saveable while over: the server refuses every save over the limit (QUOTA_EXCEEDED),
      // and `overPlacementLimit` lets the sheet show the banner.
      if (count > options.limit && count > placementCount(start)) return { key: 'editor.placementLimit', params: { limit: options.limit } };
    }
    if (options.transient) return { next, validation: null };
    const before = validate(room, start);
    let after = validate(room, next);
    let added = newBlocks(before, after);
    // CV3-09s §3.5 (provisional, owner Q2): a guest never refuses the user's storage edit. A re-seated guest that would still add a
    // BLOCK (its floor spot meets a door swing, a step or another module) is removed instead, with the notice; undo brings it back.
    let dropped: string[] = [];
    if (added.length && reseated) {
      const reseatedIds = new Set([...reseated.moved, ...reseated.toFloor]);
      dropped = [...new Set(added.flatMap((issue) => issue.itemIds.filter((id) => reseatedIds.has(id))))];
      if (dropped.length) {
        next = withoutItems(next, new Set(dropped));
        after = validate(room, next);
        added = newBlocks(before, after);
      }
    }
    if (added.length) return { key: 'editor.kitchen.refuse.block', issue: added[0]! };
    const reseat = reseated
      ? reseatNotice(
          reseated.relevelled.filter((id) => !dropped.includes(id)).length,
          reseated.toFloor.filter((id) => !dropped.includes(id)).length,
          reseated.removed.length + dropped.length,
        )
      : null;
    return { next, validation: after, ...(reseat ? { reseat } : {}) };
  };
  /** The notice a write posts after a re-seat (CV3-09s §3.5); not replayed on undo. */
  const reseatPatch = (result: { reseat?: RunRefusal }): Partial<EditorState> =>
    result.reseat ? { runNotice: { refusal: result.reseat, seq: ++noticeSeq } } : {};
  const check = (start: SceneDocument, mutated: SceneDocument, options: { transient?: boolean; limit?: number | null } = {}) => {
    const transient = options.transient ?? false;
    if (lastCheck && lastCheck.start === start && lastCheck.mutated === mutated && lastCheck.limit === options.limit && lastCheck.transient === transient)
      return lastCheck.result;
    const result = checkUncached(start, mutated, options);
    lastCheck = { start, mutated, limit: options.limit, transient, result };
    return result;
  };

  /** Writes a checked scene as one undo step from `start`. */
  const write = (start: SceneDocument, next: SceneDocument, validation: ValidationResult, extra: Partial<EditorState> = {}) => {
    const s = get();
    const kept = (id: string | null) => !!id && next.items.some((i) => i.id === id);
    set({
      scene: next,
      past: [...s.past.slice(-(deps.undoDepth - 1)), start],
      future: [],
      dirty: true,
      lastChangeAt: Date.now(),
      validation,
      placementNotice: null,
      runNotice: null,
      selectedId: kept(s.selectedId) ? s.selectedId : null,
      hoveredItemId: kept(s.hoveredItemId) ? s.hoveredItemId : null,
      ...extra,
    });
  };

  /** MJ2: items an action removes take their lighting and captured-edit references with them (as `removeItem`). */
  const cleanMemo = new WeakMap<SceneDocument, { start: SceneDocument; out: SceneDocument }>();
  const cleaned = (start: SceneDocument, mutated: SceneDocument): SceneDocument => {
    const hit = cleanMemo.get(mutated);
    if (hit?.start === start) return hit.out;
    const kept = new Set(mutated.items.map((i) => i.id));
    const removed = new Set(start.items.filter((i) => !kept.has(i.id)).map((i) => i.id));
    const out = removed.size ? withoutItemRefs(mutated, removed) : mutated;
    cleanMemo.set(mutated, { start, out });
    return out;
  };

  const commitRun: KitchenSlice['commitRun'] = (mutate, options = {}) => {
    if (!enabled()) return fail(RUN_LOCKED);
    // mn6/n1: a transient (unchecked, no history) write exists only inside a run drag.
    if (options.transient && !get().runDrag) return fail('editor.kitchen.refuse.notDragging');
    if (!options.transient && get().runSteps) get().flushRunSteps();
    const s = get();
    if (!s.room || !s.scene) return fail('editor.kitchen.refuse.nothing');
    const start = s.scene;
    const raw = mutate(start);
    if (isRefusal(raw)) return failWith(raw);
    if (raw === start) return { ok: true, changed: false };
    const mutated = cleaned(start, raw);
    const result = check(start, mutated, options);
    if (isRefusal(result)) return failWith(result);
    if (options.transient) {
      // One write per move (the drag's own state rides along): two writes re-rendered every subscriber twice.
      set({ scene: result.next, dirty: true, lastChangeAt: Date.now(), ...(options.runDrag ? { runDrag: options.runDrag } : {}) });
      return { ok: true, changed: true };
    }
    write(start, result.next, result.validation!, reseatPatch(result));
    return { ok: true, changed: true };
  };

  /**
   * m6 / arch n4: one press of a coalesced stepper. Each press is checked in full against the scene before it (a refused
   * press changes nothing and names its reason); only the undo entry is coalesced: the chain becomes one step from the
   * scene before its first press, `STEP_COALESCE_MS` after the last press.
   */
  const step = (mutate: (scene: SceneDocument) => SceneDocument | RunRefusal): RunActionResult => {
    if (!enabled()) return fail(RUN_LOCKED);
    const s = get();
    if (!s.room || !s.scene) return fail('editor.kitchen.refuse.nothing');
    const before = s.scene;
    const raw = mutate(before);
    if (isRefusal(raw)) return failWith(raw);
    if (raw === before) return { ok: true, changed: false };
    const result = check(before, cleaned(before, raw));
    if (isRefusal(result)) return failWith(result);
    set({
      scene: result.next,
      validation: result.validation!,
      dirty: true,
      lastChangeAt: Date.now(),
      runSteps: { start: s.runSteps?.start ?? before },
      future: [],
      placementNotice: null,
      runNotice: null,
      ...reseatPatch(result),
    });
    if (stepTimer) clearTimeout(stepTimer);
    stepTimer = setTimeout(() => {
      stepTimer = null;
      get().flushRunSteps();
    }, STEP_COALESCE_MS);
    return { ok: true, changed: true };
  };

  /** Ends a stepper chain: its one undo entry (every press was already checked). */
  const flushRunSteps = (): RunActionResult => {
    const pending = get().runSteps;
    if (stepTimer) {
      clearTimeout(stepTimer);
      stepTimer = null;
    }
    if (!pending) return { ok: true, changed: false };
    const s = get();
    set({
      runSteps: null,
      ...(s.scene && s.scene !== pending.start ? { past: [...s.past.slice(-(deps.undoDepth - 1)), pending.start], future: [] } : {}),
    });
    return { ok: true, changed: s.scene !== pending.start };
  };

  /** Members a plan or an engine helper adds, built through `buildRunMember`. */
  const addMembers = (
    e: Env,
    scene: SceneDocument,
    runs: readonly KitchenRun[],
    planned: readonly (Pick<PlannedMember, 'id' | 'runId' | 'productId' | 'runOffset' | 'config'> & { role?: string })[],
  ): SceneDocument | RunRefusal => {
    const byId = new Map(runs.map((r) => [r.id, r] as const));
    const items: PlacedItem[] = [];
    for (const m of planned) {
      const run = byId.get(m.runId);
      const entry = e.templates.get(m.productId);
      if (!run || !entry) return { key: 'editor.kitchen.refuse.config', params: { role: m.role ?? '' } };
      items.push(buildRunMember(e.room, run, e.s.products[m.productId] ?? { id: m.productId }, entry, m.config, m.runOffset, m.id));
    }
    return { ...scene, items: [...scene.items, ...items] };
  };

  const idGen = () => (_kind: 'run' | 'item') => deps.newId();

  const createRequest = (request: KitchenCreateRequest): KitchenPlanRequest | null => {
    const lineId = request.lineId ?? get().kitchenCatalog.lineId;
    return lineId ? { ...request, lineId } : null;
  };

  /** A new config for a member at its template's current revision; refused when it does not resolve. */
  const reconfigured = (e: Env, item: PlacedItem, config: PlacedItemConfig) => reconfigure(e.templates, item, config);

  /**
   * A member's width change inside its run: wider ripples the members beyond it, narrower pulls the contiguous chain
   * behind it back (§5.2). The offsets, or why not.
   */
  const widthOffsets = (e: Env, scene: SceneDocument, l: RunLayout, id: string, width: number): Map<string, number> | RunRefusal => {
    const m = l.members.find((x) => x.item.id === id)!;
    if (Math.abs(width - m.width) < EPS) return new Map();
    if (width > m.width) {
      const { l: el } = editLayout(e, scene, l.run.id, { id, width: m.width, depth: m.depth });
      const r = resizeInRun({ ...el, members: l.members }, id, width);
      if (!r.ok) return { key: `editor.kitchen.refuse.${r.reason}` };
      r.offsets.delete(id);
      return r.offsets;
    }
    return pullBack(e, l, m.t1, m.width - width, [id]);
  };

  /**
   * MJ1/mn1 (R-mn1): the members right behind `edge` (one contiguous chain) move back by `delta`, toward the fixed end,
   * unless that chain reaches the run's far limit (a wall scribe or a corner reserve): then nothing moves and the gap
   * stays inside the run, for `fillRun` or an insert. Members beyond a gap never move.
   */
  const pullBack = (e: Env, l: RunLayout, edge: number, delta: number, skip: readonly string[] = []): Map<string, number> => {
    const offsets = new Map<string, number>();
    if (!l.frame || delta <= EPS) return offsets;
    const farLimit = Math.min(l.frame.wallLength - l.run.inset, editLimits(layout0(e), l.run.id).free ?? Infinity);
    const chain: RunLayout['members'] = [];
    let reach = edge;
    for (const x of l.members) {
      if (skip.includes(x.item.id) || x.t0 < edge - RUN_EPS) continue;
      if (Math.abs(x.t0 - reach) > RUN_EPS) break;
      chain.push(x);
      reach = x.t1;
    }
    if (!chain.length || reach >= farLimit - FILLER_MIN) return offsets;
    for (const x of chain) offsets.set(x.item.id, Math.max(0, round4(x.t0 - delta)));
    return offsets;
  };

  /** The obstacle check of a run after an edit: every member whose interval or size changed. */
  const obstacleRefusal = (e: Env, scene: SceneDocument, runId: string, before: SceneDocument): RunRefusal | null => {
    const layout = e.layout(scene);
    const l = layout.runs.get(runId);
    if (!l?.frame) return null;
    const old = new Map(e.layout(before).runs.get(runId)?.members.map((m) => [m.item.id, m] as const) ?? []);
    const changed = l.members.filter((m) => {
      const o = old.get(m.item.id);
      return !o || Math.abs(o.t0 - m.t0) > EPS || Math.abs(o.width - m.width) > EPS || Math.abs(o.height - m.height) > EPS;
    });
    if (!changed.length) return null;
    const obstacles = runObstacles(layout, runId, scene, e.dims, { room: e.room });
    return obstacleOf(obstacles, changed) ? { key: 'editor.kitchen.refuse.obstacle' } : null;
  };

  const layout0 = (e: Env) => e.layout(e.scene);

  /** A refusal of a missing member or detached run. */
  const located = (e: Env, id: string) => {
    const layout = e.layout(e.scene);
    const hit = memberOf(e, layout, id);
    if (!hit) return null;
    return { layout, ...hit };
  };

  /** §5.3: the drag validity of `id` at `t` against a layout built once (the edit limits and hard obstacles). */
  const dragLayoutOf = (e: Env, id: string) => {
    const hit = located(e, id);
    if (!hit || !hit.l.frame) return null;
    // preferMoving: a corner limit is the dragged module's own (the member that would stand at the corner end).
    const { l: el } = editLayout(e, e.scene, hit.l.run.id, { id, width: hit.m.width, depth: hit.m.depth }, true);
    const layout = { ...el, members: hit.l.members };
    const obstacles = runObstacles(hit.layout, hit.l.run.id, e.scene, e.dims, { room: e.room });
    return { hit, layout, snapLayout: { ...el, members: hit.l.members.filter((m) => m.item.id !== id) }, obstacles };
  };

  /** Checks a mutation like `commitRun` but writes nothing (a preview for a confirm). */
  const dryRun = (mutate: (scene: SceneDocument) => SceneDocument | RunRefusal): RunActionResult => {
    if (!enabled()) return refused(RUN_LOCKED);
    const s = get();
    if (!s.room || !s.scene) return refused('editor.kitchen.refuse.nothing');
    const raw = mutate(s.scene);
    if (isRefusal(raw)) return { ok: false, refusal: raw };
    if (raw === s.scene) return { ok: true, changed: false };
    const result = check(s.scene, cleaned(s.scene, raw));
    return isRefusal(result) ? { ok: false, refusal: result } : { ok: true, changed: false };
  };

  /**
   * M7 / B1: the scene after a corner change at `c` (`cornerChangePlan`): the shifted and narrowed members, the dropped
   * fillers, the reciprocal links of an implicit corner, the corner module and the freed spans filled (R-mn1).
   * - When the new corner module stands in the run of the old one, the old member is reconfigured in place (its id, and
   *   so its guests, stay), as `changeModuleTemplate` does.
   * - Otherwise the old module goes; its SURFACE guests move onto the new module when there is one, and every item that
   *   goes beyond the modules and fillers themselves is listed in `removed` (05a4 confirms with it).
   * `only`: apply the plan to that run only (the partner of a run being removed, MJ3).
   */
  const cornerChange = (
    e: Env,
    scene: SceneDocument,
    layout: RunsLayout,
    c: RunsLayout['corners'][number],
    choice: CornerChoice,
    role: KitchenRoleEntry | undefined,
    lineId: string,
    only?: string,
  ): { scene: SceneDocument; removed: string[]; moduleId: string | null; cleared: string[] } | RunRefusal => {
    const kind = layout.runs.get(c.runs[0])!.run.kind;
    const runIds = only ? [only] : [...c.runs];
    const obstacles = new Map(runIds.map((id) => [id, runObstacles(layout, id, scene, e.dims, { room: e.room })] as const));
    const wallH = kind === 'WALL' ? Math.max(0, ...runIds.flatMap((id) => membersOfRun(scene, id).map((i) => i.config!.height))) : 0;
    const height = role && wallH > 0 && inRange(wallH, role.payload.params.height) ? wallH : undefined;
    const module = role && choice.type !== 'NONE' ? { width: role.payload.params.width.min, depth: role.payload.params.depth.min } : undefined;
    const plan = cornerChangePlan(layout, c.vertex, kind, choice, { ...(module ? { module } : {}), obstacles, ...(height ? { moduleHeight: height } : {}) });
    if (!plan.ok) return { key: `editor.kitchen.refuse.${plan.reason}` };
    const mine = (id: string) => runIds.includes(layout.memberOf.get(id) ?? '');
    const [pId, qId] = c.runs;
    const corners = plan.remove.filter(mine);
    const look = lookOf([...corners.map((id) => scene.items.find((i) => i.id === id)), ...runIds.flatMap((id) => layout.runs.get(id)!.members.map((m) => m.item))]);
    // B1 (2): the replacement stays in the old module's run → the same member, reconfigured.
    const kept = plan.add && !only ? corners.find((id) => layout.memberOf.get(id) === plan.add!.runId) : undefined;
    const gone = new Set([...corners.filter((id) => id !== kept), ...plan.removeFillers.filter(mine)]);
    let next: SceneDocument = scene;
    let moduleId: string | null = null;
    let made: PlacedItemConfig | null = null;
    if (plan.add && !only) {
      const m = newModuleConfig(role!, { width: plan.add.width, ...(height !== undefined ? { height } : {}) }, look, plan.add.options);
      if (!m.ok) return { key: 'editor.kitchen.refuse.config' };
      made = m.config;
      moduleId = kept ?? deps.newId();
    }
    // B1 (3): SURFACE guests of a module that goes move onto the new one (same vertex, same worktop corner).
    if (moduleId && !kept && gone.size)
      next = { ...next, items: next.items.map((i) => (i.anchor === 'SURFACE' && i.parentItemId && gone.has(i.parentItemId) ? { ...i, parentItemId: moduleId! } : i)) };
    const before = new Set(next.items.map((i) => i.id));
    next = gone.size ? withoutItems(next, gone) : next;
    const removed = [...before].filter((id) => !next.items.some((i) => i.id === id) && !gone.has(id));
    const offsets = new Map([...plan.offsets].filter(([id]) => mine(id)));
    next = withOffsets(next, offsets);
    next = {
      ...next,
      items: next.items.map((i) => {
        const w = mine(i.id) ? plan.widths.get(i.id) : undefined;
        if (w === undefined || !i.config) return i;
        const entry = e.templates.get(i.productId);
        return { ...i, config: { ...i.config, width: w, ...(entry ? { templateRev: entry.currentRev } : {}) } };
      }),
    };
    if (plan.link && !only)
      next = {
        ...next,
        kitchenRuns: next.kitchenRuns?.map((run) =>
          run.id === pId ? { ...run, corners: { ...run.corners, end: qId } } : run.id === qId ? { ...run, corners: { ...run.corners, start: pId } } : run,
        ),
      };
    if (plan.add && made && moduleId) {
      const run = next.kitchenRuns?.find((x) => x.id === plan.add!.runId);
      const entry = e.templates.get(role!.productId);
      if (!run || !entry) return { key: 'editor.kitchen.refuse.detached' };
      const product = e.s.products[role!.productId] ?? { id: role!.productId };
      const built = buildRunMember(e.room, run, product, entry, made, plan.add.runOffset, moduleId);
      next = kept
        ? { ...next, items: next.items.map((i) => (i.id === kept ? { ...i, productId: built.productId, variantId: null, assetVersion: built.assetVersion, anchor: built.anchor, runOffset: built.runOffset, config: made! } : i)) }
        : { ...next, items: [...next.items, built] };
    }
    // R-mn1: a span freed at a corner end (the chain stays against its far wall) is filled.
    for (const span of plan.freed.filter((f) => runIds.includes(f.runId))) {
      const fill = planRunFill(e.room, next, e.templates, span.runId, { lineId, look, dims: e.dims, newId: idGen(), spans: [span] });
      if ('refused' in fill) return planRefusal(fill);
      const added = addMembers(e, next, next.kitchenRuns ?? [], fill.members);
      if (isRefusal(added)) return added;
      next = added;
    }
    return { scene: next, removed, moduleId, cleared: corners };
  };

  /**
   * MJ3: removing run `runId` (or its last member) in the same step clears the partner's corner at each linked vertex:
   * the partner's corner module goes as in `setCorner(…, NONE)` with the partner as owner (its chain closes up, or its
   * freed span is filled). What changed is returned for the confirm.
   */
  const withoutRunCorners = (e: Env, emptied: SceneDocument, runId: string): { scene: SceneDocument; cleared: { vertex: number; runId: string; removed: string[] }[] } | RunRefusal => {
    // `emptied` still holds the run, without its members: its corners resolve, and its own side moves nothing.
    let next = emptied;
    const cleared: { vertex: number; runId: string; removed: string[] }[] = [];
    for (const c0 of e.layout(emptied).corners) {
      if (!c0.linked || !c0.runs.includes(runId) || (c0.status !== 'ok' && c0.status !== 'angle')) continue;
      const partner = c0.runs[0] === runId ? c0.runs[1] : c0.runs[0];
      const layout = e.layout(next);
      const c = layout.corners.find((x) => x.vertex === c0.vertex && x.runs.includes(runId) && x.runs.includes(partner));
      const lineId = lineOf(layout.runs.get(partner));
      // Only a partner that keeps a corner module there needs it; a plain corner simply loses its link.
      if (!c || !lineId || !layout.runs.get(partner)!.members.some((m) => isCornerModule(m))) continue;
      const change = cornerChange(e, next, layout, c, { type: 'NONE', owner: partner === c.runs[1] ? 'Q' : 'P' }, undefined, lineId, partner);
      if (isRefusal(change)) return change;
      if (!change.cleared.length) continue;
      cleared.push({ vertex: c.vertex, runId: partner, removed: [...change.cleared, ...change.removed] });
      next = change.scene;
    }
    return { scene: next, cleared };
  };

  /** The scene without run `runId` and every partner's corner entry naming it. */
  const withoutRun = (scene: SceneDocument, runId: string): SceneDocument => ({
    ...scene,
    kitchenRuns: (scene.kitchenRuns ?? [])
      .filter((r) => r.id !== runId)
      .map((r) => {
        if (r.corners?.start !== runId && r.corners?.end !== runId) return r;
        const corners = { ...r.corners };
        if (corners.start === runId) delete corners.start;
        if (corners.end === runId) delete corners.end;
        const { corners: _drop, ...rest } = r;
        return Object.keys(corners).length ? { ...rest, corners } : rest;
      }),
  });

  /** The line catalogues the tools read: one state field and one availability rule per line slug (CV3-09h generalises the kitchen's). */
  const reads = new Map<string, Promise<boolean>>();
  const readCatalog = async (slug: string, current: () => boolean): Promise<boolean> => {
    const storage = slug === STORAGE_LINE_SLUG;
    const field = storage ? 'storageCatalog' : 'kitchenCatalog';
    try {
      // Loaded on demand, so the store module never pulls the API client (and i18n) in statically.
      const { fetchKitchenCatalog } = await import('./editor.api');
      const { lineId, products, templates: fresh, seedKeys } = await fetchKitchenCatalog(slug);
      if (!current()) return false;
      const s = get();
      const templates = mergeCatalogs(s.templates, fresh);
      const merged = { ...s.products, ...Object.fromEntries(products.map((p) => [p.id, p])) };
      const baseline = s.customFurnitureBaseline.saved ? editorFurnitureBaseline(s.customFurnitureBaseline.saved, templates) : { ...s.customFurnitureBaseline, templates };
      const ready = storage ? availablePresets(seedKeys).length > 0 : kitchenAvailable(kitchenRoles(templates, lineId));
      const status = ready ? 'ready' : 'unavailable';
      set({
        products: merged,
        templates,
        customFurnitureBaseline: baseline,
        ...(storage ? { storageCatalog: { status, lineId, seedKeys } } : { kitchenCatalog: { status, lineId } }),
      });
      const after = get();
      if (after.room && after.scene) set({ validation: deps.validate(after, after.room, after.scene) });
      return get()[field].status === 'ready';
    } catch {
      if (current()) set(storage ? { storageCatalog: { ...get().storageCatalog, status: 'unavailable' } } : { kitchenCatalog: { status: 'unavailable', lineId: get().kitchenCatalog.lineId } });
      return false;
    }
  };

  const loadLineCatalog = (slug: string): Promise<boolean> => {
    const storage = slug === STORAGE_LINE_SLUG;
    if (!(storage ? storageEnabled() : enabled())) return Promise.resolve(false);
    const field = storage ? 'storageCatalog' : 'kitchenCatalog';
    // mn7: one read at a time; a design loaded meanwhile (`load` replaces the catalogue state) drops the answer.
    const running = reads.get(slug);
    if (get()[field].status === 'loading' && running) return running;
    const loading = { ...get()[field], status: 'loading' as const };
    set(storage ? { storageCatalog: loading as EditorState['storageCatalog'] } : { kitchenCatalog: loading });
    const current = () => get()[field] === loading;
    const read = readCatalog(slug, current).finally(() => {
      if (reads.get(slug) === read) reads.delete(slug);
    });
    reads.set(slug, read);
    return read;
  };

  /** CV3-09h: the plan of a storage draft. A wall too long for the main template tries the wide one; the plan that fills most wins. */
  /** `skipped` (09m1): how many modules could not take `draft.interiorPreset` and kept their own interior. */
  const planStorageDraft = (e: Env, draft: StorageDraft, newId?: (kind: 'run' | 'item') => string, skipped?: { count: number }): StoragePlan | StoragePlanRefusal => {
    const spec = STORAGE_PRESETS[draft.preset];
    const candidates = storageTemplateCandidates(draft.preset, get().storageCatalog.seedKeys);
    let best: { plan: StoragePlan | StoragePlanRefusal; filled: number } | null = null;
    const span = engineSpan(draft);
    for (const templates of candidates) {
      const plan = planStorage(
        e.room,
        e.scene,
        e.templates,
        { preset: spec.preset, templates, picks: draft.picks, ...(draft.height !== undefined ? { height: draft.height } : {}), ...(draft.look ? { look: draft.look } : {}), ...(span ? { span } : {}) },
        { dims: e.dims, ...(newId ? { newId } : {}), maxRuns: KITCHEN_RUN_LIMIT, maxMembers: KITCHEN_MEMBER_LIMIT },
      );
      // A chosen width that no template of the preset builds: the refusal that names the nearest width to it wins (a candidate with none ranks last).
      const filled =
        'refused' in plan
          ? plan.refused === 'span' && span
            ? -1 - (plan.nearest === null ? 100 : Math.abs(plan.nearest - span.width))
            : -1
          : plan.members.filter((m) => m.role === 'main').reduce((sum, m) => sum + m.config.width, 0);
      if (!best || filled > best.filled) best = { plan, filled };
    }
    if (!best) return { refused: 'unavailable' };
    if ('refused' in best.plan) return best.plan;
    const withPreset = applyCreationPreset(best.plan.members, e.templates, draft.interiorPreset);
    if (skipped) skipped.count = withPreset.skipped;
    return { ...best.plan, members: withPreset.members };
  };

  return {
    kitchenCatalog: { status: 'idle', lineId: null },
    storageCatalog: { status: 'idle', lineId: null, seedKeys: {} },
    runDrag: null,
    runSteps: null,
    runNotice: null,
    runAnnouncement: null,
    announceRun: (key, params) => set({ runAnnouncement: { refusal: { key, ...(params ? { params } : {}) }, seq: ++noticeSeq } }),
    kitchenPaletteSeq: 0,
    showKitchenPalette: () => set((s) => ({ kitchenPaletteSeq: s.kitchenPaletteSeq + 1 })),
    kitchenFocus: null,
    focusKitchen: (target) => set((s) => ({ kitchenFocus: target ? { target, seq: (s.kitchenFocus?.seq ?? 0) + 1 } : null })),
    kitchenDraft: null,
    setKitchenDraft: (kitchenDraft) => set({ kitchenDraft }),
    kitchenModule: null,
    openKitchenModule: (kitchenModule) => {
      if (kitchenModule === null && get().runSteps) get().flushRunSteps();
      set({ kitchenModule, ...(kitchenModule ? { selectedId: kitchenModule } : {}) });
    },
    kitchenPicker: null,
    openKitchenPicker: (kitchenPicker) => set({ kitchenPicker }),
    kitchenModulePicker: false,
    openKitchenModulePicker: (kitchenModulePicker, replaceId) =>
      set({
        kitchenModulePicker,
        kitchenModuleReplaceId: kitchenModulePicker ? (replaceId ?? null) : null,
        // Replace mode opens on the member's own group; closing it starts the next insert on the first tab.
        ...(kitchenModulePicker && replaceId ? { kitchenModuleTab: null, kitchenInsert: null } : !kitchenModulePicker && get().kitchenModuleReplaceId ? { kitchenModuleTab: null } : {}),
      }),
    kitchenModuleReplaceId: null,
    kitchenModuleTab: null,
    setKitchenModuleTab: (kitchenModuleTab) => set({ kitchenModuleTab }),
    kitchenInsert: null,
    setKitchenInsert: (kitchenInsert) => set({ kitchenInsert }),
    kitchenSheetHeight: 0,
    setKitchenSheetHeight: (kitchenSheetHeight) => {
      if (get().kitchenSheetHeight !== kitchenSheetHeight) set({ kitchenSheetHeight });
    },
    runEditingEnabled: enabled,

    loadKitchenCatalog: () => loadLineCatalog(KITCHEN_LINE_SLUG),
    loadLineCatalog,
    previewKitchen: (request) => {
      const e = env();
      const req = createRequest(request);
      if (!e || !req) return { refused: 'unavailable' };
      return planKitchen(e.room, e.scene, e.templates, req, { dims: e.dims, maxRuns: KITCHEN_RUN_LIMIT, maxMembers: KITCHEN_MEMBER_LIMIT });
    },

    commitRun,

    previewStorage: (draft) => {
      const e = env();
      return e ? planStorageDraft(e, draft) : { refused: 'unavailable' };
    },

    createStorage: (draft, limit) => {
      const e = env();
      if (!storageEnabled() || !e) return fail(RUN_LOCKED);
      const skipped = { count: 0 };
      const plan = planStorageDraft(e, draft, idGen(), skipped);
      if ('refused' in plan) return failWith(planRefusal(plan));
      // One commit for the run, its modules and the chosen interior: one undo step.
      const r = commitRun(
        (scene) => addMembers(e, { ...scene, kitchenRuns: [...(scene.kitchenRuns ?? []), ...plan.runs] }, plan.runs, plan.members),
        { limit },
      );
      return r.ok ? { ...r, ids: plan.runs.map((x) => x.id), ...(skipped.count ? { presetSkipped: skipped.count } : {}) } : r;
    },

    setStorageRun: (runId, patch, options = {}) => {
      const e = env();
      if (!storageEnabled() || !e) return fail(RUN_LOCKED);
      let skipped = 0;
      const mutate = (scene: SceneDocument): SceneDocument | RunRefusal => {
        const applied = applyStorageRun(scene, e.room, e.templates, runId, patch);
        if (isRefusal(applied)) return applied;
        skipped = applied.skipped;
        return applied.scene;
      };
      const r = options.preview ? dryRun(mutate) : commitRun(mutate);
      return r.ok ? { ...r, lookSkipped: skipped } : r;
    },

    setRunInterior: (runId, edit, options = {}) => {
      const e = env();
      if (!storageEnabled() || !e) return fail(RUN_LOCKED);
      let counts = { applied: 0, skipped: 0 };
      const mutate = (scene: SceneDocument): SceneDocument | RunRefusal => {
        const done = applyRunInterior(scene, e.templates, runId, edit, options.reference);
        if (isRefusal(done)) return done;
        counts = done;
        return done.scene;
      };
      const r = options.preview ? dryRun(mutate) : options.coalesce ? step(mutate) : commitRun(mutate);
      return r.ok ? { ...r, interiorApplied: counts.applied, interiorSkipped: counts.skipped } : r;
    },

    setRunPresetWithTopBox: (runId, preset, moduleId) => {
      const e = env();
      if (!storageEnabled() || !e) return fail(RUN_LOCKED);
      let counts = { applied: 0, skipped: 0 };
      const r = commitRun((scene) => {
        const done = applyPresetWithTopBox(scene, e.templates, runId, preset, moduleId);
        if (isRefusal(done)) return done;
        counts = done;
        return done.scene;
      });
      return r.ok ? { ...r, interiorApplied: counts.applied, interiorSkipped: counts.skipped } : r;
    },

    createKitchen: (request, limit) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const req = createRequest(request);
      if (!req) return fail('editor.kitchen.unavailable');
      const plan = planKitchen(e.room, e.scene, e.templates, req, { dims: e.dims, newId: idGen(), maxRuns: KITCHEN_RUN_LIMIT, maxMembers: KITCHEN_MEMBER_LIMIT });
      if ('refused' in plan) return failWith(planRefusal(plan));
      const r = commitRun(
        (scene) => {
          const withRuns = { ...scene, kitchenRuns: [...(scene.kitchenRuns ?? []), ...plan.runs] };
          return addMembers(e, withRuns, plan.runs, plan.members);
        },
        { limit },
      );
      return r.ok ? { ...r, ids: plan.runs.map((x) => x.id), summary: plan.summary } : r;
    },

    insertModule: (runId, productId, at, width) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const layout = e.layout(e.scene);
      const l = layout.runs.get(runId);
      if (!l?.frame) return fail('editor.kitchen.refuse.detached');
      const role = roleEntry(e, productId);
      if (!role || role.entry.lineStatus !== 'ACTIVE' || !role.entry.available) return fail('editor.kitchen.unavailable');
      if (!runKindAccepts(l.run.kind, role.entry.moduleType)) return fail('editor.kitchen.refuse.kind');
      // The new member takes its neighbour's look (and a wall unit its neighbour's height).
      const neighbour = neighbourFor(l.members, at);
      const look = lookOf([neighbour?.item]);
      const height = neighbourHeight(l.run.kind, neighbour?.height, role.payload.params.height);
      const w = width ?? e.s.products[productId]?.width ?? role.payload.params.width.min;
      const made = newModuleConfig(role, { width: w, ...(height !== undefined ? { height } : {}) }, look);
      if (!made.ok) return fail('editor.kitchen.refuse.config');
      const id = deps.newId();
      const placed = insertIntoRun({ ...l, cornerLimits: editLimits(layout, runId, l.members.length ? undefined : { width: w, depth: made.config.depth }) }, { id, width: made.config.width }, round4(at), 'ripple');
      if (!placed.ok) return failWith({ key: `editor.kitchen.refuse.${placed.reason}` });
      const r = commitRun((scene) => {
        const run = scene.kitchenRuns!.find((x) => x.id === runId)!;
        const offsets = new Map(placed.offsets);
        offsets.delete(id);
        const item = buildRunMember(e.room, run, e.s.products[productId] ?? { id: productId }, role.entry, made.config, round4(at), id);
        const next = { ...withOffsets(scene, offsets), items: [...withOffsets(scene, offsets).items, item] };
        return obstacleRefusal(e, next, runId, scene) ?? next;
      });
      return r.ok ? { ...r, ids: [id] } : r;
    },

    moveModule: (id, t, options = {}) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const target = round4(Math.max(0, t));
      if (options.transient) return commitRun((scene) => withOffsets(scene, new Map([[id, target]])), { transient: true });
      const drag = dragLayoutOf(e, id);
      if (!drag) return fail('editor.kitchen.refuse.detached');
      const ok = runDragCheck(drag.layout, id, target, drag.obstacles);
      if (!ok.ok) return fail(`editor.kitchen.refuse.${ok.reason}`);
      // The module sheet's "Konum" stepper (m10) coalesces like the size steppers (m6).
      const mutate = (scene: SceneDocument) => withOffsets(scene, new Map([[id, target]]));
      return options.coalesce ? step(mutate) : commitRun(mutate);
    },

    swapModule: (id, direction) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const hit = located(e, id);
      if (!hit?.l.frame) return fail('editor.kitchen.refuse.detached');
      const { l, m } = hit;
      if (isCornerModule(m)) return fail('editor.kitchen.refuse.cornerSwap');
      const n = l.members.find((x) => x !== m && (direction > 0 ? Math.abs(x.t0 - m.t1) <= RUN_EPS : Math.abs(x.t1 - m.t0) <= RUN_EPS));
      if (!n) return fail('editor.kitchen.refuse.noNeighbour');
      if (isCornerModule(n)) return fail('editor.kitchen.refuse.cornerSwap');
      const [first, second] = direction > 0 ? [m, n] : [n, m];
      const offsets = new Map([[second.item.id, first.t0], [first.item.id, first.t0 + second.width]]);
      return commitRun((scene) => {
        const next = withOffsets(scene, offsets);
        return obstacleRefusal(e, next, l.run.id, scene) ?? next;
      });
    },

    resizeModule: (id, size, options = {}) => {
      const mutate = (scene: SceneDocument): SceneDocument | RunRefusal => {
        const e = env()!;
        const hit = memberOf(e, e.layout(scene), id);
        if (!hit?.l.frame || !hit.m.item.config) return { key: 'editor.kitchen.refuse.detached' };
        const { l, m } = hit;
        const before = m.item.config!;
        const resized: PlacedItemConfig = { ...before, ...(size.width !== undefined ? { width: round4(size.width) } : {}), ...(size.height !== undefined ? { height: round4(size.height) } : {}), ...(size.depth !== undefined ? { depth: round4(size.depth) } : {}) };
        // CV3-09 §7.2: a storage module's fixed zone heights and bay widths scale with its clear size (`fitInterior`).
        const entry = e.templates.get(m.item.productId);
        const config = reconfigured(e, m.item, entry ? fitInteriorOf(entry, before, resized) : resized);
        if (isRefusal(config)) return config;
        const offsets = widthOffsets(e, scene, l, id, config.width);
        if (isRefusal(offsets)) return offsets;
        const next = withOffsets({ ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, config } : i)) }, offsets);
        return obstacleRefusal(e, next, l.run.id, scene) ?? next;
      };
      if (!enabled() || !env()) return fail(RUN_LOCKED);
      return options.preview ? dryRun(mutate) : options.coalesce ? step(mutate) : commitRun(mutate);
    },

    setModuleConfig: (id, patch, options = {}) => {
      const mutate = (scene: SceneDocument): SceneDocument | RunRefusal => {
        const e = env()!;
        const item = scene.items.find((i) => i.id === id && i.runId !== undefined && i.slot === undefined);
        if (!item?.config) return { key: 'editor.kitchen.refuse.detached' };
        // blindSide follows the corner (`setCorner`); it is never set here.
        if (patch.options && 'blindSide' in patch.options && patch.options.blindSide !== item.config.options.blindSide) return { key: 'editor.kitchen.refuse.config' };
        const { options: opts, ...finishes } = patch;
        const before = item.config;
        let wanted: PlacedItemConfig = { ...before, ...finishes, options: { ...before.options, ...opts } };
        // CV3-09 §7.2: a storage module's top box (or any size-changing option) moves its clear height, so the interior follows (an explicit one is as given).
        const entry = e.templates.get(item.productId);
        if (entry && patch.interior === undefined) wanted = fitInteriorOf(entry, before, wanted);
        const config = reconfigured(e, item, wanted);
        if (isRefusal(config)) return config;
        return { ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, config } : i)) };
      };
      if (!enabled() || !env()) return fail(RUN_LOCKED);
      return options.preview ? dryRun(mutate) : options.coalesce ? step(mutate) : commitRun(mutate);
    },

    changeModuleTemplate: (id, productId, options) => {
      const e = env();
      // A preview only reports: it never posts a notice (the picker shows the reason on the card).
      const bail = (key: string): RunActionResult => (options?.preview ? refused(key) : fail(key));
      if (!enabled() || !e) return bail(RUN_LOCKED);
      const hit = located(e, id);
      if (!hit?.l.frame || !hit.m.item.config) return bail('editor.kitchen.refuse.detached');
      const { l, m } = hit;
      const role = roleEntry(e, productId);
      if (!role || role.entry.lineStatus !== 'ACTIVE' || !role.entry.available) return bail('editor.kitchen.unavailable');
      if (!runKindAccepts(l.run.kind, role.entry.moduleType)) return bail('editor.kitchen.refuse.kind');
      // CV3-05a6: a module is replaced within its own line (never a mixed-line kitchen).
      if (role.entry.lineId !== e.templates.get(m.item.productId)?.lineId) return bail('editor.kitchen.refuse.otherLine');
      const look = lookOf([m.item]);
      const params = role.payload.params;
      const height = inRange(m.height, params.height) ? m.height : undefined;
      // The width is kept, else the nearest standard (the smaller on a tie), else clamped into the range.
      const standards = [...(params.width.standard ?? [])].sort((a, b) => Math.abs(a - m.width) - Math.abs(b - m.width) || a - b);
      const widths = [m.width, ...standards, Math.min(params.width.max, Math.max(params.width.min, m.width))];
      let made: ReturnType<typeof newModuleConfig> | null = null;
      for (const w of widths) {
        made = newModuleConfig(role, { width: w, ...(height !== undefined ? { height } : {}) }, look);
        if (made.ok) break;
      }
      if (!made?.ok) return bail('editor.kitchen.refuse.config');
      const config = made.config;
      const mutate = (scene: SceneDocument) => {
        const offsets = widthOffsets(e, scene, l, id, config.width);
        if (isRefusal(offsets)) return offsets;
        const product = e.s.products[productId];
        const next = withOffsets(
          {
            ...scene,
            items: scene.items.map((i) =>
              i.id === id
                ? { ...i, productId, variantId: null, assetVersion: product?.asset?.version ?? 1, anchor: CONFIG_MODULE_ANCHOR[role.entry.moduleType], config }
                : i,
            ),
          },
          offsets,
        );
        return obstacleRefusal(e, next, l.run.id, scene) ?? next;
      };
      return options?.preview ? dryRun(mutate) : commitRun(mutate);
    },

    removeModule: (id, options = {}) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const hit = located(e, id);
      if (!hit) return fail('editor.kitchen.refuse.detached');
      const { l, m } = hit;
      const name = e.s.products[hit.m.item.productId]?.name ?? '';
      // The row that takes focus once this one is gone: the next module of the run, else the previous, else the sheet.
      const at = l.members.findIndex((x) => x.item.id === id);
      const neighbour = l.members[at + 1]?.item.id ?? l.members[at - 1]?.item.id ?? 'sheet';
      // MJ3: the run's last member takes the run, and the partner's corner module, as `removeRun` does.
      if (l.members.length === 1 && l.members[0]!.item.id === id) {
        const r = get().removeRun(l.run.id, options);
        if (r.ok && !options.preview) {
          get().announceRun('editor.kitchen.module.runRemoved');
          get().focusKitchen('sheet');
        }
        return r;
      }
      // m10 / MJ1 / mn1: the chain right behind it closes up, unless it reaches the far end (`pullBack`).
      const variant = (close: boolean) => {
        const plan = removalPlan(e.scene, id);
        const offsets = close ? pullBack(e, l, m.t1, m.width, [id]) : new Map<string, number>();
        const next = withOffsets(plan.scene, offsets);
        return (offsets.size && l.frame && obstacleRefusal(e, next, l.run.id, e.scene)) || next;
      };
      const closed = variant(true);
      const ok = (x: SceneDocument | RunRefusal): x is SceneDocument => !isRefusal(x) && !isRefusal(check(e.scene, cleaned(e.scene, x)));
      // When closing is refused (a door, a new BLOCK), the members stay where they are.
      const next = ok(closed) ? closed : variant(false);
      const removed = e.scene.items.filter((i) => i.id !== id && !isRefusal(next) && !next.items.some((x) => x.id === i.id)).map((i) => i.id);
      const r = options.preview ? dryRun(() => next) : commitRun(() => next);
      if (r.ok && !options.preview) {
        get().announceRun(removed.length ? 'editor.kitchen.module.removedWith' : 'editor.kitchen.module.removed', { name, n: removed.length + 1 });
        get().focusKitchen(neighbour);
      }
      return r.ok ? { ...r, removed } : r;
    },

    setLook: (scope, patch) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      let skipped = 0;
      const r = commitRun((scene) => {
        const applied = applyLook(scene, e.templates, scope, patch);
        skipped = applied.skipped;
        return applied.scene;
      });
      return r.ok ? { ...r, lookSkipped: skipped } : r;
    },

    setRunParts: (scope, patch) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      return commitRun((scene) => applyRunParts(scene, e.templates, scope, patch));
    },

    setCorner: (vertex, kind, choice, options = {}) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const layout = e.layout(e.scene);
      const c = layout.corners.find((x) => x.vertex === vertex && layout.runs.get(x.runs[0])?.run.kind === kind && (x.status === 'ok' || x.status === 'angle'));
      if (!c) return fail('editor.kitchen.refuse.notACorner');
      // B1 (1) / n3: the current choice (ADR-05a-2, read from the layout) changes nothing.
      if (c.linked && c.type === choice.type && (c.owner === c.runs[1] ? 'Q' : 'P') === choice.owner) return { ok: true, changed: false };
      const lineId = lineOf(layout.runs.get(c.runs[0])) ?? lineOf(layout.runs.get(c.runs[1]));
      if (!lineId) return fail('editor.kitchen.unavailable');
      const roles = kitchenRoles(e.templates, lineId);
      const role = kind === 'WALL' ? roles.wallCorner : choice.type === 'L' ? roles.cornerL : choice.type === 'BLIND' ? roles.cornerBlind : undefined;
      if (choice.type !== 'NONE' && !role) return fail('editor.kitchen.unavailable');
      const change = cornerChange(e, e.scene, layout, c, choice, role, lineId);
      if (isRefusal(change)) return failWith(change);
      const result = (r: RunActionResult): RunActionResult =>
        r.ok ? { ...r, ...(change.moduleId ? { ids: [change.moduleId] } : {}), removed: change.removed } : r;
      // 05a4 confirms first when user items would go with the corner module (`removed`).
      if (options.preview) return result(dryRun(() => change.scene));
      return result(commitRun(() => change.scene));
    },

    fillRun: (runId) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const l = e.layout(e.scene).runs.get(runId);
      if (!l?.frame) return fail('editor.kitchen.refuse.detached');
      const lineId = lineOf(l);
      if (!lineId) return fail('editor.kitchen.unavailable');
      const plan = planRunFill(e.room, e.scene, e.templates, runId, { lineId, look: lookOf(l.members.map((m) => m.item)), dims: e.dims, newId: idGen() });
      if ('refused' in plan) return failWith(planRefusal(plan));
      if (!plan.members.length) return fail('editor.kitchen.refuse.nothing');
      const r = commitRun((scene) => addMembers(e, scene, scene.kitchenRuns ?? [], plan.members));
      return r.ok ? { ...r, ids: plan.members.map((m) => m.id), free: plan.free } : r;
    },

    addEndPanels: (scope) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const ids = runIdsOf(e.scene, scope, 'BASE');
      const layout = e.layout(e.scene);
      const lineId = ids.map((id) => lineOf(layout.runs.get(id))).find((x) => x) ?? null;
      if (!lineId) return fail('editor.kitchen.unavailable');
      const roles = kitchenRoles(e.templates, lineId);
      const panel = roles.endPanel;
      if (!panel) return fail('editor.kitchen.unavailable');
      const plan = planEndPanels(e.room, e.scene, ids, e.templates, e.dims, { panelT: panel.entry.lineCarcass.panelT });
      const warnings = plan.skipped.map((s) => ({ code: 'panelSkipped' as const, runId: s.runId, reason: s.reason }));
      // mn10: every open end skipped → nothing changes, with the reasons for the sheet.
      if (!plan.panels.length) return warnings.length ? { ok: true, changed: false, warnings } : fail('editor.kitchen.refuse.nothing');
      const planned: PlannedMember[] = [];
      for (const p of plan.panels) {
        const look = lookOf(layout.runs.get(p.runId)?.members.map((m) => m.item) ?? []);
        const made = newModuleConfig(panel, { width: panel.payload.params.width.min, height: p.height }, look);
        if (!made.ok) return fail('editor.kitchen.refuse.config');
        planned.push({ id: deps.newId(), runId: p.runId, productId: panel.productId, role: 'endPanel', anchor: 'FLOOR', runOffset: p.runOffset, config: made.config });
      }
      const r = commitRun((scene) => {
        const moved = withOffsets(
          { ...scene, kitchenRuns: scene.kitchenRuns?.map((run) => (plan.insets.has(run.id) ? { ...run, inset: plan.insets.get(run.id)! } : run)) },
          plan.offsets,
        );
        return addMembers(e, moved, moved.kitchenRuns ?? [], planned);
      });
      return r.ok ? { ...r, ids: planned.map((m) => m.id), warnings } : r;
    },

    addWallRun: (baseRunId, options = {}, limit) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const l = e.layout(e.scene).runs.get(baseRunId);
      if (!l?.frame || l.run.kind !== 'BASE') return fail('editor.kitchen.refuse.detached');
      const lineId = lineOf(l);
      if (!lineId) return fail('editor.kitchen.unavailable');
      const plan = planWallRunsFor(e.room, e.scene, e.templates, baseRunId, { ...options, autoFill: true }, {
        lineId, look: lookOf(l.members.map((m) => m.item)), dims: e.dims, newId: idGen(), maxRuns: KITCHEN_RUN_LIMIT, maxMembers: KITCHEN_MEMBER_LIMIT,
      });
      if ('refused' in plan) return failWith(planRefusal(plan));
      const r = commitRun(
        (scene) => addMembers(e, { ...scene, kitchenRuns: [...(scene.kitchenRuns ?? []), ...plan.runs] }, plan.runs, plan.members),
        { limit },
      );
      return r.ok ? { ...r, ids: plan.runs.map((x) => x.id), warnings: plan.warnings } : r;
    },

    reattachRun: (runId) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const run = e.scene.kitchenRuns?.find((r) => r.id === runId);
      if (!run) return fail('editor.kitchen.refuse.detached');
      const ref = suggestReattach(e.room, run, e.scene);
      if (!ref) return fail('editor.kitchen.refuse.noWall');
      const probe = layoutRuns(e.room, { items: [], kitchenRuns: [{ ...run, wall: ref, inset: 0 }] }).runs.get(runId)?.frame;
      if (!probe) return fail('editor.kitchen.refuse.noWall');
      // m9: the inset that keeps the members where their cached poses are (the mean over the members).
      const insets = membersOfRun(e.scene, runId).map((m) => {
        const along = (m.position.x - probe.wall.start[0]) * probe.wall.dir[0] + (m.position.z - probe.wall.start[1]) * probe.wall.dir[1];
        const near = along - (m.runOffset ?? 0) - m.config!.width / 2;
        return run.fixedEnd === 'END' ? probe.wallLength - along - (m.runOffset ?? 0) - m.config!.width / 2 : near;
      });
      const inset = Math.max(0, round4(insets.reduce((a, b) => a + b, 0) / Math.max(1, insets.length)));
      // mn9: a corner link survives only when the partner's wall meets the new wall at that vertex (else the repair would
      // raise CORNER_MISMATCH 'not-adjacent' and be refused); the dropped links go on both sides.
      const n = e.room.floorPolygon.length;
      const index = 'wallId' in ref ? (e.room.walls ?? []).findIndex((w) => w.id === ref.wallId) : -1;
      const layout = e.layout(e.scene);
      const keeps = (side: 'start' | 'end', partnerId: string) => {
        const partner = layout.runs.get(partnerId)?.frame?.roomWallIndex;
        return index >= 0 && partner !== undefined && partner !== null && partner === (side === 'start' ? (index - 1 + n) % n : (index + 1) % n);
      };
      const dropped = (['start', 'end'] as const).filter((side) => run.corners?.[side] !== undefined && !keeps(side, run.corners[side]!));
      return commitRun((scene) => {
        let next: SceneDocument = { ...scene, kitchenRuns: scene.kitchenRuns?.map((r) => (r.id === runId ? { ...r, wall: ref, inset } : r)) };
        for (const side of dropped) {
          const partnerId = run.corners![side]!;
          next = {
            ...next,
            kitchenRuns: next.kitchenRuns?.map((r) => {
              const own = r.id === runId ? side : r.id === partnerId ? (side === 'start' ? 'end' : 'start') : null;
              if (!own || !r.corners || (r.id === partnerId && r.corners[own] !== runId)) return r;
              const corners = { ...r.corners };
              delete corners[own];
              const { corners: _drop, ...rest } = r;
              return Object.keys(corners).length ? { ...rest, corners } : rest;
            }),
          };
        }
        return next;
      });
    },

    removeRun: (runId, options = {}) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      if (!e.scene.kitchenRuns?.some((r) => r.id === runId)) return fail('editor.kitchen.refuse.detached');
      const members = new Set(e.scene.items.filter((i) => i.runId === runId && i.slot === undefined).map((i) => i.id));
      // MJ3: the members (with their guests) go, each partner's corner module at a shared vertex goes with them, then
      // the run and the partners' corner entries — one step.
      const emptied = withoutItems(e.scene, members);
      const corners = withoutRunCorners(e, emptied, runId);
      if (isRefusal(corners)) return failWith(corners);
      const next = withoutRun(corners.scene, runId);
      const removed = e.scene.items.filter((i) => !next.items.some((x) => x.id === i.id)).map((i) => i.id);
      const r = options.preview ? dryRun(() => next) : commitRun(() => next);
      return r.ok ? { ...r, removed, cornersCleared: corners.cleared } : r;
    },

    startRunDrag: (id, pointerId) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      if (get().dragging) return fail('editor.kitchen.refuse.dragging');
      if (get().runSteps) get().flushRunSteps();
      const drag = dragLayoutOf(env()!, id);
      if (!drag) return fail('editor.kitchen.refuse.detached');
      const start = get().scene!;
      set({
        dragging: true,
        dragStartScene: start,
        dragPointerId: pointerId,
        runDrag: { id, runId: drag.hit.l.run.id, pointerId, offset: drag.hit.m.t0, invalid: false, start, layout: drag.layout, snapLayout: drag.snapLayout, obstacles: drag.obstacles },
      });
      return { ok: true, changed: false };
    },

    moveRunDrag: (t) => {
      const d = get().runDrag;
      if (!d) return null;
      const member = d.layout.members.find((m) => m.item.id === d.id)!;
      const quantised = Math.round(t * 100) / 100;
      // Magnetic flush (CV3-05a3 phone test): within RUN_DRAG_SNAP of an edge it lands exactly on it; `round4` is the stored 0.1 mm.
      const snapped = round4(snapAlongRun(d.snapLayout, member.width, quantised, RUN_DRAG_SNAP).runOffset);
      const result = runDragCheck(d.layout, d.id, snapped, d.obstacles);
      if (!result.ok) {
        if (!d.invalid) set({ runDrag: { ...d, invalid: true } });
        return result;
      }
      const moved = Math.abs(snapped - d.offset) > EPS;
      const next = { ...d, offset: snapped, invalid: false };
      // A move that changes nothing (the finger is still inside one snap or 1 cm step) writes nothing at all.
      if (!moved) {
        if (d.invalid) set({ runDrag: next });
        return result;
      }
      const written = commitRun((scene) => withOffsets(scene, new Map([[d.id, snapped]])), { transient: true, runDrag: next });
      // A refusal (member limit, placement limit) leaves the scene where it is: the outline turns red and keeps the real offset.
      if (!written.ok) set({ runDrag: { ...d, invalid: true } });
      else if (!written.changed) set({ runDrag: next });
      return result;
    },

    endRunDrag: (pointerId) => {
      const d = get().runDrag;
      if (!d) return { ok: true, changed: false };
      if (pointerId !== undefined && pointerId !== d.pointerId) return { ok: true, changed: false };
      const s = get();
      const clear = { dragging: false, dragPointerId: null, dragStartScene: null, runDrag: null } as const;
      const was = d.start.items.find((i) => i.id === d.id)?.runOffset;
      const now = s.scene?.items.find((i) => i.id === d.id)?.runOffset;
      // Back at the start offset: no undo step, no dirty flag (the scene is the start in everything but identity).
      if (!s.room || !s.scene || s.scene === d.start || (was !== undefined && now !== undefined && Math.abs(was - now) <= EPS)) {
        if (s.scene && s.scene !== d.start) {
          const start = withCurrentCameras(d.start, s.scene); // S1-01 D2: cameras live outside the drag snapshot
          set({ ...clear, scene: start, dirty: differsFromSaved(s.savedContent, start, s.name), validation: validate(s.room!, start) });
          return { ok: true, changed: false };
        }
        set(clear);
        return { ok: true, changed: false };
      }
      // The drop keeps the last valid position (the scene), checked in full against the scene before the drag.
      const result = check(d.start, s.scene);
      if (isRefusal(result)) {
        const start = withCurrentCameras(d.start, s.scene); // S1-01 D2
        set({ ...clear, scene: start, dirty: differsFromSaved(s.savedContent, start, s.name), validation: validate(s.room, start) });
        return failWith(result);
      }
      write(d.start, result.next, result.validation!, { ...clear, ...reseatPatch(result) });
      return { ok: true, changed: true };
    },

    cancelRunDrag: () => {
      const d = get().runDrag;
      if (!d) return;
      const room = get().room;
      // S1-01 D2 (a partial run-drag stub in tests carries no start: the swap is then as before).
      const start = d.start ? withCurrentCameras(d.start, get().scene) : d.start;
      set({
        dragging: false,
        dragPointerId: null,
        dragStartScene: null,
        runDrag: null,
        scene: start,
        dirty: differsFromSaved(get().savedContent, start, get().name),
        ...(room ? { validation: validate(room, start) } : {}),
      });
    },

    flushRunSteps,
  };
}

/**
 * CV3-09s §3.5: the one notice after a re-seat: the guests removed (no shelf, top or floor spot held them) win over the ones put on
 * the floor, which win over the ones put on another level (shelf cell or top). A guest only re-levelled or clamped on its own level
 * (the module grew, narrowed or moved) gets no notice: it visibly stays where it was. Null when nothing is worth telling.
 */
export function reseatNotice(relevelled: number, toFloor: number, removed = 0): RunRefusal | null {
  if (removed > 0) return { key: 'editor.storage.shelf.removed', params: { count: removed } };
  if (toFloor > 0) return { key: 'editor.storage.shelf.toFloor', params: { count: toFloor } };
  if (relevelled > 0) return { key: 'editor.storage.shelf.reseated', params: { count: relevelled } };
  return null;
}

/** Removes `ids` and every item built into or standing on them (transitively); the runs stay (`setCorner`). */
function withoutItems(scene: SceneDocument, ids: ReadonlySet<string>): SceneDocument {
  const gone = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of scene.items) {
      const host = item.slot?.hostItemId ?? item.parentItemId;
      if (!gone.has(item.id) && host !== undefined && gone.has(host)) {
        gone.add(item.id);
        grew = true;
      }
    }
  }
  return { ...scene, items: scene.items.filter((i) => !gone.has(i.id)) };
}
