/**
 * CV3-09 §7.2 (09h) — the pure half of the storage tool: the presets and how they find their templates, the draft of the setup
 * step, the run-wide reducer (height, "Tavana kadar", depth and declared options for every member of a storage run), and the
 * declared choices of a run's templates (front style, metal, glass tint, top box, panel count, decor). The store actions
 * (`createStorage`, `setStorageRun`) live in `kitchen.store.ts` beside the kitchen's, the tool state in `storage.store.ts`.
 */
import {
  CEILING_FIT_GAP,
  configuredItemProblem,
  fitInterior,
  fitToCeiling,
  resolveStorageInteriorOf,
  storageClearOf,
  storageHeadroom,
  storageFeasibleCounts,
  storageFeasibleWidths,
  type StorageAlign,
  type StoragePreset,
  type StorageTemplates,
  type TemplateCatalog,
  type TemplateCatalogEntry,
} from '@keyif/scene-engine';
import { isStorageModuleType, type KitchenRunWallRef, type PlacedItem, type PlacedItemConfig, type SceneDocument, type StorageInterior } from '@keyif/scene-schema';
import type { RoomDocument } from '@keyif/scene-schema';
import { isRefusal, membersOfRun, reconfigure } from './kitchenLook';
import type { RunRefusal } from './kitchen';
import { applyPresetToAll, interiorViewOf, sameShape, type BayPreset, type InteriorEdit, type InteriorView } from './storageInterior';

/** CV3-09 §7.2 step 1 (and the hub cards): the presets of the tool. */
export const STORAGE_PRESET_KEYS = ['wardrobe-hinged', 'wardrobe-sliding', 'wardrobe-open', 'bookcase', 'tv', 'vestiyer'] as const;
export type StoragePresetKey = (typeof STORAGE_PRESET_KEYS)[number];
export type StorageFamily = 'wardrobe' | 'bookcase' | 'tv' | 'vestiyer';

export interface StoragePresetSpec {
  family: StorageFamily;
  /** The engine preset (`planStorage`). */
  preset: StoragePreset;
  /** Seed keys of the renoda-dolap line: the main template, a wider one tried for long walls, the filler and the L corner. */
  main: string;
  wide?: string;
  filler?: string;
  corner?: string;
}

export const STORAGE_PRESETS: Readonly<Record<StoragePresetKey, StoragePresetSpec>> = {
  'wardrobe-hinged': { family: 'wardrobe', preset: 'HINGED', main: 'gardirop-kapakli', filler: 'dolap-dolgu', corner: 'gardirop-kose' },
  'wardrobe-sliding': { family: 'wardrobe', preset: 'SLIDING', main: 'gardirop-surgulu', wide: 'gardirop-surgulu-genis' },
  'wardrobe-open': { family: 'wardrobe', preset: 'HINGED', main: 'gardirop-acik', filler: 'dolap-dolgu' },
  bookcase: { family: 'bookcase', preset: 'HINGED', main: 'kitaplik', filler: 'dolap-dolgu' },
  tv: { family: 'tv', preset: 'TV', main: 'tv-unitesi' },
  vestiyer: { family: 'vestiyer', preset: 'HINGED', main: 'vestiyer', filler: 'dolap-dolgu' },
};

/** The wardrobe family's three types, in the order the setup step offers them. */
export const WARDROBE_PRESETS: readonly StoragePresetKey[] = ['wardrobe-hinged', 'wardrobe-sliding', 'wardrobe-open'];
export const presetsOfFamily = (family: StorageFamily): StoragePresetKey[] => STORAGE_PRESET_KEYS.filter((k) => STORAGE_PRESETS[k].family === family);

/** The look kinds the storage tool sets (a storage run has no worktop). */
export const STORAGE_LOOK_KINDS = ['frontFinish', 'handle', 'carcass'] as const;
export type StorageLookKind = (typeof STORAGE_LOOK_KINDS)[number];

