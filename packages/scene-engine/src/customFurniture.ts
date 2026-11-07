/**
 * CV3-01a Part B — the cross-item rules of custom furniture (kitchen runs, run-owned modules, slots), and unique item
 * ids, which every per-id baseline relies on. The scene schema checks each field on its own, so a stored or filtered
 * scene always parses; these references are checked here, as `validateScene` BLOCK issues. An issue already present
 * in the stored scene is only a WARNING (the C1 rule: unchanged stored content stays saveable); a count limit stays a
 * WARNING only while the count is not above the stored one.
 */
import type { KitchenRun, SceneDocument } from '@keyif/scene-schema';
import { configuredItemProblem, formatConfigReasons, type TemplateCatalog } from './templateCatalog';
import { runStructuralIssues } from './runs/structural';
import { runMemoryOf } from './runs/frame';
import type { RunMemory } from './runs/types';
import type { PlacementIssue, ProductDims } from './validation';
import { compositionPlacements } from './compositions';

/** Run-owned items in one scene (Part F payload budget). */
export const RUN_ITEM_LIMIT = 60;
/** Slot guests (appliances, sinks) in one configured host, and in one scene. 01b narrows this to the template's slots. */
export const SLOT_GUESTS_PER_HOST = 4;
export const SLOT_GUEST_LIMIT = 60;

type Scene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;
type Item = SceneDocument['items'][number];

/**
 * An item carrying any CV3 field (`config`, `runId`, `slot`, `runOffset`): the one CV3 predicate, shared by the editor's
 * swap guards and MOD's `COMPOSITION_MEMBER_INVALID`.
 */
export const isCustomFurnitureItem = (item: Pick<Item, 'config' | 'runId' | 'slot' | 'runOffset'>): boolean =>
  item.config !== undefined || item.runId !== undefined || item.slot !== undefined || item.runOffset !== undefined;

/** The stored scene's custom-furniture issues, the baseline `customFurnitureIssues` downgrades against. */
export interface CustomFurnitureBaseline {
  issues: ReadonlySet<string>;
  /** Stored counts of the count-limited issues (run items, slot guests, a duplicated id), by limit key. */
  counts: ReadonlyMap<string, number>;
  /** CV3-01b: the stored items' CV3 identities (`customFieldsOf`); a template issue of an item still holding one only warns. */
  identities: readonly string[];
  /** CV3-01b: the template catalogue the baseline belongs to; `validateScene` checks templates against it unless given one. */
  templates?: TemplateCatalog;
  /**
   * CV3-03 §6.3: the geometric baseline (`runGeometryBaselineOf`): issue keys of the run G codes and of the softened
   * per-item codes of run members and their guests, computed for the stored scene under the current room. A key in it
   * is a WARNING; without it every such issue keeps its BLOCK.
   */
  geometry?: ReadonlySet<string>;
  /** CV3-03d review m1/m4: the stored run members' poses (`runMemoryOf`), the memory of every derivation. */
  runPoses?: RunMemory;
  /**
   * CV3-04a review mn7: the stored runs' part finishes, `runId:lineId:field:id` (04b review mn-3: per line, so a run moved
   * to another line does not keep a foreign finish; `lineId` is empty for a stored run without a template member). An
   * unchanged finish that is not (or no longer) a visible option of that line is a WARNING even when the stored scene
   * raised no issue for it (an empty run checks no finish).
   */
  runFinishes?: ReadonlySet<string>;
}

/** An issue and, for a count limit, the key and count its downgrade compares. */
interface RawIssue {
  issue: PlacementIssue;
  limit?: { key: string; count: number };
}

/**
 * An issue's identity across two scenes: code, sorted item ids, run id, reason and, for the CV3-03 run codes, the
 * discriminating `details.key` (the other run, the opening, the corner status and side; review M1). Used by the
 * stored-scene baselines.
 */
export const issueKey = (issue: Pick<PlacementIssue, 'code' | 'itemIds' | 'details'>): string =>
  [issue.code, [...issue.itemIds].sort().join(','), issue.details?.runId ?? '', issue.details?.reason ?? '', issue.details?.key ?? ''].join('|');

type SlotStatus = 'valid' | 'duplicate' | (string & {});

/**
 * Each slot guest's status: `valid` (a single configured, unslotted host, and the first guest in its `(host, key)`),
 * `duplicate` (a later guest in the same `(host, key)`), or the reason its host is invalid. Shared by the BLOCK issues
 * and the placement count, so a guest is free only when it is structurally valid.
 */
