/**
 * CV3-05a5b — the look reducers of the Mutfak tool as pure functions of (scene, catalogue, scope, patch). The store's
 * `setLook` / `setRunParts` commit their result (one undo step); the option pickers call them to preview a choice, so
 * the price shown for an option is exactly the price of the scene the action would write (review M1). The skip rules
 * (slotted guests, modules whose revision lacks the finish kind, modules `resolveConfig` refuses) live here only.
 */
import { configuredItemProblem, DEFAULT_KITCHEN_LOOK, type TemplateCatalog } from '@keyif/scene-engine';
import { isStorageModuleType, type KitchenRun, type PlacedItem, type PlacedItemConfig, type SceneDocument } from '@keyif/scene-schema';
import type { ModuleLookPatch, RunPartsPatch, RunRefusal, RunScope } from './kitchen';

export const LOOK_KINDS = ['frontFinish', 'handle', 'carcass'] as const;

/**
 * The member a new module is inserted next to: the one whose centre is nearest to `at` (ties: first). ONE rule for the store's
 * `insertModule` (look and wall height) and the module picker's price of an insert at a known point (CV3-05a5c review web M1).
 */
export function neighbourFor<M extends { t0: number; t1: number }>(members: readonly M[], at: number): M | undefined {
  return [...members].sort((a, b) => Math.abs((a.t0 + a.t1) / 2 - at) - Math.abs((b.t0 + b.t1) / 2 - at))[0];
}

const EPS_RANGE = 1e-6;
/** The height a new wall unit takes from its neighbour, when the template accepts it; undefined = the template's own. */
export function neighbourHeight(runKind: 'BASE' | 'WALL', neighbourHeightM: number | undefined, range: { min: number; max: number }): number | undefined {
  return runKind === 'WALL' && neighbourHeightM !== undefined && neighbourHeightM >= range.min - EPS_RANGE && neighbourHeightM <= range.max + EPS_RANGE ? neighbourHeightM : undefined;
}

/** The look of the given items (most common value per kind), over the defaults. */
export function lookOfItems(items: readonly (PlacedItem | undefined)[]): Record<(typeof LOOK_KINDS)[number], string> {
  const configs = items.map((i) => i?.config).filter((c): c is PlacedItemConfig => !!c);
  const out = { ...DEFAULT_KITCHEN_LOOK } as Record<(typeof LOOK_KINDS)[number], string>;
  for (const k of LOOK_KINDS) {
    const v = modeOf(configs.map((c) => c[k]));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;
export const isRefusal = (x: unknown): x is RunRefusal => typeof x === 'object' && x !== null && 'key' in x && !('items' in x);

/** The most common value (ties: the first seen). */
export function modeOf(values: readonly (string | undefined)[]): string | undefined {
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

/** A new config for a member at its template's current revision; refused when it does not resolve. */
export function reconfigure(templates: TemplateCatalog, item: Pick<PlacedItem, 'productId'>, config: PlacedItemConfig): PlacedItemConfig | RunRefusal {
  const entry = templates.get(item.productId);
  if (!entry) return { key: 'editor.kitchen.refuse.config' };
  const next = { ...config, templateRev: entry.currentRev };
  const problem = configuredItemProblem({ productId: item.productId, config: next }, templates);
  if (!problem) return next;
  // CV3-09 §7.6: a storage module names the engine's reason (`interior.zone-height`, `carcass.front-height`, ...), never a bare refusal.
  if (problem.code === 'CONFIG_INVALID' && isStorageModuleType(entry.moduleType)) {
    const field = problem.reasons.map((r) => r.field).find((f) => /^(interior|carcass)\./.test(f));
    const name = field?.split('.')[1];
    if (name && STORAGE_REFUSAL_REASONS.includes(name)) return { key: `editor.storage.interior.reason.${name}` };
  }
  return { key: 'editor.kitchen.refuse.config' };
}

/** The engine reasons (`interior.<reason>`, `carcass.<reason>`) a storage refusal names; each has a text in tr and en. */
export const STORAGE_REFUSAL_REASONS: readonly string[] = [
  'interior-shape', 'zone-kind', 'zone-front', 'zone-height', 'zone-count', 'door-width', 'front-height', 'drawer-height', 'shelf-pitch', 'top-box', 'panel-width', 'envelope',
];

export const runIdsOf = (scene: SceneDocument, scope: RunScope, kind?: 'BASE' | 'WALL') =>
  (scene.kitchenRuns ?? []).filter((r) => (scope === 'kitchen' || r.id === scope.runId) && (!kind || r.kind === kind)).map((r) => r.id);

export const membersOfRun = (scene: SceneDocument, runId: string) => scene.items.filter((i) => i.runId === runId && i.slot === undefined && i.config);

/** `setLook` without the commit: the scene with `patch` applied to every member of the scope that can take it. */
export function applyLook(scene: SceneDocument, templates: TemplateCatalog, scope: RunScope, patch: ModuleLookPatch): { scene: SceneDocument; skipped: number } {
  const runIds = new Set(runIdsOf(scene, scope));
  let skipped = 0;
  const items = scene.items.map((item) => {
    if (item.runId === undefined || !runIds.has(item.runId) || item.slot !== undefined || !item.config) return item;
    const entry = templates.get(item.productId);
    const payload = entry?.revisions.get(entry.currentRev);
    if (!entry || !payload) {
      skipped++;
      return item;
    }
    const kinds = LOOK_KINDS.filter((k) => patch[k] !== undefined && payload.finishKinds.includes(k) && item.config![k] !== patch[k]);
    if (!kinds.length) return item;
    const config = reconfigure(templates, item, { ...item.config, ...Object.fromEntries(kinds.map((k) => [k, patch[k]])) });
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
  // Element-wise: `map` always builds a new array, so a choice that changes nothing must not look like a change.
  const same = items.every((i, k) => i === scene.items[k]) && (kitchenRuns === scene.kitchenRuns || !!kitchenRuns?.every((r, k) => r === scene.kitchenRuns![k]));
  return { scene: same ? scene : { ...scene, items, ...(kitchenRuns ? { kitchenRuns } : {}) }, skipped };
}

/** `setRunParts` without the commit: worktop and plinth on BASE runs, cornice on WALL runs. */
export function applyRunParts(scene: SceneDocument, templates: TemplateCatalog, scope: RunScope, patch: RunPartsPatch): SceneDocument {
  const ids = new Set(runIdsOf(scene, scope));
  let changed = false;
  const kitchenRuns = scene.kitchenRuns?.map((run) => {
    if (!ids.has(run.id)) return run;
    const line = membersOfRun(scene, run.id).map((i) => templates.get(i.productId)).find((x) => x?.lineCarcassKnown);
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
}

/** `setModuleConfig` for the look kinds, as a scene: one module, or the refusal. */
export function applyModuleLook(scene: SceneDocument, templates: TemplateCatalog, id: string, patch: ModuleLookPatch): SceneDocument | RunRefusal {
  const item = scene.items.find((i) => i.id === id && i.runId !== undefined && i.slot === undefined);
  if (!item?.config) return { key: 'editor.kitchen.refuse.detached' };
  const config = reconfigure(templates, item, { ...item.config, ...patch, options: { ...item.config.options } });
  if (isRefusal(config)) return config;
  return { ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, config } : i)) };
}
