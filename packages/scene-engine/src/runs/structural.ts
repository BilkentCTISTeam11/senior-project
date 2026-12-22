/**
 * CV3-03 §6.2 — the structural (S) run rules: computable from the scene and the template catalogue alone (M4), so a
 * room edit can never cause one. They are BLOCKs unless the stored scene has the same issue (`customFurnitureBaselineOf`).
 */
import { CONFIG_MODULE_ANCHOR, type ConfigModuleType, type KitchenRun, type SceneDocument } from '@keyif/scene-schema';
import { runPlinthHeightOf } from '../carcass/constants';
import { isStorageEntry, type TemplateCatalog, type TemplateCatalogEntry } from '../templateCatalog';
import type { PlacementIssue } from '../validation';
import { RUN_EPS } from './constants';
import { fixedSideOf } from './frame';
import type { RunSide } from './types';

type Scene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;
type Item = SceneDocument['items'][number];
type Issue = Omit<PlacementIssue, 'severity'>;

const BASE_RUN_TYPES: ReadonlySet<ConfigModuleType> = new Set([
  'BASE', 'BASE_SINK', 'BASE_DRAWER', 'BASE_CORNER_L', 'BASE_CORNER_BLIND', 'TALL', 'TALL_APPLIANCE', 'FILLER', 'END_PANEL',
  // CV3-09 §4.6: the five storage types stand in floor runs (`kind: 'BASE'`); none joins a WALL run.
  'STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER', 'STORAGE_FILLER', 'STORAGE_END_PANEL',
]);
const WALL_RUN_TYPES: ReadonlySet<ConfigModuleType> = new Set(['WALL', 'WALL_CORNER']);
const CORNER_TYPES: ReadonlySet<ConfigModuleType> = new Set(['BASE_CORNER_L', 'BASE_CORNER_BLIND', 'WALL_CORNER', 'STORAGE_CORNER']);

/** I2: the module types a run of this kind holds. */
export const runKindAccepts = (kind: KitchenRun['kind'], moduleType: ConfigModuleType): boolean =>
  (kind === 'BASE' ? BASE_RUN_TYPES : WALL_RUN_TYPES).has(moduleType);

/** The wall end a corner module's corner is on, from its type and `blindSide` (null for a straight module). */
function cornerSide(moduleType: ConfigModuleType, item: Item): RunSide | null {
  if (moduleType === 'BASE_CORNER_L' || moduleType === 'WALL_CORNER' || moduleType === 'STORAGE_CORNER') return 'start';
  if (moduleType === 'BASE_CORNER_BLIND') return item.config?.options?.blindSide === 'R' ? 'end' : 'start';
  return null;
}

/** A placed member as the structural rules read it (no room needed). */
export interface PlacedRunMember { item: Item; t0: number; t1: number; moduleType: ConfigModuleType | null }
type Placed = PlacedRunMember;

/** The placed member nearest a wall end of `run`, by the run's own `t` (no room needed). */
function endOf(run: KitchenRun, members: readonly Placed[], side: RunSide): Placed | undefined {
  // The fixed end's side has the smallest t0; the free side the largest t1.
  const atFixed = side === fixedSideOf(run);
  let best: Placed | undefined;
  for (const m of members)
    if (!best || (atFixed ? m.t0 < best.t0 : m.t1 > best.t1)) best = m;
  return best;
}

/**
 * `CORNER_MODULE_MISPLACED` (m14, O3), exported for the 05a mid-drag check (§5.3): a corner or blind module must be its
 * run's end member on its corner side, with a corner there, on a room wall. False for any other module.
 */
export function cornerModuleMisplaced(run: KitchenRun, members: readonly PlacedRunMember[], m: PlacedRunMember): boolean {
  if (m.moduleType === null || !CORNER_TYPES.has(m.moduleType)) return false;
  const side = cornerSide(m.moduleType, m.item)!;
  return 'structureId' in run.wall || run.corners?.[side] === undefined || endOf(run, members, side) !== m;
}

type PartField = 'plinth' | 'cornice' | 'worktop';
type PartReason = 'plinth-on-wall' | 'worktop-on-wall' | 'cornice-on-base' | 'not-applicable' | 'unknown-finish';