/** The setup step's choices (the 3D ghost previews it). `height`: metres, `'ceiling'` ("Tavana kadar"), absent = the template minimum. */
export interface StorageDraft {
  preset: StoragePresetKey;
  picks: KitchenRunWallRef[];
  height?: number | 'ceiling';
  look?: Partial<Record<StorageLookKind, string>>;
  /** 09m1 (web only, never persisted): the interior the creation flow's step 3 chose, put in every bay of every module; absent = `'standard'` (the template's own). */
  interiorPreset?: CreationPreset;
  /**
   * CV3-09w (web only): how much of the picked wall the run covers. `width` in metres, or `'wall'` ("Tüm duvar"); `align` is the side of the wall
   * as seen from inside facing it. Absent = not decided yet (the creation flow sets the family's standard width when a wall is picked); the engine
   * reads only a number, only for one wall: two or three walls always fill ("Tüm duvarlar").
   */
  span?: StorageSpanChoice;
}

/** `count`: the bölüm count the user chose (absent = the default the engine builds). */
export interface StorageSpanChoice { width: number | 'wall'; align: StorageAlign; count?: number }

/** The standard width of a new run per preset (metres): a hinged wardrobe of two 1.20 m bölüm (four 60 cm doors), a sliding pair of panels, a 2-bölüm bookcase, a TV unit, a 2-bölüm hall unit. Clamped to the wall. */
export const DEFAULT_SPAN_WIDTH: Readonly<Record<StoragePresetKey, number>> = {
  'wardrobe-hinged': 2.4,
  'wardrobe-open': 2.4,
  'wardrobe-sliding': 2.0,
  bookcase: 1.8,
  tv: 1.8,
  vestiyer: 1.2,
};
export const DEFAULT_SPAN_ALIGN: StorageAlign = 'center';

/** The span the engine is asked for: a chosen width on exactly one wall; anything else fills. */
export const engineSpan = (draft: Pick<StorageDraft, 'span' | 'picks'>): { width: number; align: StorageAlign; count?: number } | undefined =>
  draft.picks.length === 1 && draft.span && draft.span.width !== 'wall'
    ? { width: draft.span.width, align: draft.span.align, ...(draft.span.count !== undefined ? { count: draft.span.count } : {}) }
    : undefined;

/**
 * The widths (metres, ascending) a run of `key` can be built at on a wall stretch of up to `free` metres: the union over the preset's templates
 * (a sliding wardrobe's wide template covers what the main one cannot). The width stepper snaps to this list.
 */
export function spanWidths(key: StoragePresetKey, templates: TemplateCatalog, seedKeys: Readonly<Record<string, string>>, free: number): number[] {
  const preset = STORAGE_PRESETS[key].preset;
  const all = storageTemplateCandidates(key, seedKeys).flatMap((c) => storageFeasibleWidths(templates, preset, c.main, free));
  return [...new Set(all)].sort((a, b) => a - b);
}

/**
 * The bölüm counts a run of exactly `width` metres of `key` can be built from (ascending), each with its bölüm width: the union over the
 * preset's templates (the first template that offers a count names its width). Empty for a TV unit.
 */
export function spanCounts(key: StoragePresetKey, templates: TemplateCatalog, seedKeys: Readonly<Record<string, string>>, width: number): { count: number; width: number }[] {
  const preset = STORAGE_PRESETS[key].preset;
  const byCount = new Map<number, number>();
  for (const c of storageTemplateCandidates(key, seedKeys))
    for (const f of storageFeasibleCounts(templates, preset, c.main, width)) if (!byCount.has(f.count)) byCount.set(f.count, f.width);
  return [...byCount].map(([count, w]) => ({ count, width: w })).sort((a, b) => a.count - b.count);
}

/** The buildable width one stepper press away: the first one past `from + delta` in that direction (clamped to the ends of the list), or `from` when there is none. */
export function stepWidth(widths: readonly number[], from: number, delta: number): number {
  if (!widths.length) return from;
  const target = from + delta;
  if (delta > 0) return widths.find((w) => w >= target - 1e-9) ?? widths[widths.length - 1]!;
  return [...widths].reverse().find((w) => w <= target + 1e-9) ?? widths[0]!;
}

/** The buildable width nearest to `want` (the larger on a tie), or null when there is none. */
export const nearestWidth = (widths: readonly number[], want: number): number | null =>
  widths.reduce<number | null>((best, w) => (best === null || Math.abs(w - want) < Math.abs(best - want) - 1e-9 || (Math.abs(Math.abs(w - want) - Math.abs(best - want)) < 1e-9 && w > best) ? w : best), null);

