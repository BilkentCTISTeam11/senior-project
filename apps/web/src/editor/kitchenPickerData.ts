/**
 * CV3-05a5b — the data side of the option pickers (spec §3.2): scope, baseline (the most common value, "Karışık" when
 * the scope differs), the preview scene of one choice and its price delta. A delta is `price(preview) − price(baseline)`
 * on the output of the same reducers the store actions commit (review M1); it is computed once per distinct tier
 * (review M2) and cached by `(scope, kind, tier)` for the scene it was computed on, so a new scene drops the cache.
 */
import { optionTier, type TemplateCatalog } from '@keyif/scene-engine';
import type { ConfigFinishKind, ConfigLineOptions, RateCardV1, SceneDocument } from '@keyif/scene-schema';
import type { RunScope } from './kitchen';
import { applyLook, applyModuleLook, applyRunParts, isRefusal, membersOfRun, modeOf, runIdsOf } from './kitchenLook';
import { priceOfScene, type PriceState } from './kitchenPrice';

export type PickerKind = ConfigFinishKind;
export type PickerScope = 'kitchen' | 'run' | 'module';

/** What opened a picker: the kind, the default scope and the run / module it was opened from. */
export interface KitchenPickerTarget {
  kind: PickerKind;
  scope: PickerScope;
  runId?: string;
  moduleId?: string;
  /** The setup step: the choice goes to the draft (no scene yet), so no scope and no prices. */
  draft?: boolean;
  /** CV3-09h: opened from the storage tool: its draft, its line catalogue, its run scope (no "whole kitchen") and its texts; no prices until 09j. */
  tool?: 'storage';
}

export const PICKER_KINDS: readonly PickerKind[] = ['frontFinish', 'handle', 'carcass', 'worktop'];

/** The scopes a picker offers for `target` (module only from a module; worktop is per run, never per module). */
export function scopesOf(target: KitchenPickerTarget): PickerScope[] {
  if (target.draft) return [];
  // 09m2: the wardrobe editor's strip decides the scope (a bölüm or the whole run), so the picker has no scope switch of its own.
  if (target.tool === 'storage') return target.moduleId ? ['module'] : ['run'];
  const out: PickerScope[] = ['kitchen'];
  if (target.runId) out.push('run');
  if (target.moduleId && target.kind !== 'worktop') out.push('module');
  return out;
}

export const runScopeOf = (scope: PickerScope, runId?: string): RunScope => (scope === 'kitchen' || !runId ? 'kitchen' : { runId });
const scopeKey = (target: KitchenPickerTarget, scope: PickerScope) => (scope === 'kitchen' ? 'k' : scope === 'run' ? `r:${target.runId}` : `m:${target.moduleId}`);

/** The values of the scope's members that can take `kind` (slotted guests and templates without the kind are out). */
function scopeValues(scene: SceneDocument, templates: TemplateCatalog, target: KitchenPickerTarget, scope: PickerScope): (string | undefined)[] {
  if (target.kind === 'worktop') {
    const ids = new Set(runIdsOf(scene, runScopeOf(scope, target.runId), 'BASE'));
    return (scene.kitchenRuns ?? []).filter((r) => ids.has(r.id)).map((r) => r.worktop?.finish);
  }
  const kind = target.kind;
  const ids = new Set(runIdsOf(scene, runScopeOf(scope, target.runId)));
  const members = [...ids].flatMap((id) => membersOfRun(scene, id)).filter((i) => scope !== 'module' || i.id === target.moduleId);
  return members
    .filter((i) => {
      const entry = templates.get(i.productId);
      return !!entry?.revisions.get(entry.currentRev)?.finishKinds.includes(kind);
    })
    .map((i) => i.config![kind]);
}

export interface PickerBaseline {
  /** The most common value (ties: first seen), or undefined when no member has one. */
  value: string | undefined;
  /** Members differ: the row and picker say "Karışık". */
  mixed: boolean;
}

export function baselineOf(scene: SceneDocument, templates: TemplateCatalog, target: KitchenPickerTarget, scope: PickerScope): PickerBaseline {
  const values = scopeValues(scene, templates, target, scope);
  const distinct = new Set(values.filter((v) => v !== undefined));
  // A member without a value next to members with one is a difference too.
  const unset = values.some((v) => v === undefined);
  return { value: modeOf(values), mixed: distinct.size > 1 || (distinct.size === 1 && unset) };
}