/**
 * CV3-04 §6 `RUN_PART_INVALID` (S, M3): a plinth or worktop on a WALL run, a cornice on a BASE run, or a finish that is
 * not a **visible** option of the run's line (`frontFinish` for the plinth and the cornice, `worktop` for the worktop).
 * The finish checks run only with the line's reads known (`entry`: one line, `lineCarcassKnown`). The key names the id,
 * so a stored run keeping a now-hidden finish is a WARNING (the stored baseline has the key), a switch to another bad id
 * a BLOCK. CV3-09 R10: a **storage** run (its line's kind, `storage`) has no worktop and no cornice at all: either one set
 * on it is `not-applicable`.
 */
function runPartIssues(run: KitchenRun, entry: TemplateCatalogEntry | undefined, storage: boolean): Issue[] {
  const issues: Issue[] = [];
  const push = (reason: PartReason, field: PartField, id: string) =>
    issues.push({
      code: 'RUN_PART_INVALID', itemIds: [], message: 'This kitchen run part is not possible here.',
      // 04b review mn-3: an unknown finish names the line it was checked against (the stored-finish softening is per line).
      // The key carries it too, so the issue baseline cannot soften a finish checked against another line.
      details: {
        runId: run.id, reason, field, id,
        ...(reason === 'unknown-finish' && entry ? { lineId: entry.lineId, key: `${reason}:${field}:${id}@${entry.lineId}` } : { key: `${reason}:${field}:${id}` }),
      },
    });
  const visible = (kind: 'frontFinish' | 'worktop', id: string) => entry!.lineOptions[kind].some((o) => o.id === id && !o.hidden);
  const fields: [PartField, string | undefined, 'frontFinish' | 'worktop', boolean][] = [
    ['plinth', run.plinth?.finish, 'frontFinish', run.kind === 'BASE'],
    ['worktop', run.worktop?.finish, 'worktop', run.kind === 'BASE'],
    ['cornice', run.cornice?.finish, 'frontFinish', run.kind === 'WALL'],
  ];
  for (const [field, id, kind, allowed] of fields) {
    if (id === undefined) continue;
    if (storage && field !== 'plinth') push('not-applicable', field, id);
    else if (!allowed) push(field === 'cornice' ? 'cornice-on-base' : field === 'plinth' ? 'plinth-on-wall' : 'worktop-on-wall', field, id);
    else if (entry && !visible(kind, id)) push('unknown-finish', field, id);
  }
  return issues;
}