/** An interior card of the creation flow: the template's own interior, or a bay preset. */
export type CreationPreset = BayPreset | 'standard';

/** The bay presets each family's step 3 offers after "standard" (a card shows only when the main template accepts it, see `creationPresetsFor`). */
export const CREATION_PRESETS: Readonly<Record<StorageFamily, readonly BayPreset[]>> = {
  wardrobe: ['longHang', 'doubleHang', 'drawersHang', 'shelves'],
  bookcase: ['bookcase', 'bookcaseDoors'],
  vestiyer: ['longHang', 'doubleHang', 'shelves'],
  tv: [],
};

interface PlannedLike {
  productId: string;
  config: PlacedItemConfig;
}

/**
 * `config` with `preset` in every bay, or null when the module cannot take it. A tall module whose preset needs one door set taller than
 * the engine allows (a long hang at "Tavana kadar") gets the smallest declared top box that makes it fit (the engine's own fix,
 * `STORAGE_DOOR_MAX_H`); anything else that does not resolve (`configuredItemProblem`) is refused.
 */
export function withPreset(templates: TemplateCatalog, productId: string, config: PlacedItemConfig, preset: BayPreset): PlacedItemConfig | null {
  const entry = templates.get(productId);
  if (!entry) return null;
  const boxes = declaredValues(entry, config.templateRev, 'topBox')?.filter((v): v is number => typeof v === 'number' && v > 0).sort((a, b) => a - b) ?? [];
  for (const topBox of [undefined, ...boxes]) {
    const base = topBox === undefined ? config : { ...config, options: { ...config.options, topBox } };
    const view = interiorViewOf(base, entry);
    if (!view) return null;
    const edit = applyPresetToAll(view.interior, preset, view.ctx);
    if (!edit.ok) return null;
    const next = { ...base, interior: edit.interior };
    if (!interiorViewOf(next, entry)?.resolved || configuredItemProblem({ productId, config: next }, templates)) continue;
    return next;
  }
  return null;
}

/**
 * The plan's members with `preset` in every bay of every module that carries an interior (`createStorage` and the ghost both go through
 * this, so the preview is what gets built). A member that refuses the preset (the template's kinds, a zone cap, a configuration that does
 * not resolve) keeps its own interior and is counted. `'standard'` changes nothing.
 */
export function applyCreationPreset<M extends PlannedLike>(
  members: readonly M[],
  templates: TemplateCatalog,
  preset: CreationPreset | undefined,
): { members: M[]; skipped: number } {
  if (!preset || preset === 'standard') return { members: [...members], skipped: 0 };
  let skipped = 0;
  const next = members.map((m) => {
    const entry = templates.get(m.productId);
    if (!entry || !interiorViewOf(m.config, entry)) return m;
    const config = withPreset(templates, m.productId, m.config, preset);
    if (!config) {
      skipped++;
      return m;
    }
    return { ...m, config };
  });
  return { members: next, skipped };
}

/** Template candidates of a preset by the line's seed keys (`seedKeys`: product id -> seed key): the long-wall template second. */
export function storageTemplateCandidates(key: StoragePresetKey, seedKeys: Readonly<Record<string, string>>): StorageTemplates[] {
  const spec = STORAGE_PRESETS[key];
  const idOf = (seed: string | undefined) => (seed ? Object.entries(seedKeys).find(([, s]) => s === seed)?.[0] : undefined);
  const filler = idOf(spec.filler);
  const corner = idOf(spec.corner);
  return [spec.main, spec.wide].flatMap((seed) => {
    const main = idOf(seed);
    return main ? [{ main, ...(filler ? { filler } : {}), ...(corner ? { corner } : {}) }] : [];
  });
}

/** The presets whose main template the loaded line has (a card of a missing one is "yakında"). */
export const availablePresets = (seedKeys: Readonly<Record<string, string>>): StoragePresetKey[] =>
  STORAGE_PRESET_KEYS.filter((k) => storageTemplateCandidates(k, seedKeys).length > 0);

/** The preset a run was made from, read off its first main member's seed key (a wardrobe: the hinged type unless it is sliding or open). */
export function presetOfRun(memberProductIds: readonly string[], seedKeys: Readonly<Record<string, string>>): StoragePresetKey | null {
  for (const id of memberProductIds) {
    const seed = seedKeys[id];
    const key = STORAGE_PRESET_KEYS.find((k) => STORAGE_PRESETS[k].main === seed || STORAGE_PRESETS[k].wide === seed);
    if (key) return key;
  }
  return null;
}