function slotStatuses(scene: Scene): Map<Item, SlotStatus> {
  const byId = new Map<string, Item[]>();
  for (const item of scene.items) byId.set(item.id, [...(byId.get(item.id) ?? []), item]);
  const taken = new Set<string>();
  const statuses = new Map<Item, SlotStatus>();
  for (const item of scene.items) {
    if (!item.slot) continue;
    const hosts = byId.get(item.slot.hostItemId) ?? [];
    const host = hosts.length === 1 ? hosts[0]! : undefined;
    const reason =
      item.parentItemId !== undefined ? 'surface-guest'
      : item.slot.hostItemId === item.id ? 'self-host'
      : hosts.length > 1 ? 'ambiguous-host'
      : !host ? 'missing-host'
      : !host.config ? 'unconfigured-host'
      : host.slot ? 'slotted-host'
      : null;
    if (reason) {
      statuses.set(item, reason);
      continue;
    }
    const pair = JSON.stringify([item.slot.hostItemId, item.slot.key]);
    statuses.set(item, taken.has(pair) ? 'duplicate' : 'valid');
    taken.add(pair);
  }
  return statuses;
}

function rawIssues(scene: Scene, templates?: TemplateCatalog | null): RawIssue[] {
  const issues: RawIssue[] = [];
  const push = (issue: Omit<PlacementIssue, 'severity'>, limit?: RawIssue['limit']) =>
    issues.push({ issue: { ...issue, severity: 'BLOCK' }, ...(limit ? { limit } : {}) });

  const ids = new Map<string, number>();
  for (const item of scene.items) ids.set(item.id, (ids.get(item.id) ?? 0) + 1);
  for (const [id, count] of ids)
    if (count > 1)
      push(
        { code: 'ITEM_DUPLICATE_ID', itemIds: [id], message: 'Two items have the same id.', details: { count } },
        { key: `id:${id}`, count },
      );

  const runs = scene.kitchenRuns ?? [];
  const runIds = new Map<string, number>();
  for (const run of runs) runIds.set(run.id, (runIds.get(run.id) ?? 0) + 1);
  for (const [runId, count] of runIds)
    if (count > 1)
      push({ code: 'RUN_DUPLICATE_ID', itemIds: [], message: 'Two kitchen runs have the same id.', details: { runId } });
  // CV3-03: `corners.start` names the run whose wall ends at this wall's start vertex, so it must name this run back in
  // its `corners.end` (and the other way round).
  for (const run of runs) {
    const reciprocal = (['start', 'end'] as const).every((side) => {
      const otherId = run.corners?.[side];
      if (otherId === undefined) return true;
      const other = runs.find((r) => r.id === otherId);
      return otherId !== run.id && other?.corners?.[side === 'start' ? 'end' : 'start'] === run.id;
    });
    if (!reciprocal)
      push({
        code: 'CORNER_NOT_RECIPROCAL', itemIds: [],
        message: 'A kitchen corner must join two runs that point at each other.', details: { runId: run.id },
      });
  }

  const slots = slotStatuses(scene);
  const guests = new Map<string, number>();
  for (const item of scene.items) {
    if (item.runId !== undefined) {
      if (!runIds.has(item.runId))
        push({
          code: 'RUN_UNKNOWN', itemIds: [item.id],
          message: 'This module belongs to a kitchen run that does not exist.', details: { runId: item.runId },
        });
      if (!item.config)
        push({
          code: 'RUN_ITEM_UNCONFIGURED', itemIds: [item.id],
          message: 'Only configured modules can be part of a kitchen run.', details: { runId: item.runId },
        });
    }
    const status = slots.get(item);
    if (status === 'duplicate')
      push({
        code: 'SLOT_DUPLICATE', itemIds: [item.id, item.slot!.hostItemId],
        message: 'This slot already holds an item.', details: { key: item.slot!.key },
      });
    else if (status !== undefined && status !== 'valid')
      push({
        code: 'SLOT_HOST_INVALID',
        itemIds: status === 'missing-host' || status === 'ambiguous-host' || status === 'self-host'
          ? [item.id] : [item.id, item.slot!.hostItemId],
        message: 'This item needs a configured module to sit in.', details: { reason: status },
      });
    if (item.slot) guests.set(item.slot.hostItemId, (guests.get(item.slot.hostItemId) ?? 0) + 1);
  }
  for (const [hostId, count] of guests)
    if (count > SLOT_GUESTS_PER_HOST)
      push(
        {
          code: 'SLOT_LIMIT', itemIds: [hostId],
          message: `A module can hold at most ${SLOT_GUESTS_PER_HOST} built-in items.`,
          details: { count, limit: SLOT_GUESTS_PER_HOST },
        },
        { key: `host:${hostId}`, count },
      );
  const slotted = scene.items.filter((item) => item.slot !== undefined).length;
  if (slotted > SLOT_GUEST_LIMIT)
    push(
      {
        code: 'SLOT_LIMIT', itemIds: [],
        message: `A design can hold at most ${SLOT_GUEST_LIMIT} built-in items.`, details: { count: slotted, limit: SLOT_GUEST_LIMIT },
      },
      { key: 'slots', count: slotted },
    );
  const runItems = scene.items.filter((item) => item.runId !== undefined).length;
  if (runItems > RUN_ITEM_LIMIT)
    push(
      {
        code: 'RUN_ITEM_LIMIT', itemIds: [],
        message: `A design can hold at most ${RUN_ITEM_LIMIT} kitchen modules.`, details: { count: runItems, limit: RUN_ITEM_LIMIT },
      },
      { key: 'runItems', count: runItems },
    );
  // CV3-03 §6.2: the structural run rules (scene and catalogue only).
  for (const issue of runStructuralIssues(scene, templates)) push(issue);
  return issues;
}