export function runStructuralIssues(scene: Scene, templates: TemplateCatalog | null | undefined): Issue[] {
  const issues: Issue[] = [];
  const runs = scene.kitchenRuns ?? [];
  const runById = new Map<string, KitchenRun>();
  for (const run of runs) if (!runById.has(run.id)) runById.set(run.id, run);

  const placed = new Map<string, Placed[]>();
  for (const item of scene.items) {
    if (item.runOffset !== undefined && item.runId === undefined)
      issues.push({ code: 'RUN_OFFSET_ORPHAN', itemIds: [item.id], message: 'This module has a run position but no kitchen run.' });
    if (item.runId === undefined) continue;
    const runId = item.runId;
    if (item.slot !== undefined) {
      issues.push({ code: 'SLOT_GUEST_IN_RUN', itemIds: [item.id], message: 'A built-in item cannot also be a run module.', details: { runId } });
      continue;
    }
    const run = runById.get(runId);
    if (!run) continue; // RUN_UNKNOWN
    if (item.runOffset === undefined) {
      issues.push({ code: 'RUN_ITEM_UNPLACED', itemIds: [item.id], message: 'This module has no position in its kitchen run.', details: { runId } });
      continue;
    }
    const moduleType = templates?.get(item.productId)?.moduleType ?? null;
    if (moduleType !== null && (!runKindAccepts(run.kind, moduleType) || item.anchor !== CONFIG_MODULE_ANCHOR[moduleType]))
      issues.push({
        code: 'RUN_KIND_MISMATCH', itemIds: [item.id], message: 'This module does not belong in this kind of kitchen run.',
        details: { runId, moduleType, anchor: item.anchor },
      });
    if (item.config) {
      const list = placed.get(runId) ?? [];
      list.push({ item, t0: item.runOffset, t1: item.runOffset + item.config.width, moduleType });
      placed.set(runId, list);
    }
  }

  for (const run of runById.values()) {
    const runId = run.id;
    const members = (placed.get(runId) ?? []).slice().sort((a, b) => a.t0 - b.t0);
    const onFace = 'structureId' in run.wall;

    const lines = new Set(members.flatMap((m) => {
      const line = templates?.get(m.item.productId)?.lineId;
      return line === undefined ? [] : [line];
    }));
    if (lines.size > 1)
      issues.push({
        code: 'RUN_LINE_MIXED', itemIds: members.filter((m) => templates?.get(m.item.productId)).map((m) => m.item.id),
        message: 'All modules of a kitchen run must come from one line.', details: { runId },
      });
    // Security review 1: a sweep over the t0-sorted members, each compared with the earlier member reaching furthest:
    // at most one issue per member (deterministic, so the stored-scene baseline still matches).
    let reach: Placed | undefined;
    for (const m of members) {
      if (reach) {
        const overlap = Math.min(reach.t1, m.t1) - m.t0;
        if (overlap > RUN_EPS)
          issues.push({
            code: 'RUN_MODULE_OVERLAP', itemIds: [reach.item.id, m.item.id], message: 'Two modules of this kitchen run overlap.',
            details: { runId, overlap: Math.round(overlap * 1000) / 1000 },
          });
      }
      if (!reach || m.t1 > reach.t1) reach = m;
    }
    const entry = lines.size === 1 ? members.map((m) => templates?.get(m.item.productId)).find((e) => e?.lineCarcassKnown) : undefined;
    if (run.plinth && entry && Math.abs(run.plinth.height - runPlinthHeightOf(entry.lineCarcass)) > 1e-6)
      issues.push({ code: 'RUN_PLINTH_MISMATCH', itemIds: [], message: "The plinth height must be the line's plinth height.", details: { runId } });
    const storage = members.some((m) => {
      const known = templates?.get(m.item.productId);
      return known !== undefined && isStorageEntry(known);
    });
    issues.push(...runPartIssues(run, entry, storage));

    // Corners (I7): only on room walls, between runs of one kind, and at a fixed end only with no inset.
    for (const side of ['start', 'end'] as const) {
      const partnerId = run.corners?.[side];
      if (partnerId === undefined) continue;
      const partner = runById.get(partnerId);
      const reason = onFace || (partner && 'structureId' in partner.wall) ? 'interior-face'
        : partner && partner.kind !== run.kind ? 'kind'
        : side === fixedSideOf(run) && run.inset > 0 ? 'fixed-inset'
        : null;
      if (reason)
        issues.push({ code: 'CORNER_INVALID', itemIds: [], message: 'This kitchen corner is not possible here.', details: { runId, reason } });
    }

    // A corner or blind module must be its run's end module on its corner side, with a corner there (m14, O3).
    for (const m of members) {
      if (cornerModuleMisplaced(run, members, m))
        issues.push({
          code: 'CORNER_MODULE_MISPLACED', itemIds: [m.item.id], message: 'A corner module must stand at a kitchen corner, facing it.',
          details: { runId },
        });
    }
  }

  // CORNER_CONFLICT: both runs at a linked vertex end in a corner module (P's end meets Q's start).
  for (const q of runById.values()) {
    const pId = q.corners?.start;
    const p = pId === undefined ? undefined : runById.get(pId);
    if (!p || p === q || p.corners?.end !== q.id) continue;
    const qEnd = endOf(q, placed.get(q.id) ?? [], 'start');
    const pEnd = endOf(p, placed.get(p.id) ?? [], 'end');
    const corner = (m?: Placed) => m?.moduleType != null && CORNER_TYPES.has(m.moduleType);
    if (corner(qEnd) && corner(pEnd))
      issues.push({
        code: 'CORNER_CONFLICT', itemIds: [pEnd!.item.id, qEnd!.item.id], message: 'Only one of the two runs at a corner can hold the corner module.',
        details: { runId: q.id },
      });
  }
  return issues;
}