// ───────────────────────────── run-wide changes ─────────────────────────────

/** What the run sheet changes for every member of a storage run at once. */
export interface StorageRunPatch {
  /** Metres, or `'ceiling'` ("Tavana kadar", `fitToCeiling` per module). */
  height?: number | 'ceiling';
  depth?: number;
  /** Declared options (`frontStyle`, `metal`, `glassTint`, `topBox`, `panels`, `decor`); a member whose template does not declare the key or the value is skipped for it. */
  options?: Record<string, string | number | boolean>;
}

const EPS = 1e-6;
const within = (v: number, r: { min: number; max: number }) => v >= r.min - EPS && v <= r.max + EPS;

type Entry = Pick<TemplateCatalogEntry, 'moduleType' | 'revisions' | 'lineCarcass' | 'lineOptions' | 'currentRev'>;

/** The option values a member's template declares for `key` (`undefined`: it does not declare it). */
function declaredValues(entry: Entry, rev: number, key: string): readonly (string | number | boolean)[] | undefined {
  const decl = entry.revisions.get(rev)?.options[key];
  return decl && 'values' in decl ? (decl.values as (string | number | boolean)[]) : undefined;
}

/** A ceiling above a template's tallest height fits to that height (the planner's rule), not to a refusal. */
const headroomFor = (payload: { params: { height: { max: number } } }, headroom: number) => Math.min(headroom, payload.params.height.max + CEILING_FIT_GAP);

/**
 * `after` (a width, height or top box change of `before`) with its interior fitted to the new clear size: fixed zone heights and bay
 * widths scale, the remainder absorbs (`fitInterior`, §4.2). Anything that carries no interior (a kitchen module, a filler) is returned as is.
 */
export function fitInteriorOf(entry: Entry, before: PlacedItemConfig, after: PlacedItemConfig): PlacedItemConfig {
  const payload = entry.revisions.get(before.templateRev);
  const declared = payload && 'interior' in payload ? payload.interior : undefined;
  if (!declared || !isStorageModuleType(entry.moduleType) || entry.moduleType === 'STORAGE_FILLER' || entry.moduleType === 'STORAGE_END_PANEL') return after;
  const box = (c: PlacedItemConfig) => (typeof c.options.topBox === 'number' ? c.options.topBox : 0);
  const from = storageClearOf(before, entry.lineCarcass, box(before));
  const to = storageClearOf(after, entry.lineCarcass, box(after));
  const current = before.interior ?? declared.default;
  const interior: StorageInterior = fitInterior(current, { clearW: from.clearW, clearH: from.clearH }, { clearW: to.clearW, clearH: to.clearH }, declared);
  // Scaling can leave a zone short of its kind's minimum (a hanging zone under a top box on a short wardrobe) where the interior as it
  // was still fits: the fit that resolves wins, so the editor never refuses a top box or size the unchanged interior could take.
  const [rev, moduleType] = [payload!, entry.moduleType];
  const resolves = (i: StorageInterior) => resolveStorageInteriorOf(rev, moduleType, entry.lineCarcass, { ...after, interior: i }).ok;
  if (!resolves(interior) && resolves(current)) return { ...after, interior: current };
  return { ...after, interior };
}

/** `config` with `patch` applied and its interior fitted to the new clear size, or null when this member cannot take it. */
function retarget(
  room: RoomDocument,
  item: PlacedItem,
  entry: TemplateCatalogEntry,
  patch: StorageRunPatch,
): PlacedItemConfig | null {
  const config = item.config!;
  const payload = entry.revisions.get(config.templateRev);
  if (!payload) return null;
  let next: PlacedItemConfig = config;
  if (patch.options) {
    const options = { ...config.options };
    let touched = false;
    for (const [key, value] of Object.entries(patch.options)) {
      const values = declaredValues(entry, config.templateRev, key);
      if (!values?.includes(value) || options[key] === value) continue;
      options[key] = value;
      touched = true;
    }
    if (touched) next = { ...next, options };
  }
  if (typeof patch.depth === 'number' && within(patch.depth, payload.params.depth) && Math.abs(patch.depth - next.depth) > EPS) next = { ...next, depth: patch.depth };
  if (typeof patch.height === 'number' && within(patch.height, payload.params.height) && Math.abs(patch.height - next.height) > EPS) next = { ...next, height: patch.height };
  if (patch.height === 'ceiling') {
    const headroom = storageHeadroom(room, { position: item.position, rotationY: item.rotationY }, { width: next.width, depth: next.depth });
    const fitted = fitToCeiling(entry, next, headroomFor(payload, headroom));
    if ('refusal' in fitted) return null;
    next = fitted.config;
  } else if (next !== config) {
    next = fitInteriorOf(entry, config, next);
  }
  return next;
}