/** The part finishes of a scene's runs, as `runId:lineId:field:id` (review mn7, 04b mn-3). */
function runFinishesOf(scene: Scene, templates: TemplateCatalog | null): Set<string> {
  const lineOf = new Map<string, string>();
  for (const item of scene.items) {
    if (item.runId === undefined || item.slot !== undefined || lineOf.has(item.runId)) continue;
    const line = templates?.get(item.productId)?.lineId;
    if (line !== undefined) lineOf.set(item.runId, line);
  }
  const out = new Set<string>();
  for (const run of scene.kitchenRuns ?? [])
    for (const [field, id] of [['plinth', run.plinth?.finish], ['worktop', run.worktop?.finish], ['cornice', run.cornice?.finish]] as const)
      if (id !== undefined) out.add(`${run.id}:${lineOf.get(run.id) ?? ''}:${field}:${id}`);
  return out;
}

/**
 * The stored scene's baseline. CV3-01b §6.1: with the template catalogue of this load, so `validateScene` checks the
 * templates against it. `templates` is required (review C3): a caller that has no catalogue passes `null` on purpose,
 * and the template rules are then not run (pure structural callers only; the server and the editor always pass one).
 */
export function customFurnitureBaselineOf(stored: Scene, templates: TemplateCatalog | null): CustomFurnitureBaseline {
  const raw = rawIssues(stored, templates);
  return {
    issues: new Set(raw.filter((r) => !r.limit).map((r) => issueKey(r.issue))),
    counts: new Map(raw.flatMap((r) => (r.limit ? [[r.limit.key, r.limit.count] as const] : []))),
    identities: stored.items.map(customFieldsOf),
    runPoses: runMemoryOf(stored),
    runFinishes: runFinishesOf(stored, templates),
    ...(templates ? { templates } : {}),
  };
}

/**
 * BLOCK issues for duplicate item ids, broken run and slot references, occupied slots, corners, duplicate run ids and
 * the run-item and slot limits. With a baseline, an issue the stored scene already had is a WARNING; for a count limit
 * that holds while the count is not above the stored one.
 */
export function customFurnitureIssues(
  scene: Scene,
  baseline?: CustomFurnitureBaseline,
  templates: TemplateCatalog | null | undefined = baseline?.templates,
): PlacementIssue[] {
  return rawIssues(scene, templates).map(({ issue, limit }) => {
    const stored = limit && baseline?.counts.get(limit.key);
    const d = issue.details;
    const finishes = issue.code === 'RUN_PART_INVALID' && d?.reason === 'unknown-finish'
      ? [`${d.runId}:${d.lineId ?? ''}:${d.field}:${d.id}`, `${d.runId}::${d.field}:${d.id}`] : [];
    const kept = limit
      ? stored !== undefined && limit.count <= stored
      : baseline?.issues.has(issueKey(issue)) === true || finishes.some((key) => baseline?.runFinishes?.has(key) === true);
    return kept ? { ...issue, severity: 'WARNING' } : issue;
  });
}

