/**
 * CV3-05a §5 (05a1b) — the pure half of the kitchen run-action channel: the refusal and result shapes, the BLOCK
 * identity of the parity check (M6), rounding, catalogue merging, and the tr/en texts of refusals and planner warnings.
 * The store actions live in `kitchen.store.ts`.
 */
import { type TFunction } from 'i18next';
import {
  placementCount,
  type KitchenPlanSummary,
  type KitchenPlanWarning,
  type PlacementIssue,
  type RunPlanRefusal,
  type StoragePlanRefusal,
  type TemplateCatalog,
  type TemplateCatalogEntry,
  type ValidationResult,
} from '@keyif/scene-engine';
import type { PlacedItemConfig, SceneDocument, StorageInterior } from '@keyif/scene-schema';
import { issueText } from './issues';

/** OD1: the line the Mutfak tool reads (`GET /config-lines/:slug`). */
export const KITCHEN_LINE_SLUG = 'renoda-standart';
/** CV3-09 §7.2: the storage line the storage tool reads (the same `GET /config-lines/:slug`). */
export const STORAGE_LINE_SLUG = 'renoda-dolap';
/** §7: checked before the server's 422 (schema `kitchenRuns.max(8)`, `RUN_ITEM_LIMIT`). */
export const KITCHEN_RUN_LIMIT = 8;
export const KITCHEN_MEMBER_LIMIT = 60;
/** m6: stepper presses this close together are one transient chain and one checked commit. */
export const STEP_COALESCE_MS = 600;

/** Why a run action changed nothing: a translation key with its parameters, or the new BLOCK it would raise. */
export interface RunRefusal {
  key: string;
  params?: Record<string, string | number>;
  /** `editor.kitchen.refuse.block`: the first issue that would newly block (its Turkish text is the reason). */
  issue?: PlacementIssue;
}

export type RunActionResult =
  | {
      ok: true;
      /** False when the action had nothing to change (no undo entry). */
      changed: boolean;
      /** New member (or run) ids the action added. */
      ids?: string[];
      /** `createKitchen`: the planner's summary. */
      summary?: KitchenPlanSummary;
      /** Planner warnings of the action (wall units, end panels). */
      warnings?: KitchenPlanWarning[];
      /** `setLook`: members left unchanged because the finish does not resolve for them (`resolveConfig`). */
      lookSkipped?: number;
      /** `createStorage` (09m1): modules that could not take the chosen interior preset and kept the template's own. */
      presetSkipped?: number;
      /** `setRunInterior` (09m2): modules that took the interior edit, and modules skipped (another shape, or the edit or the engine refused them). */
      interiorApplied?: number;
      interiorSkipped?: number;
      /** `fillRun`: stretches nothing fits in (run `t`). */
      free?: { t0: number; t1: number }[];
      /** Items the action removes beyond its own target (guests, a partner's corner module), for a confirm. */
      removed?: string[];
      /** MJ3 `removeRun`: the partners whose corner module went with the run. */
      cornersCleared?: { vertex: number; runId: string; removed: string[] }[];
    }
  | { ok: false; refusal: RunRefusal };

export const refused = (key: string, params?: RunRefusal['params'], issue?: PlacementIssue): RunActionResult => ({
  ok: false,
  refusal: { key, ...(params ? { params } : {}), ...(issue ? { issue } : {}) },
});

/** §5.2 scopes of the run settings: the whole kitchen (default) or one run. */
export type RunScope = 'kitchen' | { runId: string };

/** The look a module carries (OD3 kinds a template may offer). */
export interface ModuleLookPatch {
  frontFinish?: string;
  handle?: string;
  carcass?: string;
}

/** `setModuleConfig`: declared options and finish overrides. */
export interface ModuleConfigPatch extends ModuleLookPatch {
  options?: PlacedItemConfig['options'];
  worktop?: string;
  /** CV3-09 §7.6: the storage module's interior grid (the interior editor writes it; a change of size fits the old one, `fitInteriorOf`). */
  interior?: StorageInterior;
}

/** `setRunParts`: the run parts of CV3-04. `cornice: null` removes it. */
export interface RunPartsPatch {
  worktop?: string;
  plinth?: { recess?: number; finish?: string };
  cornice?: { height: number; finish: string } | null;
}