/**
 * `setStorageRun` without the commit: the scene with `patch` applied to every storage member of the run that can take it. A member
 * `resolveConfig` refuses (a ceiling too low for its template, a value its revision does not declare) is left as it is and counted.
 */
export function applyStorageRun(
  scene: SceneDocument,
  room: RoomDocument,
  templates: TemplateCatalog,
  runId: string,
  patch: StorageRunPatch,
): { scene: SceneDocument; skipped: number } | RunRefusal {
  if (!scene.kitchenRuns?.some((r) => r.id === runId)) return { key: 'editor.kitchen.refuse.detached' };
  let skipped = 0;
  const items = scene.items.map((item) => {
    if (item.runId !== runId || item.slot !== undefined || !item.config) return item;
    const entry = templates.get(item.productId);
    if (!entry || !isStorageModuleType(entry.moduleType)) return item;
    const next = retarget(room, item, entry, patch);
    if (!next) {
      skipped++;
      return item;
    }
    if (next === item.config) return item;
    const config = reconfigure(templates, item, next);
    if (isRefusal(config)) {
      skipped++;
      return item;
    }
    return { ...item, config };
  });
  const same = items.every((i, k) => i === scene.items[k]);
  return { scene: same ? scene : { ...scene, items }, skipped };
}

/** What `applyRunInterior` did: the modules that took the edit and the ones skipped (counted for the note "N bölümde uygulanamadı"). */
export interface RunInteriorResult {
  scene: SceneDocument;
  applied: number;
  skipped: number;
}

/**
 * 09m2 "Tümü" (§5.5): `edit` applied to every storage module of the run that carries an interior; `reference` (a module id) limits it to the
 * modules of the same shape (bay count and zone count per bay), the others are skipped, as is a module `edit` or `resolveConfig` refuses.
 * Nothing is clamped: a refused module keeps its own interior. When no module took it and one was refused by `resolveConfig`, that refusal is
 * returned (a scene-level reason the editor shows as it does for one module).
 */
export function applyRunInterior(
  scene: SceneDocument,
  templates: TemplateCatalog,
  runId: string,
  edit: (view: InteriorView) => InteriorEdit,
  reference?: string,
): RunInteriorResult | RunRefusal {
  if (!scene.kitchenRuns?.some((r) => r.id === runId)) return { key: 'editor.kitchen.refuse.detached' };
  const members = membersOfRun(scene, runId);
  const viewOf = (item: PlacedItem) => {
    const entry = templates.get(item.productId);
    return item.config && entry ? interiorViewOf(item.config, entry) : null;
  };
  const ref = reference ? members.find((m) => m.id === reference) : undefined;
  const refView = ref ? viewOf(ref) : null;
  if (reference && !refView) return { key: 'editor.kitchen.refuse.detached' };
  let applied = 0;
  let skipped = 0;
  let first: RunRefusal | null = null;
  const items = scene.items.map((item) => {
    if (item.runId !== runId || item.slot !== undefined || !item.config) return item;
    const view = viewOf(item);
    if (!view) return item;
    if (refView && !sameShape(view.interior, refView.interior)) {
      skipped++;
      return item;
    }
    const edited = edit(view);
    if (!edited.ok) {
      skipped++;
      return item;
    }
    if (edited.interior === view.interior) {
      applied++;
      return item;
    }
    const config = reconfigure(templates, item, { ...item.config, interior: edited.interior });
    if (isRefusal(config)) {
      skipped++;
      first ??= config;
      return item;
    }
    applied++;
    return { ...item, config };
  });
  if (applied === 0 && first) return first;
  const same = items.every((i, k) => i === scene.items[k]);
  return { scene: same ? scene : { ...scene, items }, applied, skipped };
}