/** The scene items whose CV3 identity no stored item holds (each stored identity covers one item); all without a baseline. */
function changedItems(scene: Scene, baseline?: CustomFurnitureBaseline): Set<Item> {
  if (!baseline) return new Set(scene.items);
  const left = new Map<string, number>();
  for (const identity of baseline.identities) left.set(identity, (left.get(identity) ?? 0) + 1);
  const changed = new Set<Item>();
  for (const item of scene.items) {
    const identity = customFieldsOf(item);
    const n = left.get(identity) ?? 0;
    if (n > 0) left.set(identity, n - 1);
    else changed.add(item);
  }
  return changed;
}

const CONFIG_MESSAGES = {
  CONFIG_TEMPLATE_UNKNOWN: 'This module refers to a template that does not exist.',
  CONFIG_LINE_UNAVAILABLE: 'This module is not available any more.',
  CONFIG_REVISION_STALE: 'This module was updated; choose its size and options again.',
  CONFIG_INVALID: 'This module does not allow this size or these options.',
} as const;

/**
 * CV3-01b §6.3 and §6.4 — the rules that need the template catalogue, for new or changed items (BLOCK):
 * - a configured item: `CONFIG_TEMPLATE_UNKNOWN`, `CONFIG_LINE_UNAVAILABLE`, `CONFIG_REVISION_STALE {currentRev}` or
 *   `CONFIG_INVALID {reasons}` (`configuredItemProblem`); a template product without a config: `CONFIG_REQUIRED`;
 * - a run module whose product is not a template: `RUN_MODULE_NOT_TEMPLATE`;
 * - a slot guest whose key the host's pinned revision does not declare (`SLOT_KEY_UNKNOWN`, also when that revision is
 *   not available), or whose product category the slot does not accept (`SLOT_GUEST_NOT_ACCEPTED`, by category id).
 * An item whose CV3 identity (id, product, variant, config, run, slot) the stored scene holds is unchanged: a config
 * problem is then the WARNING `CONFIG_REVISION_RETIRED {reason}` (retired revision, hidden option, now-hidden line or
 * unavailable product; C1) and a §6.4 issue keeps its code as a WARNING (for a slot, while guest and host are both
 * unchanged). A slot guest whose host is itself invalid is left to `SLOT_HOST_INVALID`.
 */