/**
 * §5.1 (M6): the identity of an issue across two validations: its code, its run and its key (else its sorted item ids).
 */
export function blockIdentity(issue: Pick<PlacementIssue, 'code' | 'itemIds' | 'details'>): string {
  const runId = issue.details?.runId ?? '';
  const ids = [...issue.itemIds].sort().join(',');
  // Review mn5: these keyed issues come one per member (the opening's key repeats), so a member newly pushed into a door
  // or under a window that already conflicts with another member is a new identity. The engine's keys are unchanged.
  const key = issue.details?.key === undefined ? ids : PER_MEMBER_KEYED.has(issue.code) ? `${issue.details.key}:${ids}` : issue.details.key;
  return `${issue.code}|${runId}|${key}`;
}
const PER_MEMBER_KEYED: ReadonlySet<string> = new Set(['RUN_OPENING_CONFLICT', 'WALL_UNIT_OVER_WINDOW']);

/** The BLOCKs of `after` whose identity is not a BLOCK in `before` (a pre-existing BLOCK never refuses an action). */
export function newBlocks(before: Pick<ValidationResult, 'issues'>, after: Pick<ValidationResult, 'issues'>): PlacementIssue[] {
  const old = new Set(before.issues.filter((i) => i.severity === 'BLOCK').map(blockIdentity));
  return after.issues.filter((i) => i.severity === 'BLOCK' && !old.has(blockIdentity(i)));
}

const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;

/** §5.1 step 2: run insets and member offsets at the stored 0.1 mm. */
export function roundRuns(scene: SceneDocument): SceneDocument {
  let changed = false;
  const items = scene.items.map((item) => {
    if (item.runOffset === undefined || round4(item.runOffset) === item.runOffset) return item;
    changed = true;
    return { ...item, runOffset: Math.max(0, round4(item.runOffset)) };
  });
  const kitchenRuns = scene.kitchenRuns?.map((run) => {
    if (round4(run.inset) === run.inset) return run;
    changed = true;
    return { ...run, inset: Math.max(0, round4(run.inset)) };
  });
  return changed ? { ...scene, items, ...(kitchenRuns ? { kitchenRuns } : {}) } : scene;
}

/**
 * C8: the editor catalogue plus a freshly read one (the palette's current revisions and the line options). The pinned
 * revisions of loaded designs stay; the fresh entry wins every other field.
 */
export function mergeCatalogs(current: TemplateCatalog, fresh: TemplateCatalog): TemplateCatalog {
  const merged = new Map<string, TemplateCatalogEntry>(current);
  for (const [id, entry] of fresh) {
    const prev = current.get(id);
    merged.set(id, prev ? { ...entry, revisions: new Map([...prev.revisions, ...entry.revisions]) } : entry);
  }
  return merged;
}

/** A planner refusal as a store refusal (the keys under `editor.kitchen`). */
export function planRefusal(r: RunPlanRefusal | StoragePlanRefusal): RunRefusal {
  switch (r.refused) {
    case 'aisle.refuseU':
      return { key: 'editor.kitchen.aisle.refuseU', params: { cm: r.cm } };
    case 'corner':
      return { key: 'editor.kitchen.refuse.cornerChoice', params: { vertex: r.vertex } };
    case 'refuse.config':
      // A storage refusal names no role (one template per preset).
      return { key: 'editor.kitchen.refuse.config', params: { role: 'role' in r ? r.role : 'storage' } };
    case 'unavailable':
      return { key: 'editor.kitchen.unavailable' };
    case 'span':
      return r.nearest === null ? { key: 'editor.kitchen.refuse.span' } : { key: 'editor.kitchen.refuse.spanNearest', params: { cm: Math.round(r.nearest * 100) } };
    case 'nothing':
      return { key: 'editor.kitchen.refuse.nothing' };
    case 'limit.runs':
      return { key: 'editor.kitchen.limit.runs', params: { limit: KITCHEN_RUN_LIMIT } };
    case 'limit.modules':
      return { key: 'editor.kitchen.limit.modules', params: { limit: KITCHEN_MEMBER_LIMIT } };
    case 'detached':
      return { key: 'editor.kitchen.refuse.detached' };
    case 'wallTooLow':
      return { key: 'editor.kitchen.refuse.wallTooLow' };
    default:
      return { key: `editor.kitchen.chain.${r.refused}` };
  }
}