/** The scene after choosing `id` in `scope`, by the reducer the store action commits; null when a module refuses it. */
export function previewScene(scene: SceneDocument, templates: TemplateCatalog, target: KitchenPickerTarget, scope: PickerScope, id: string): SceneDocument | null {
  if (target.kind === 'worktop') return applyRunParts(scene, templates, runScopeOf(scope, target.runId), { worktop: id });
  if (scope === 'module') {
    const out = applyModuleLook(scene, templates, target.moduleId!, { [target.kind]: id });
    return isRefusal(out) ? null : out;
  }
  return applyLook(scene, templates, runScopeOf(scope, target.runId), { [target.kind]: id }).scene;
}

export const pickerStats = { evaluations: 0 };

/** One counted price evaluation (the render-count test pins that a run drag adds none). */
export function countedPrice(state: PriceState, scene: SceneDocument, card: RateCardV1) {
  pickerStats.evaluations++;
  return priceOfScene(state, scene, card);
}
interface CacheEntry {
  inputs: readonly unknown[];
  map: Map<string, number>;
}
const caches = new WeakMap<SceneDocument, CacheEntry>();
const cacheFor = (scene: SceneDocument, state: PriceState, card: RateCardV1): Map<string, number> => {
  const inputs = [state.templates, state.room, state.products, state.customFurnitureBaseline, card];
  const hit = caches.get(scene);
  if (hit && hit.inputs.every((x, i) => x === inputs[i])) return hit.map;
  const entry = { inputs, map: new Map<string, number>() };
  caches.set(scene, entry);
  return entry.map;
};

/**
 * The deltas (kuruş, excluding KDV) of each visible option against the scope's baseline, keyed by option id; null =
 * a module refuses it. One price evaluation per distinct tier of `kind`, plus the baseline's.
 */
export function optionDeltas(
  state: PriceState,
  scene: SceneDocument,
  target: KitchenPickerTarget,
  scope: PickerScope,
  options: ConfigLineOptions,
  ids: readonly string[],
  card: RateCardV1,
): Map<string, number | null> {
  const templates = state.templates;
  const cache = cacheFor(scene, state, card);
  const price = (s: SceneDocument) => countedPrice(state, s, card).mid;
  const key = scopeKey(target, scope);
  const baseline = baselineOf(scene, templates, target, scope);
  const baseKey = `${key}|${target.kind}|base|${baseline.value ?? ''}`;
  let base = cache.get(baseKey);
  if (base === undefined) {
    const baseScene = baseline.mixed && baseline.value ? (previewScene(scene, templates, target, scope, baseline.value) ?? scene) : scene;
    base = price(baseScene);
    cache.set(baseKey, base);
  }
  const out = new Map<string, number | null>();
  for (const id of ids) {
    const tier = optionTier(options, target.kind, id);
    const tierKey = `${key}|${target.kind}|${baseline.value ?? ''}|${tier ?? 'u'}`;
    // The refusal is a property of the option, never of its tier: checked before the tier cache is read.
    const next = previewScene(scene, templates, target, scope, id);
    if (!next) {
      out.set(id, null);
      continue;
    }
    let delta = cache.get(tierKey);
    if (delta === undefined) {
      delta = price(next) - base;
      cache.set(tierKey, delta);
    }
    out.set(id, delta);
  }
  return out;
}

/** The line options a picker lists: the line of the module / run it was opened from, else the kitchen catalogue's line. */
export function lineOptionsFor(templates: TemplateCatalog, scene: SceneDocument | null, target: KitchenPickerTarget, fallbackLineId: string | null): ConfigLineOptions | null {
  const from = scene?.items.find((i) =>
    target.moduleId ? i.id === target.moduleId : i.runId !== undefined && (!target.runId || i.runId === target.runId) && i.slot === undefined && !!i.config && templates.has(i.productId),
  );
  const lineId = (from && templates.get(from.productId)?.lineId) || fallbackLineId;
  if (!lineId) return null;
  for (const entry of templates.values()) if (entry.lineId === lineId) return entry.lineOptions;
  return null;
}