export function templateIssues(
  scene: Scene,
  templates: TemplateCatalog,
  products: ReadonlyMap<string, Pick<ProductDims, 'categoryId'>>,
  baseline?: CustomFurnitureBaseline,
): PlacementIssue[] {
  const changed = changedItems(scene, baseline);
  const slots = slotStatuses(scene);
  const byId = new Map<string, Item>();
  for (const item of scene.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const issues: PlacementIssue[] = [];
  const push = (issue: Omit<PlacementIssue, 'severity'>, kept: boolean) =>
    issues.push({ ...issue, severity: kept ? 'WARNING' : 'BLOCK' });
  for (const item of scene.items) {
    const kept = !changed.has(item);
    if (item.config) {
      const problem = configuredItemProblem({ productId: item.productId, config: item.config }, templates);
      if (problem && kept)
        issues.push({
          code: 'CONFIG_REVISION_RETIRED', severity: 'WARNING', itemIds: [item.id],
          message: 'This module was made with an older or retired version of its template.', details: { reason: problem.code },
        });
      else if (problem)
        issues.push({
          code: problem.code, severity: 'BLOCK', itemIds: [item.id], message: CONFIG_MESSAGES[problem.code],
          ...(problem.code === 'CONFIG_REVISION_STALE' ? { details: { currentRev: problem.currentRev } } : {}),
          ...(problem.code === 'CONFIG_INVALID'
            ? { details: { reasons: formatConfigReasons(problem.reasons) } }
            : {}),
        });
    } else if (!kept && templates.has(item.productId))
      issues.push({ code: 'CONFIG_REQUIRED', severity: 'BLOCK', itemIds: [item.id], message: 'A configurable module needs its size and options.' });
    if (item.runId !== undefined && !templates.has(item.productId))
      push(
        { code: 'RUN_MODULE_NOT_TEMPLATE', itemIds: [item.id], message: 'Only modules of a kitchen line can be part of a kitchen run.', details: { runId: item.runId } },
        kept,
      );
    const status = slots.get(item);
    if (!item.slot || (status !== 'valid' && status !== 'duplicate')) continue;
    const host = byId.get(item.slot.hostItemId)!;
    const slot = templates.get(host.productId)?.revisions.get(host.config!.templateRev)?.slots?.find((s) => s.key === item.slot!.key);
    const pairKept = kept && !changed.has(host);
    if (!slot)
      push(
        { code: 'SLOT_KEY_UNKNOWN', itemIds: [item.id, host.id], message: 'This module has no such place for a built-in item.', details: { key: item.slot.key } },
        pairKept,
      );
    else {
      const categoryId = products.get(item.productId)?.categoryId;
      if (categoryId === undefined || !slot.acceptsCategoryIds.includes(categoryId))
        push(
          { code: 'SLOT_GUEST_NOT_ACCEPTED', itemIds: [item.id, host.id], message: 'This item does not fit this place in the module.', details: { key: item.slot.key } },
          pairKept,
        );
    }
  }
  return issues;
}

/**
 * §9 (owner decision 2026-10-30): placements counted against the plan quota. A kitchen run counts as one placement;
 * its modules (configured, in an existing run) and its slotted appliances (a valid configured host, the first in their
 * `(host, key)`) are free. MOD-1a §4.1: a composition without a catalogue-free issue (`structuralCompositionIssues`)
 * counts as one and its members are free. Every other item, structurally broken CV3 items and members of a broken
 * composition included, counts as one. Security (MOD-1a review): composition members are free on structural validity
 * alone, so every write path must refuse the catalogue BLOCKs (the API's `assertCompositions`) before the quota check.
 */
export function placementCount(scene: Scene & Pick<SceneDocument, 'compositions'>): number {
  const runs = new Set((scene.kitchenRuns ?? []).map((run) => run.id));
  const slots = slotStatuses(scene);
  const compositions = compositionPlacements(scene);
  const free = (item: Item) =>
    compositions.free.has(item) ||
    (item.slot === undefined
      ? item.runId !== undefined && item.config !== undefined && runs.has(item.runId)
      : slots.get(item) === 'valid');
  return scene.items.filter((item) => !free(item)).length + runs.size + compositions.groups;
}

/** JSON with sorted keys, so two parses of the same content compare equal whatever the key order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/**
 * An item's CV3 identity: the product it is and its CV3 fields. Moving it does not change it, and neither does moving a
 * module along its run (`runOffset`, CV3-03 m13: no template or flag "change").
 */
const customFieldsOf = (item: Item) =>
  stable([item.id, item.productId, item.variantId, item.config, item.runId, item.slot]);
const hasCustomFields = isCustomFurnitureItem;

/** The entries of `next` beyond what `previous` holds, counting each key as often as it occurs. */
function surplus<T>(previous: readonly T[], next: readonly T[], key: (value: T) => string): T[] {
  const left = new Map<string, number>();
  for (const value of previous) left.set(key(value), (left.get(key(value)) ?? 0) + 1);
  return next.filter((value) => {
    const n = left.get(key(value)) ?? 0;
    if (n > 0) left.set(key(value), n - 1);
    return n === 0;
  });
}

/**
 * CV3 content of `scene` that is new or differs from `stored` (the feature-flag rule, Part E): items whose id,
 * product, variant, `config`, `runId` or `slot` match no stored item, and runs that match no stored run. Each stored
 * item or run covers one submitted copy, so repeating a stored id is a change. Removing CV3 content, or moving an item
 * without touching those fields, is not a change. CV3-01b §6.2: an item whose product is a configurable template
 * (`templateProductIds`) is CV3 content even without CV3 fields, so the flag rule and `CONFIG_REQUIRED` see it.
 */
export function changedCustomFurniture(
  stored: Scene,
  scene: Scene,
  templateProductIds: ReadonlySet<string> = new Set(),
): { items: Item[]; runs: KitchenRun[] } {
  const custom = (item: Item) => hasCustomFields(item) || templateProductIds.has(item.productId);
  // CV3-03c review M1: a `corners` entry that names a run the submitted scene no longer has is dropped from both sides
  // before comparing, so deleting a run (which prunes its partner's entry, m10) stays a removal, never a change.
  const present = new Set((scene.kitchenRuns ?? []).map((run) => run.id));
  const pruned = (run: KitchenRun): KitchenRun => {
    if (!run.corners) return run;
    const { corners, ...rest } = run;
    const kept = Object.fromEntries(Object.entries(corners).filter(([, id]) => id !== undefined && present.has(id)));
    return Object.keys(kept).length ? { ...rest, corners: kept } : rest;
  };
  return {
    items: surplus(stored.items.filter(custom), scene.items.filter(custom), customFieldsOf),
    runs: surplus((stored.kitchenRuns ?? []).map(pruned), (scene.kitchenRuns ?? []).map(pruned), stable),
  };
}