/** Every refusal key the store can produce (the i18n coverage test reads it). */
export const KITCHEN_REFUSAL_KEYS: readonly string[] = [
  'editor.run.locked',
  'editor.placementLimit',
  'editor.kitchen.unavailable',
  'editor.kitchen.aisle.refuseU',
  'editor.kitchen.limit.runs',
  'editor.kitchen.limit.modules',
  ...['empty', 'tooMany', 'notAdjacent', 'faceMixed', 'hasRun', 'unknownWall'].map((k) => `editor.kitchen.chain.${k}`),
  ...[
    'config', 'overflow', 'occupied', 'opening', 'corner', 'obstacle', 'cornerModule', 'cornerSwap', 'noNeighbour', 'kind', 'otherLine',
    'noWall', 'block', 'nothing', 'detached', 'notACorner', 'notAllowed', 'dragging', 'wallTooLow', 'notDragging', 'cornerChoice', 'span', 'spanNearest',
  ].map((k) => `editor.kitchen.refuse.${k}`),
];

/** The localised text of a refusal: a new BLOCK reads as its own issue text. */
export function kitchenRefusalText(t: TFunction, refusal: RunRefusal): string {
  if (refusal.issue) return t('editor.kitchen.refuse.block', { reason: issueText(t, refusal.issue) });
  return t(refusal.key, refusal.params ?? {});
}

const cmOf = (m: number) => Math.round(m * 100);

/** Every planner warning code (the i18n coverage test reads it). */
export const KITCHEN_WARNING_CODES: readonly KitchenPlanWarning['code'][] = [
  'aisle.narrow', 'shortWorktop', 'wallTooLow', 'fridgeNoWall', 'fridgeNoSpace', 'tallTooHigh', 'tallScribe', 'ceilingCheck',
  'cornerLeftEmpty', 'noSink', 'noCookingZone', 'noGo', 'panelSkipped',
];

/** The summary line of one planner warning (`noGo` names the item's category and adds the radiator note). */
export function kitchenWarningText(t: TFunction, w: KitchenPlanWarning): string {
  switch (w.code) {
    case 'aisle.narrow':
      return t('editor.kitchen.aisle.narrow', { cm: w.cm });
    case 'shortWorktop':
      return t('editor.kitchen.shortWorktop', { cm: w.cm });
    case 'wallTooLow':
      return t('editor.kitchen.wallTooLow', { cm: cmOf(w.ceiling) });
    case 'ceilingCheck':
      return t('editor.kitchen.ceilingCheck', { cm: cmOf(w.ceiling) });
    case 'tallTooHigh':
      return t('editor.kitchen.tallTooHigh', { what: t(`editor.kitchen.role.${w.role}`, { defaultValue: w.role }) });
    case 'noGo': {
      const what = t(w.kind === 'WALL' ? 'editor.kitchen.noGo.wall' : 'editor.kitchen.noGo.base');
      const line = t(`editor.kitchen.noGo.${w.category}`, { what, defaultValue: t('editor.kitchen.noGo.other', { what }) });
      return w.note === 'petekMove' ? `${line} ${t('editor.kitchen.noGo.petekMove')}` : line;
    }
    case 'panelSkipped':
      return t('editor.kitchen.panelSkipped', { reason: t(`editor.kitchen.panelReason.${w.reason}`) });
    default:
      return t(`editor.kitchen.${w.code}`);
  }
}

/** The summary line of a free stretch the fill left. */
export const kitchenFreeStretchText = (t: TFunction, metres: number) => t('editor.kitchen.freeStretch', { cm: cmOf(metres) });

/** Review (quota): the design is over its plan (a downgrade). It can be edited and reduced, but not saved (05a2 banner). */
export const overPlacementLimit = (scene: Pick<SceneDocument, 'items' | 'kitchenRuns'> | null, limit: number | null | undefined): boolean =>
  !!scene && limit !== null && limit !== undefined && placementCount(scene) > limit;