/**
 * 09m3 (review of 09m2): `preset` in every sütun of the run's bölüm (`moduleId`: only that one) with the smallest declared top cupboard a module
 * needs for it (`withPreset`: a long hang at "Tavana kadar" needs one for its door set). One scene, so one undo step. A bölüm that cannot take
 * the preset even so, or that `resolveConfig` refuses, keeps its own interior and is counted.
 */
export function applyPresetWithTopBox(
  scene: SceneDocument,
  templates: TemplateCatalog,
  runId: string,
  preset: BayPreset,
  moduleId?: string,
): RunInteriorResult | RunRefusal {
  if (!scene.kitchenRuns?.some((r) => r.id === runId)) return { key: 'editor.kitchen.refuse.detached' };
  let applied = 0;
  let skipped = 0;
  let first: RunRefusal | null = null;
  const items = scene.items.map((item) => {
    if (item.runId !== runId || item.slot !== undefined || !item.config || (moduleId && item.id !== moduleId)) return item;
    const entry = templates.get(item.productId);
    if (!entry || !interiorViewOf(item.config, entry)) return item;
    const next = withPreset(templates, item.productId, item.config, preset);
    if (!next) {
      skipped++;
      return item;
    }
    const config = reconfigure(templates, item, next);
    if (isRefusal(config)) {
      skipped++;
      first ??= config;
      return item;
    }
    applied++;
    return { ...item, config };
  });
  if (applied === 0 && first) return first;
  // Nothing applied (every bölüm skipped, or none of the run's bölüm has an interior): the same scene object, so `commitRun` writes no empty undo step.
  return { scene: applied === 0 ? scene : { ...scene, items }, applied, skipped };
}

/**
 * 09m2: which option rows the wardrobe editor's "Görünüm" tab shows for these modules: the glass colour only when a zone front is glass or
 * the sliding panels are mixed with glass (`panelMix` `alt-glass`), the metal colour only when there are metal parts (a sliding frame and
 * track, a hanging rail, a glass pane's frame), so a plain hinged wardrobe is not asked about either.
 */
export function visibleParts(items: readonly Pick<PlacedItem, 'productId' | 'config'>[], templates: TemplateCatalog): { glass: boolean; metal: boolean } {
  let glass = false;
  let metal = false;
  for (const item of items) {
    const entry = templates.get(item.productId);
    if (!item.config || !entry || !isStorageModuleType(entry.moduleType)) continue;
    const zones = interiorViewOf(item.config, entry)?.interior.bays.flatMap((b) => b.zones) ?? [];
    if (item.config.options.panelMix === 'alt-glass' || zones.some((z) => z.front === 'GLASS')) glass = true;
    if (entry.moduleType === 'STORAGE_SLIDING' || zones.some((z) => z.kind === 'HANG')) metal = true;
  }
  return { glass, metal: metal || glass };
}

/** The sizes a chip row offers for a range: its standard values and both ends, sorted (a template with one standard size still offers its limits). */
export function sizeChoices(range: { min: number; max: number; standard?: readonly number[] }): number[] {
  const all = [...(range.standard ?? []), range.min, range.max].map((v) => Math.round(v * 1000) / 1000);
  return [...new Set(all)].filter((v) => v >= range.min - EPS && v <= range.max + EPS).sort((a, b) => a - b);
}

// ───────────────────────────── what a run offers ─────────────────────────────

export interface StorageRunChoices {
  /** Declared option values by key, over every storage member of the run (the union, in declaration order). */
  options: Record<string, (string | number | boolean)[]>;
  /** Height range and standard heights of the run's main template, and its depth ones. */
  height: { min: number; max: number; standard: number[] } | null;
  depth: { min: number; max: number; standard: number[] } | null;
  /** The most common value per option (`mode`) and the height of the run (the tallest member, a filler excluded). */
  current: Record<string, string | number | boolean | undefined>;
  heightNow: number | null;
  depthNow: number | null;
  members: number;
}

