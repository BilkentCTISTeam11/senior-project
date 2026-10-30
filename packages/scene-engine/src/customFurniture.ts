/**
 * CV3-01a Part B — the cross-item rules of custom furniture (kitchen runs, run-owned modules, slots), and unique item
 * ids, which every per-id baseline relies on. The scene schema checks each field on its own, so a stored or filtered
 * scene always parses; these references are checked here, as `validateScene` BLOCK issues. An issue already present
 * in the stored scene is only a WARNING (the C1 rule: unchanged stored content stays saveable); a count limit stays a
 * WARNING only while the count is not above the stored one.
 */
import type { KitchenRun, SceneDocument } from '@keyif/scene-schema';
import type { PlacementIssue } from './validation';

/** Run-owned items in one scene (Part F payload budget). */
export const RUN_ITEM_LIMIT = 60;
/** Slot guests (appliances, sinks) in one configured host, and in one scene. 01b narrows this to the template's slots. */
export const SLOT_GUESTS_PER_HOST = 4;
export const SLOT_GUEST_LIMIT = 60;

type Scene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;
type Item = SceneDocument['items'][number];

/** The stored scene's custom-furniture issues, the baseline `customFurnitureIssues` downgrades against. */
export interface CustomFurnitureBaseline {
  issues: ReadonlySet<string>;
  /** Stored counts of the count-limited issues (run items, slot guests, a duplicated id), by limit key. */
  counts: ReadonlyMap<string, number>;
}

/** An issue and, for a count limit, the key and count its downgrade compares. */
interface RawIssue {
  issue: PlacementIssue;
  limit?: { key: string; count: number };
}

const issueKey = (issue: PlacementIssue) =>
  [issue.code, [...issue.itemIds].sort().join(','), issue.details?.runId ?? '', issue.details?.reason ?? ''].join('|');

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

function rawIssues(scene: Scene): RawIssue[] {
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
  for (const run of runs) {
    if (!run.corner) continue;
    const other = runs.find((r) => r.id === run.corner!.runId);
    if (run.corner.runId === run.id || other?.corner?.runId !== run.id)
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
  return issues;
}

export function customFurnitureBaselineOf(stored: Scene): CustomFurnitureBaseline {
  const raw = rawIssues(stored);
  return {
    issues: new Set(raw.filter((r) => !r.limit).map((r) => issueKey(r.issue))),
    counts: new Map(raw.flatMap((r) => (r.limit ? [[r.limit.key, r.limit.count] as const] : []))),
  };
}

/**
 * BLOCK issues for duplicate item ids, broken run and slot references, occupied slots, corners, duplicate run ids and
 * the run-item and slot limits. With a baseline, an issue the stored scene already had is a WARNING; for a count limit
 * that holds while the count is not above the stored one.
 */
export function customFurnitureIssues(scene: Scene, baseline?: CustomFurnitureBaseline): PlacementIssue[] {
  return rawIssues(scene).map(({ issue, limit }) => {
    const stored = limit && baseline?.counts.get(limit.key);
    const kept = limit
      ? stored !== undefined && limit.count <= stored
      : baseline?.issues.has(issueKey(issue)) === true;
    return kept ? { ...issue, severity: 'WARNING' } : issue;
  });
}

/**
 * §9 (owner decision 2026-10-30): placements counted against the plan quota. A kitchen run counts as one placement;
 * its modules (configured, in an existing run) and its slotted appliances (a valid configured host, the first in their
 * `(host, key)`) are free. Every other item, structurally broken CV3 items included, counts as one.
 */
export function placementCount(scene: Scene): number {
  const runs = new Set((scene.kitchenRuns ?? []).map((run) => run.id));
  const slots = slotStatuses(scene);
  const free = (item: Item) =>
    item.slot === undefined
      ? item.runId !== undefined && item.config !== undefined && runs.has(item.runId)
      : slots.get(item) === 'valid';
  return scene.items.filter((item) => !free(item)).length + runs.size;
}

/** JSON with sorted keys, so two parses of the same content compare equal whatever the key order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/** An item's CV3 identity: the product it is and its CV3 fields (moving it does not change it). */
const customFieldsOf = (item: Item) =>
  stable([item.id, item.productId, item.variantId, item.config, item.runId, item.slot]);
const hasCustomFields = (item: Item) =>
  item.config !== undefined || item.runId !== undefined || item.slot !== undefined;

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
  return {
    items: surplus(stored.items.filter(custom), scene.items.filter(custom), customFieldsOf),
    runs: surplus(stored.kitchenRuns ?? [], scene.kitchenRuns ?? [], stable),
  };
}
