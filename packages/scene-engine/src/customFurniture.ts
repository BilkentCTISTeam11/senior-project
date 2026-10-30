/**
 * CV3-01a Part B — the cross-item rules of custom furniture (kitchen runs, run-owned modules, slots). The scene schema
 * checks each field on its own, so a stored or filtered scene always parses; these references are checked here, as
 * `validateScene` BLOCK issues. An issue already present in the stored scene is only a WARNING (the C1 rule: unchanged
 * stored content stays saveable).
 */
import type { KitchenRun, SceneDocument } from '@keyif/scene-schema';
import type { PlacementIssue } from './validation';

/** Run-owned items in one scene (Part F payload budget). */
export const RUN_ITEM_LIMIT = 60;

type Scene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;

/** The stored scene's custom-furniture issues, the baseline `customFurnitureIssues` downgrades against. */
export interface CustomFurnitureBaseline {
  issues: ReadonlySet<string>;
  runItems: number;
}

const issueKey = (issue: PlacementIssue) =>
  [issue.code, [...issue.itemIds].sort().join(','), issue.details?.runId ?? '', issue.details?.reason ?? ''].join('|');

const runItemCount = (scene: Scene) => scene.items.filter((item) => item.runId !== undefined).length;

function rawIssues(scene: Scene): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  const runs = scene.kitchenRuns ?? [];
  const runIds = new Map<string, number>();
  for (const run of runs) runIds.set(run.id, (runIds.get(run.id) ?? 0) + 1);
  for (const [runId, count] of runIds)
    if (count > 1)
      issues.push({
        code: 'RUN_DUPLICATE_ID', severity: 'BLOCK', itemIds: [],
        message: 'Two kitchen runs have the same id.', details: { runId },
      });
  for (const run of runs) {
    if (!run.corner) continue;
    const other = runs.find((r) => r.id === run.corner!.runId);
    if (run.corner.runId === run.id || other?.corner?.runId !== run.id)
      issues.push({
        code: 'CORNER_NOT_RECIPROCAL', severity: 'BLOCK', itemIds: [],
        message: 'A kitchen corner must join two runs that point at each other.', details: { runId: run.id },
      });
  }

  const byId = new Map<string, SceneDocument['items']>();
  for (const item of scene.items) byId.set(item.id, [...(byId.get(item.id) ?? []), item]);
  for (const item of scene.items) {
    if (item.runId !== undefined) {
      if (!runIds.has(item.runId))
        issues.push({
          code: 'RUN_UNKNOWN', severity: 'BLOCK', itemIds: [item.id],
          message: 'This module belongs to a kitchen run that does not exist.', details: { runId: item.runId },
        });
      if (!item.config)
        issues.push({
          code: 'RUN_ITEM_UNCONFIGURED', severity: 'BLOCK', itemIds: [item.id],
          message: 'Only configured modules can be part of a kitchen run.', details: { runId: item.runId },
        });
    }
    if (item.slot) {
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
      if (reason)
        issues.push({
          code: 'SLOT_HOST_INVALID', severity: 'BLOCK', itemIds: host ? [item.id, host.id] : [item.id],
          message: 'This item needs a configured module to sit in.', details: { reason },
        });
    }
  }
  const count = runItemCount(scene);
  if (count > RUN_ITEM_LIMIT)
    issues.push({
      code: 'RUN_ITEM_LIMIT', severity: 'BLOCK', itemIds: [],
      message: `A design can hold at most ${RUN_ITEM_LIMIT} kitchen modules.`, details: { count, limit: RUN_ITEM_LIMIT },
    });
  return issues;
}

export function customFurnitureBaselineOf(stored: Scene): CustomFurnitureBaseline {
  return { issues: new Set(rawIssues(stored).map(issueKey)), runItems: runItemCount(stored) };
}

/**
 * BLOCK issues for broken run and slot references, corners, duplicate run ids and the run-item limit. With a
 * baseline, an issue the stored scene already had (the run-item limit: a count not above the stored one) is a WARNING.
 */
export function customFurnitureIssues(scene: Scene, baseline?: CustomFurnitureBaseline): PlacementIssue[] {
  return rawIssues(scene).map((issue) => {
    const kept = issue.code === 'RUN_ITEM_LIMIT'
      ? baseline !== undefined && runItemCount(scene) <= baseline.runItems
      : baseline?.issues.has(issueKey(issue)) === true;
    return kept ? { ...issue, severity: 'WARNING' } : issue;
  });
}

/**
 * §9 (owner decision 2026-10-30): placements counted against the plan quota. A kitchen run counts as one placement;
 * its run-owned modules and slotted appliances are free.
 */
export function placementCount(scene: Scene): number {
  const runs = new Set([
    ...(scene.kitchenRuns ?? []).map((run) => run.id),
    ...scene.items.flatMap((item) => (item.runId !== undefined ? [item.runId] : [])),
  ]);
  return scene.items.filter((item) => item.runId === undefined && item.slot === undefined).length + runs.size;
}

/** JSON with sorted keys, so two parses of the same content compare equal whatever the key order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

const customFieldsOf = (item: SceneDocument['items'][number]) => stable([item.config, item.runId, item.slot]);
const hasCustomFields = (item: SceneDocument['items'][number]) =>
  item.config !== undefined || item.runId !== undefined || item.slot !== undefined;

/**
 * CV3 content of `scene` that is new or differs from `stored` (the feature-flag rule, Part E): items whose
 * `config` / `runId` / `slot` differ from the stored item with the same id, and runs that differ from the stored run
 * with the same id. Removing CV3 content, or moving an item without touching those fields, is not a change.
 */
export function changedCustomFurniture(stored: Scene, scene: Scene): { items: SceneDocument['items']; runs: KitchenRun[] } {
  const storedItems = new Map<string, Set<string>>();
  for (const item of stored.items)
    if (hasCustomFields(item)) storedItems.set(item.id, (storedItems.get(item.id) ?? new Set()).add(customFieldsOf(item)));
  const storedRuns = new Map<string, Set<string>>();
  for (const run of stored.kitchenRuns ?? []) storedRuns.set(run.id, (storedRuns.get(run.id) ?? new Set()).add(stable(run)));
  return {
    items: scene.items.filter((item) => hasCustomFields(item) && !storedItems.get(item.id)?.has(customFieldsOf(item))),
    runs: (scene.kitchenRuns ?? []).filter((run) => !storedRuns.get(run.id)?.has(stable(run))),
  };
}
