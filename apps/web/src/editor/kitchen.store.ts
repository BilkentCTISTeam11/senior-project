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
  configuredItemProblem,
  editLimits,
  insertIntoRun,
  isCornerModule,
  kitchenAvailable,
  kitchenRoles,
  layoutRuns,
  newModuleConfig,
  obstacleHit,
  placementCount,
  planEndPanels,
  planKitchen,
  planRunFill,
  planWallRunsFor,
  removeFromRun,
  resizeInRun,
  runDragCheck,
  runKindAccepts,
  runObstacles,
  snapAlongRun,
  suggestReattach,
  DEFAULT_KITCHEN_LOOK,
  type CornerChoice,
  type KitchenLook,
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
  type ValidationResult,
} from '@keyif/scene-engine';
import { CONFIG_MODULE_ANCHOR, type KitchenRun, type PlacedItem, type PlacedItemConfig, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { buildRunMember } from './buildPlacedItem';
import type { EditorProduct } from './editor.api';
import type { EditorState } from './editor.store';
import {
  KITCHEN_LINE_SLUG,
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
import { deriveRunPoses, editorFurnitureBaseline, removalPlan, RUN_LOCKED } from './runs';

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
  runDrag: RunDrag | null;
  /** m6: the scene before a chain of coalesced stepper presses. */
  runSteps: { start: SceneDocument } | null;
  /** The last refusal of a run action (the sheet announces it in its live region). */
  runNotice: { refusal: RunRefusal; seq: number } | null;
  /** §5.1: `customFurnitureEnabled && !readOnly`. */
  runEditingEnabled: () => boolean;
  loadKitchenCatalog: () => Promise<boolean>;
  /** The setup summary: the plan of `request` without writing it. */
  previewKitchen: (request: KitchenCreateRequest) => KitchenPlan | KitchenPlanRefusal;
  commitRun: (mutate: (scene: SceneDocument) => SceneDocument | RunRefusal, options?: { transient?: boolean; limit?: number | null }) => RunActionResult;
  createKitchen: (request: KitchenCreateRequest, limit?: number | null) => RunActionResult;
  insertModule: (runId: string, productId: string, at: number, width?: number) => RunActionResult;
  moveModule: (id: string, t: number, options?: { transient?: boolean; coalesce?: boolean }) => RunActionResult;
  swapModule: (id: string, direction: 1 | -1) => RunActionResult;
  resizeModule: (id: string, size: { width?: number; height?: number }, options?: { coalesce?: boolean }) => RunActionResult;
  setModuleConfig: (id: string, patch: ModuleConfigPatch, options?: { coalesce?: boolean }) => RunActionResult;
  changeModuleTemplate: (id: string, productId: string) => RunActionResult;
  removeModule: (id: string) => RunActionResult;
  setLook: (scope: RunScope, patch: ModuleLookPatch) => RunActionResult;
  setRunParts: (scope: RunScope, patch: RunPartsPatch) => RunActionResult;
  setCorner: (vertex: number, kind: 'BASE' | 'WALL', choice: CornerChoice) => RunActionResult;
  fillRun: (runId: string) => RunActionResult;
  addEndPanels: (scope: RunScope) => RunActionResult;
  addWallRun: (baseRunId: string, options?: { wallHeight?: 0.72 | 0.9; ceilingClose?: boolean }, limit?: number | null) => RunActionResult;
  reattachRun: (runId: string) => RunActionResult;
  removeRun: (runId: string) => RunActionResult;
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
const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;
const inRange = (v: number, r: { min: number; max: number }) => v >= r.min - EPS && v <= r.max + EPS;
const isRefusal = (x: unknown): x is RunRefusal => typeof x === 'object' && x !== null && 'key' in x && !('items' in x);

const LOOK_KINDS = ['frontFinish', 'handle', 'carcass'] as const;

/** The most common value (ties: the first seen). */
function modeOf(values: readonly (string | undefined)[]): string | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  for (const v of values) {
    if (v === undefined) continue;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (best === undefined || n > counts.get(best)!) best = v;
  }
  return best;
}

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

  const lookOf = (items: readonly (PlacedItem | undefined)[]): KitchenLook => {
    const configs = items.map((i) => i?.config).filter((c): c is PlacedItemConfig => !!c);
    return {
      ...DEFAULT_KITCHEN_LOOK,
      ...Object.fromEntries(
        LOOK_KINDS.flatMap((k) => {
          const v = modeOf(configs.map((c) => c[k]));
          return v === undefined ? [] : [[k, v]];
        }),
      ),
    };
  };

  const roleEntry = (e: Env, productId: string): KitchenRoleEntry | null => {
    const entry = e.templates.get(productId);
    const payload = entry?.revisions.get(entry.currentRev);
    return entry && payload ? { productId, entry, payload } : null;
  };

  /** The edit layout of a run: `editLimits` as its corner limits (§4.2), with `exclude` taken out for its own move. */
  const editLayout = (e: Env, scene: SceneDocument, runId: string, exclude?: { id: string; width: number; depth: number }) => {
    const layout = e.layout(scene);
    const l = layout.runs.get(runId)!;
    const without = exclude ? e.layout({ ...scene, items: scene.items.filter((i) => i.id !== exclude.id) }) : layout;
    return { layout, l: { ...l, cornerLimits: editLimits(without, runId, exclude) } as RunLayout };
  };

  /** The first hard obstacle a module of the run meets at its new interval. */
  const obstacleOf = (
    obstacles: readonly RunObstacle[],
    spans: readonly { moduleType: RunLayout['members'][number]['moduleType']; height: number; t0: number; t1: number }[],
  ) => spans.map((s) => obstacleHit(obstacles, s, s.t0, s.t1)).find((o) => o !== undefined);

  const withOffsets = (scene: SceneDocument, offsets: ReadonlyMap<string, number>): SceneDocument =>
    offsets.size ? { ...scene, items: scene.items.map((i) => (offsets.has(i.id) ? { ...i, runOffset: offsets.get(i.id)! } : i)) } : scene;

  /** §5.1 steps 2–4 without writing: the derived scene, or why it is refused. */
  const check = (
    start: SceneDocument,
    mutated: SceneDocument,
    options: { transient?: boolean; limit?: number | null } = {},
  ): { next: SceneDocument; validation: ValidationResult | null } | RunRefusal => {
    const s = get();
    const room = s.room!;
    const next = deriveRunPoses(room, roundRuns(mutated), deps.dimsOf(s.products), s.templates, mutated, s.customFurnitureBaseline.runPoses);
    if ((next.kitchenRuns?.length ?? 0) > KITCHEN_RUN_LIMIT) return { key: 'editor.kitchen.limit.runs', params: { limit: KITCHEN_RUN_LIMIT } };
    const members = (scene: SceneDocument) => scene.items.filter((i) => i.runId !== undefined && i.slot === undefined).length;
    if (members(next) > KITCHEN_MEMBER_LIMIT && members(next) > members(start)) return { key: 'editor.kitchen.limit.modules', params: { limit: KITCHEN_MEMBER_LIMIT } };
    if (options.limit !== undefined && options.limit !== null) {
      const count = placementCount(next);
      // A design already over its plan (a downgrade) may still be edited, as long as it does not grow.
      if (count > options.limit && count > placementCount(start)) return { key: 'editor.placementLimit', params: { limit: options.limit } };
    }
    if (options.transient) return { next, validation: null };
    const before = validate(room, start);
    const after = validate(room, next);
    const added = newBlocks(before, after);
    if (added.length) return { key: 'editor.kitchen.refuse.block', issue: added[0]! };
    return { next, validation: after };
  };

  /** Writes a checked scene as one undo step from `start`. */
  const write = (start: SceneDocument, next: SceneDocument, validation: ValidationResult, extra: Partial<EditorState> = {}) => {
    const s = get();
    set({
      scene: next,
      past: [...s.past.slice(-(deps.undoDepth - 1)), start],
      future: [],
      dirty: true,
      lastChangeAt: Date.now(),
      validation,
      placementNotice: null,
      runNotice: null,
      selectedId: s.selectedId && next.items.some((i) => i.id === s.selectedId) ? s.selectedId : null,
      ...extra,
    });
  };

  const commitRun: KitchenSlice['commitRun'] = (mutate, options = {}) => {
    if (!enabled()) return fail(RUN_LOCKED);
    if (!options.transient && get().runSteps) {
      const flushed = get().flushRunSteps();
      if (!flushed.ok) return flushed;
    }
    const s = get();
    if (!s.room || !s.scene) return fail('editor.kitchen.refuse.nothing');
    const start = s.scene;
    const mutated = mutate(start);
    if (isRefusal(mutated)) return failWith(mutated);
    if (mutated === start) return { ok: true, changed: false };
    const result = check(start, mutated, options);
    if (isRefusal(result)) return failWith(result);
    if (options.transient) {
      set({ scene: result.next, dirty: true, lastChangeAt: Date.now() });
      return { ok: true, changed: true };
    }
    write(start, result.next, result.validation!);
    return { ok: true, changed: true };
  };

  /** m6: one press of a coalesced stepper: applied at once (transient), committed after `STEP_COALESCE_MS`. */
  const step = (mutate: (scene: SceneDocument) => SceneDocument | RunRefusal): RunActionResult => {
    if (!enabled()) return fail(RUN_LOCKED);
    const scene = get().scene;
    if (!scene) return fail('editor.kitchen.refuse.nothing');
    const pending = get().runSteps;
    const r = commitRun(mutate, { transient: true });
    if (!r.ok || !r.changed) return r;
    if (!pending) set({ runSteps: { start: scene } });
    if (stepTimer) clearTimeout(stepTimer);
    stepTimer = setTimeout(() => {
      stepTimer = null;
      get().flushRunSteps();
    }, STEP_COALESCE_MS);
    return r;
  };

  const flushRunSteps = (): RunActionResult => {
    const pending = get().runSteps;
    if (stepTimer) {
      clearTimeout(stepTimer);
      stepTimer = null;
    }
    if (!pending) return { ok: true, changed: false };
    set({ runSteps: null });
    const s = get();
    if (!s.room || !s.scene || s.scene === pending.start) return { ok: true, changed: false };
    const result = check(pending.start, s.scene);
    if (isRefusal(result)) {
      set({ scene: pending.start, validation: validate(s.room, pending.start) });
      return failWith(result);
    }
    write(pending.start, result.next, result.validation!);
    return { ok: true, changed: true };
  };

  /** Members a plan or an engine helper adds, built through `buildRunMember`. */
  const addMembers = (e: Env, scene: SceneDocument, runs: readonly KitchenRun[], planned: readonly PlannedMember[]): SceneDocument | RunRefusal => {
    const byId = new Map(runs.map((r) => [r.id, r] as const));
    const items: PlacedItem[] = [];
    for (const m of planned) {
      const run = byId.get(m.runId);
      const entry = e.templates.get(m.productId);
      if (!run || !entry) return { key: 'editor.kitchen.refuse.config', params: { role: m.role } };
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
  const reconfigured = (e: Env, item: PlacedItem, config: PlacedItemConfig): PlacedItemConfig | RunRefusal => {
    const entry = e.templates.get(item.productId);
    if (!entry) return { key: 'editor.kitchen.refuse.config' };
    const next = { ...config, templateRev: entry.currentRev };
    return configuredItemProblem({ productId: item.productId, config: next }, e.templates) ? { key: 'editor.kitchen.refuse.config' } : next;
  };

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
    const delta = m.width - width;
    const offsets = new Map<string, number>();
    let edge = m.t1;
    for (const x of l.members) {
      if (x === m || x.t0 < m.t1 - RUN_EPS) continue;
      if (Math.abs(x.t0 - edge) > RUN_EPS) break;
      offsets.set(x.item.id, Math.max(0, x.t0 - delta));
      edge = x.t1;
    }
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

  const runIdsOf = (scene: SceneDocument, scope: RunScope, kind?: 'BASE' | 'WALL') =>
    (scene.kitchenRuns ?? []).filter((r) => (scope === 'kitchen' || r.id === scope.runId) && (!kind || r.kind === kind)).map((r) => r.id);

  const membersOfRun = (scene: SceneDocument, runId: string) => scene.items.filter((i) => i.runId === runId && i.slot === undefined && i.config);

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
    const { l: el } = editLayout(e, e.scene, hit.l.run.id, { id, width: hit.m.width, depth: hit.m.depth });
    const layout = { ...el, members: hit.l.members };
    const obstacles = runObstacles(hit.layout, hit.l.run.id, e.scene, e.dims, { room: e.room });
    return { hit, layout, snapLayout: { ...el, members: hit.l.members.filter((m) => m.item.id !== id) }, obstacles };
  };

  return {
    kitchenCatalog: { status: 'idle', lineId: null },
    runDrag: null,
    runSteps: null,
    runNotice: null,
    runEditingEnabled: enabled,

    loadKitchenCatalog: async () => {
      if (!enabled()) return false;
      set({ kitchenCatalog: { status: 'loading', lineId: get().kitchenCatalog.lineId } });
      try {
        // Loaded on demand, so the store module never pulls the API client (and i18n) in statically.
        const { fetchKitchenCatalog } = await import('./editor.api');
        const { lineId, products, templates: fresh } = await fetchKitchenCatalog(KITCHEN_LINE_SLUG);
        const s = get();
        const templates = mergeCatalogs(s.templates, fresh);
        const merged = { ...s.products, ...Object.fromEntries(products.map((p) => [p.id, p])) };
        const baseline = s.customFurnitureBaseline.saved ? editorFurnitureBaseline(s.customFurnitureBaseline.saved, templates) : { ...s.customFurnitureBaseline, templates };
        set({
          products: merged,
          templates,
          customFurnitureBaseline: baseline,
          kitchenCatalog: { status: kitchenAvailable(kitchenRoles(templates, lineId)) ? 'ready' : 'unavailable', lineId },
        });
        const after = get();
        if (after.room && after.scene) set({ validation: deps.validate(after, after.room, after.scene) });
        return get().kitchenCatalog.status === 'ready';
      } catch {
        set({ kitchenCatalog: { status: 'unavailable', lineId: get().kitchenCatalog.lineId } });
        return false;
      }
    },

    previewKitchen: (request) => {
      const e = env();
      const req = createRequest(request);
      if (!e || !req) return { refused: 'unavailable' };
      return planKitchen(e.room, e.scene, e.templates, req, { dims: e.dims, maxRuns: KITCHEN_RUN_LIMIT, maxMembers: KITCHEN_MEMBER_LIMIT });
    },

    commitRun,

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
      const neighbour = [...l.members].sort((a, b) => Math.abs((a.t0 + a.t1) / 2 - at) - Math.abs((b.t0 + b.t1) / 2 - at))[0];
      const look = lookOf([neighbour?.item]);
      const height = neighbour && l.run.kind === 'WALL' && inRange(neighbour.height, role.payload.params.height) ? neighbour.height : undefined;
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
        const config = reconfigured(e, m.item, { ...m.item.config!, ...(size.width !== undefined ? { width: round4(size.width) } : {}), ...(size.height !== undefined ? { height: round4(size.height) } : {}) });
        if (isRefusal(config)) return config;
        const offsets = widthOffsets(e, scene, l, id, config.width);
        if (isRefusal(offsets)) return offsets;
        const next = withOffsets({ ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, config } : i)) }, offsets);
        return obstacleRefusal(e, next, l.run.id, scene) ?? next;
      };
      if (!enabled() || !env()) return fail(RUN_LOCKED);
      return options.coalesce ? step(mutate) : commitRun(mutate);
    },

    setModuleConfig: (id, patch, options = {}) => {
      const mutate = (scene: SceneDocument): SceneDocument | RunRefusal => {
        const e = env()!;
        const item = scene.items.find((i) => i.id === id && i.runId !== undefined && i.slot === undefined);
        if (!item?.config) return { key: 'editor.kitchen.refuse.detached' };
        // blindSide follows the corner (`setCorner`); it is never set here.
        if (patch.options && 'blindSide' in patch.options && patch.options.blindSide !== item.config.options.blindSide) return { key: 'editor.kitchen.refuse.config' };
        const { options: opts, ...finishes } = patch;
        const config = reconfigured(e, item, { ...item.config, ...finishes, options: { ...item.config.options, ...opts } });
        if (isRefusal(config)) return config;
        return { ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, config } : i)) };
      };
      if (!enabled() || !env()) return fail(RUN_LOCKED);
      return options.coalesce ? step(mutate) : commitRun(mutate);
    },

    changeModuleTemplate: (id, productId) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const hit = located(e, id);
      if (!hit?.l.frame || !hit.m.item.config) return fail('editor.kitchen.refuse.detached');
      const { l, m } = hit;
      const role = roleEntry(e, productId);
      if (!role || role.entry.lineStatus !== 'ACTIVE' || !role.entry.available) return fail('editor.kitchen.unavailable');
      if (!runKindAccepts(l.run.kind, role.entry.moduleType)) return fail('editor.kitchen.refuse.kind');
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
      if (!made?.ok) return fail('editor.kitchen.refuse.config');
      const config = made.config;
      return commitRun((scene) => {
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
      });
    },

    removeModule: (id) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const hit = located(e, id);
      if (!hit) return fail('editor.kitchen.refuse.detached');
      const { l, m } = hit;
      // R-mn1 (as for corners): the members beyond it stay when they reach the far end as one chain (a wall scribe or a
      // corner reserve), so a delete never pulls a run off its wall; the gap stays for `fillRun` or an insert.
      const farLimit = l.frame ? Math.min(l.frame.wallLength - l.run.inset, editLimits(layout0(e), l.run.id).free ?? Infinity) : Infinity;
      let reach = m.t1;
      for (const x of l.members) if (x.t0 >= m.t1 - RUN_EPS && Math.abs(x.t0 - reach) <= RUN_EPS) reach = x.t1;
      const anchored = reach > m.t1 + RUN_EPS && reach >= farLimit - FILLER_MIN;
      const variant = (close: boolean) => {
        const plan = removalPlan(e.scene, id);
        const { offsets } = l.frame ? removeFromRun(l, id, close) : { offsets: new Map<string, number>() };
        const next = withOffsets(plan.scene, offsets);
        return (close && l.frame && obstacleRefusal(e, next, l.run.id, e.scene)) || next;
      };
      // m10: closing the gap first; when that is refused (a door, a new BLOCK), the members stay where they are.
      const closed = anchored ? null : variant(true);
      if (closed && !isRefusal(closed) && !isRefusal(check(e.scene, closed))) return commitRun(() => closed);
      return commitRun(() => variant(false));
    },

    setLook: (scope, patch) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const runIds = new Set(runIdsOf(e.scene, scope));
      let skipped = 0;
      const r = commitRun((scene) => {
        const items = scene.items.map((item) => {
          if (item.runId === undefined || !runIds.has(item.runId) || item.slot !== undefined || !item.config) return item;
          const entry = e.templates.get(item.productId);
          const payload = entry?.revisions.get(entry.currentRev);
          if (!entry || !payload) {
            skipped++;
            return item;
          }
          const kinds = LOOK_KINDS.filter((k) => patch[k] !== undefined && payload.finishKinds.includes(k) && item.config![k] !== patch[k]);
          if (!kinds.length) return item;
          const config = reconfigured(e, item, { ...item.config, ...Object.fromEntries(kinds.map((k) => [k, patch[k]])) });
          if (isRefusal(config)) {
            skipped++;
            return item;
          }
          return { ...item, config };
        });
        // m5: a plinth or cornice in the run's old front colour follows the new front.
        const kitchenRuns = patch.frontFinish
          ? scene.kitchenRuns?.map((run) => {
              if (!runIds.has(run.id)) return run;
              const oldFront = modeOf(membersOfRun(scene, run.id).map((i) => i.config!.frontFinish));
              if (oldFront === undefined || oldFront === patch.frontFinish) return run;
              const next = { ...run };
              if (run.plinth?.finish === oldFront) next.plinth = { ...run.plinth, finish: patch.frontFinish! };
              if (run.cornice?.finish === oldFront) next.cornice = { ...run.cornice, finish: patch.frontFinish! };
              return next.plinth === run.plinth && next.cornice === run.cornice ? run : next;
            })
          : scene.kitchenRuns;
        const same = items.every((i, k) => i === scene.items[k]) && kitchenRuns === scene.kitchenRuns;
        return same ? scene : { ...scene, items, ...(kitchenRuns ? { kitchenRuns } : {}) };
      });
      return r.ok ? { ...r, lookSkipped: skipped } : r;
    },

    setRunParts: (scope, patch) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const ids = new Set(runIdsOf(e.scene, scope));
      return commitRun((scene) => {
        let changed = false;
        const kitchenRuns = scene.kitchenRuns?.map((run) => {
          if (!ids.has(run.id)) return run;
          const line = membersOfRun(scene, run.id).map((i) => e.templates.get(i.productId)).find((x) => x?.lineCarcassKnown);
          const next: KitchenRun = { ...run };
          if (run.kind === 'BASE') {
            if (patch.worktop !== undefined) next.worktop = { finish: patch.worktop };
            if (patch.plinth) {
              const front = modeOf(membersOfRun(scene, run.id).map((i) => i.config!.frontFinish)) ?? DEFAULT_KITCHEN_LOOK.frontFinish;
              next.plinth = {
                height: line?.lineCarcass.plinthH ?? run.plinth?.height ?? 0.1,
                recess: round4(patch.plinth.recess ?? run.plinth?.recess ?? line?.lineCarcass.toeRecess ?? 0.05),
                finish: patch.plinth.finish ?? run.plinth?.finish ?? front,
              };
            }
          } else if (patch.cornice !== undefined) {
            if (patch.cornice === null) delete next.cornice;
            else next.cornice = { height: round4(patch.cornice.height), finish: patch.cornice.finish };
          }
          if (JSON.stringify(next) === JSON.stringify(run)) return run;
          changed = true;
          return next;
        });
        return changed ? { ...scene, kitchenRuns } : scene;
      });
    },

    setCorner: (vertex, kind, choice) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      const layout = e.layout(e.scene);
      const c = layout.corners.find((x) => x.vertex === vertex && layout.runs.get(x.runs[0])?.run.kind === kind && (x.status === 'ok' || x.status === 'angle'));
      if (!c) return fail('editor.kitchen.refuse.notACorner');
      const lineId = lineOf(layout.runs.get(c.runs[0])) ?? lineOf(layout.runs.get(c.runs[1]));
      if (!lineId) return fail('editor.kitchen.unavailable');
      const roles = kitchenRoles(e.templates, lineId);
      const roleOf = kind === 'WALL' ? roles.wallCorner : choice.type === 'L' ? roles.cornerL : choice.type === 'BLIND' ? roles.cornerBlind : undefined;
      if (choice.type !== 'NONE' && !roleOf) return fail('editor.kitchen.unavailable');
      const module = roleOf && choice.type !== 'NONE' ? { width: roleOf.payload.params.width.min, depth: roleOf.payload.params.depth.min } : undefined;
      const plan = cornerChangePlan(layout, vertex, kind, choice, module ? { module } : undefined);
      if (!plan.ok) return fail(`editor.kitchen.refuse.${plan.reason}`);
      const [pId, qId] = c.runs;
      const removed = new Set([...plan.remove, ...plan.removeFillers]);
      const runsAt = [layout.runs.get(pId)!, layout.runs.get(qId)!];
      const look = lookOf([...plan.remove.map((id) => e.scene.items.find((i) => i.id === id)), ...runsAt.flatMap((l) => l.members.map((m) => m.item))]);
      let addedId: string | null = null;
      const r = commitRun((scene) => {
        // The corner modules (with their guests) and the dropped fillers go; the shifted members move.
        let next = removed.size ? withoutItems(scene, removed) : scene;
        next = withOffsets(next, plan.offsets);
        next = {
          ...next,
          items: next.items.map((i) => {
            const w = plan.widths.get(i.id);
            if (w === undefined || !i.config) return i;
            const entry = e.templates.get(i.productId);
            return { ...i, config: { ...i.config, width: w, ...(entry ? { templateRev: entry.currentRev } : {}) } };
          }),
        };
        // An implicit corner gets its reciprocal links (re-check condition 2).
        if (plan.link)
          next = {
            ...next,
            kitchenRuns: next.kitchenRuns?.map((run) =>
              run.id === pId ? { ...run, corners: { ...run.corners, end: qId } } : run.id === qId ? { ...run, corners: { ...run.corners, start: pId } } : run,
            ),
          };
        if (plan.add) {
          const run = next.kitchenRuns?.find((x) => x.id === plan.add!.runId);
          const entry = e.templates.get(roleOf!.productId);
          if (!run || !entry) return { key: 'editor.kitchen.refuse.detached' };
          const wallH = kind === 'WALL' ? Math.max(0, ...membersOfRun(next, run.id).map((i) => i.config!.height)) : 0;
          const made = newModuleConfig(roleOf!, { width: plan.add.width, ...(wallH > 0 && inRange(wallH, roleOf!.payload.params.height) ? { height: wallH } : {}) }, look, plan.add.options);
          if (!made.ok) return { key: 'editor.kitchen.refuse.config' };
          addedId = deps.newId();
          next = { ...next, items: [...next.items, buildRunMember(e.room, run, e.s.products[roleOf!.productId] ?? { id: roleOf!.productId }, entry, made.config, plan.add.runOffset, addedId)] };
        }
        // R-mn1: a span freed at a corner end (the chain stays against its far wall) is filled.
        for (const span of plan.freed) {
          const fill = planRunFill(e.room, next, e.templates, span.runId, { lineId, look, dims: e.dims, newId: idGen(), spans: [span] });
          if ('refused' in fill) return planRefusal(fill);
          const added = addMembers(e, next, next.kitchenRuns ?? [], fill.members);
          if (isRefusal(added)) return added;
          next = added;
        }
        return next;
      });
      return r.ok && addedId ? { ...r, ids: [addedId] } : r;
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
      if (!plan.panels.length) {
        const r = fail('editor.kitchen.refuse.nothing');
        return r;
      }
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
      return commitRun((scene) => ({ ...scene, kitchenRuns: scene.kitchenRuns?.map((r) => (r.id === runId ? { ...r, wall: ref, inset } : r)) }));
    },

    removeRun: (runId) => {
      const e = env();
      if (!enabled() || !e) return fail(RUN_LOCKED);
      if (!e.scene.kitchenRuns?.some((r) => r.id === runId)) return fail('editor.kitchen.refuse.detached');
      return commitRun((scene) => {
        const members = new Set(scene.items.filter((i) => i.runId === runId && i.slot === undefined).map((i) => i.id));
        const next = members.size ? removalPlanAll(scene, members) : scene;
        // The run itself and every partner's corner entry naming it (an empty run included).
        return {
          ...next,
          kitchenRuns: (next.kitchenRuns ?? [])
            .filter((r) => r.id !== runId)
            .map((r) => {
              if (r.corners?.start !== runId && r.corners?.end !== runId) return r;
              const corners = { ...r.corners };
              if (corners.start === runId) delete corners.start;
              if (corners.end === runId) delete corners.end;
              const { corners: _drop, ...rest } = r;
              return Object.keys(corners).length ? { ...rest, corners } : rest;
            }),
        };
      });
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
      const snapped = round4(snapAlongRun(d.snapLayout, member.width, quantised).runOffset);
      const result = runDragCheck(d.layout, d.id, snapped, d.obstacles);
      if (!result.ok) {
        if (!d.invalid) set({ runDrag: { ...d, invalid: true } });
        return result;
      }
      if (Math.abs(snapped - d.offset) > EPS) commitRun((scene) => withOffsets(scene, new Map([[d.id, snapped]])), { transient: true });
      set({ runDrag: { ...d, offset: snapped, invalid: false } });
      return result;
    },

    endRunDrag: (pointerId) => {
      const d = get().runDrag;
      if (!d) return { ok: true, changed: false };
      if (pointerId !== undefined && pointerId !== d.pointerId) return { ok: true, changed: false };
      const s = get();
      const clear = { dragging: false, dragPointerId: null, dragStartScene: null, runDrag: null } as const;
      if (!s.room || !s.scene || s.scene === d.start) {
        set(clear);
        return { ok: true, changed: false };
      }
      // The drop keeps the last valid position (the scene), checked in full against the scene before the drag.
      const result = check(d.start, s.scene);
      if (isRefusal(result)) {
        set({ ...clear, scene: d.start, validation: validate(s.room, d.start) });
        return failWith(result);
      }
      write(d.start, result.next, result.validation!, clear);
      return { ok: true, changed: true };
    },

    cancelRunDrag: () => {
      const d = get().runDrag;
      if (!d) return;
      const room = get().room;
      set({
        dragging: false,
        dragPointerId: null,
        dragStartScene: null,
        runDrag: null,
        scene: d.start,
        ...(room ? { validation: validate(room, d.start) } : {}),
      });
    },

    flushRunSteps,
  };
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

/** Removes `ids` with what `removalPlan` takes with each (guests built into or standing on them, an emptied run). */
function removalPlanAll(scene: SceneDocument, ids: ReadonlySet<string>): SceneDocument {
  let next = scene;
  for (const id of ids) if (next.items.some((i) => i.id === id)) next = removalPlan(next, id).scene;
  return next;
}