const modeOf = <T,>(values: readonly (T | undefined)[]): T | undefined => {
  const counts = new Map<T, number>();
  let best: T | undefined;
  for (const v of values) {
    if (v === undefined) continue;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (best === undefined || n > counts.get(best)!) best = v;
  }
  return best;
};

/** The declared choices of a storage run (what the run sheet's rows offer) and the values it has now; `onlyId`: those of that one bölüm. */
export function storageRunChoices(scene: SceneDocument, templates: TemplateCatalog, runId: string, onlyId?: string): StorageRunChoices {
  const members = membersOfRun(scene, runId).filter((i) => {
    if (onlyId !== undefined && i.id !== onlyId) return false;
    const t = templates.get(i.productId)?.moduleType;
    return !!t && isStorageModuleType(t) && t !== 'STORAGE_FILLER' && t !== 'STORAGE_END_PANEL';
  });
  const options: StorageRunChoices['options'] = {};
  let height: StorageRunChoices['height'] = null;
  let depth: StorageRunChoices['depth'] = null;
  for (const item of members) {
    const entry = templates.get(item.productId)!;
    const payload = entry.revisions.get(item.config!.templateRev);
    if (!payload) continue;
    for (const key of Object.keys(payload.options)) {
      const values = declaredValues(entry, item.config!.templateRev, key);
      if (!values) continue;
      const list = (options[key] ??= []);
      for (const v of values) if (!list.includes(v)) list.push(v);
    }
    const h = payload.params.height;
    const d = payload.params.depth;
    // The intersection of the members' ranges: a value the first member takes but another refuses is not offered.
    height = height ? { min: Math.max(height.min, h.min), max: Math.min(height.max, h.max), standard: height.standard.filter((v) => within(v, h)) } : { min: h.min, max: h.max, standard: [...(h.standard ?? [])] };
    depth = depth ? { min: Math.max(depth.min, d.min), max: Math.min(depth.max, d.max), standard: depth.standard.filter((v) => within(v, d)) } : { min: d.min, max: d.max, standard: [...(d.standard ?? [])] };
  }
  const current: StorageRunChoices['current'] = {};
  for (const key of Object.keys(options)) current[key] = modeOf(members.map((i) => i.config!.options[key] as string | number | boolean | undefined));
  return {
    options,
    height: height && height.min <= height.max ? height : null,
    depth: depth && depth.min <= depth.max ? depth : null,
    current,
    heightNow: members.length ? Math.max(...members.map((i) => i.config!.height)) : null,
    depthNow: modeOf(members.map((i) => i.config!.depth)) ?? null,
    members: members.length,
  };
}

/** Whether every member of the run sits at the lowest ceiling over its footprint (the "Tavana kadar" chip is on). */
export function runFitsCeiling(scene: SceneDocument, room: RoomDocument, templates: TemplateCatalog, runId: string): boolean {
  const members = membersOfRun(scene, runId).filter((i) => {
    const t = templates.get(i.productId)?.moduleType;
    return !!t && isStorageModuleType(t);
  });
  if (!members.length) return false;
  return members.every((i) => {
    const entry = templates.get(i.productId);
    if (!entry) return false;
    const payload = entry.revisions.get(i.config!.templateRev);
    if (!payload) return false;
    const headroom = storageHeadroom(room, { position: i.position, rotationY: i.rotationY }, { width: i.config!.width, depth: i.config!.depth });
    const fitted = fitToCeiling(entry, i.config!, headroomFor(payload, headroom));
    return 'config' in fitted && Math.abs(fitted.config.height - i.config!.height) < EPS && fitted.config.options.topBox === i.config!.options.topBox;
  });
}

/**
 * The cards of step 3: "standard" first, then the family's presets that at least one planned module takes (the template's kinds, the zone
 * limit and the module's size decide: a preset every module refuses is not shown, so no card leads to "left standard").
 */
export function creationPresetsFor<M extends PlannedLike>(family: StorageFamily, members: readonly M[], templates: TemplateCatalog): CreationPreset[] {
  const withInterior = members.filter((m) => {
    const entry = templates.get(m.productId);
    return !!entry && !!interiorViewOf(m.config, entry);
  });
  return ['standard', ...CREATION_PRESETS[family].filter((p) => withInterior.length > 0 && applyCreationPreset(withInterior, templates, p).skipped < withInterior.length)];
}
