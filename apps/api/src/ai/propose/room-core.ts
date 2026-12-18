import { pointInPolygon } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { isFloorObjectCategory } from './capacity';
import { curtainWindows } from './code-placed';
import { AI_MAX_NEW_ITEMS, MAX_BRIEF_SLOTS } from './slots';
import type { Brief, BriefSlot } from './stages/brief';
import { isOpeningCategory, isSurfaceCategory, SURFACE_CATEGORIES } from './vocabulary';

/**
 * RD-4 (env `AI_ROOM_COMPLETENESS=on`, FULL_ROOM only): what a complete, livable room of each type holds. Used twice: the brief prompt's
 * static CORE table (`coreTable`, flag-on prefix only) and the server's deterministic backfill (`backfillCore`) that appends a
 * missing core category after the model's brief is parsed. Every slug is a leaf of the category tree (`room-core.spec.ts` checks).
 *
 * An entry is satisfied when any of `add` / `also` is already present (existing item, pinned product or planned slot); the server adds
 * the first `add` category that has a live product (`availableCategories`). A finish entry (`target`) is satisfied by any planned or
 * pinned surface for that target. Doors and windows are never core. Rooms without an entry (kitchen, bathroom, ...) are left alone.
 */
export interface CoreEntry {
  /** Categories the server may add, in order of preference. */
  add: readonly string[];
  /** More categories that already satisfy the entry. */
  also?: readonly string[];
  /** A surface finish entry: the target it serves (the slot gets `surfaceTarget` WALL / FLOOR). */
  target?: 'WALL' | 'FLOOR';
  /** Instances to add (default 1) and the least worth adding when the floor budget is short (default `count`). */
  count?: number;
  min?: number;
  /** Only when the room has a window that can take a curtain. */
  needsWindow?: boolean;
}

const WALL: CoreEntry = { add: ['boya', 'duvar-kagidi'], target: 'WALL' };
const FLOOR: CoreEntry = { add: ['parke'], target: 'FLOOR' };
const CEILING_LIGHT: CoreEntry = { add: ['plafonyer', 'avize-sarkit'], also: ['spot', 'ray-spot', 'panel-armatur'] };
const CURTAIN: CoreEntry = { add: ['perde'], also: ['stor'], needsWindow: true };
const RUG: CoreEntry = { add: ['hali'] };
const FLOOR_LAMP: CoreEntry = { add: ['lambader'], also: ['masa-lambasi'] };

/** Most important first: the backfill stops at the first limit it meets. */
export const ROOM_CORE: Readonly<Partial<Record<Brief['roomType'], readonly CoreEntry[]>>> = Object.freeze({
  LIVING: [
    { add: ['kanepe', 'moduler-kanepe'], also: ['set'] }, WALL, FLOOR, { add: ['tv-unitesi'] }, { add: ['sehpa'] },
    { add: ['berjer', 'koltuk', 'armut-koltuk'] }, RUG, CEILING_LIGHT, CURTAIN, FLOOR_LAMP,
  ],
  BEDROOM: [{ add: ['yatak'] }, WALL, FLOOR, { add: ['komodin'] }, { add: ['gardirop'] }, RUG, CEILING_LIGHT, CURTAIN, FLOOR_LAMP],
  DINING: [{ add: ['yemek-masasi'] }, { add: ['sandalye'], count: 4, min: 2 }, WALL, FLOOR, RUG, CEILING_LIGHT, CURTAIN, { add: ['konsol-dresuar', 'vitrin'] }],
  OFFICE: [{ add: ['calisma-masasi'] }, { add: ['calisma-koltugu'] }, WALL, FLOOR, { add: ['kitaplik'] }, CEILING_LIGHT, CURTAIN],
  STUDY: [{ add: ['calisma-masasi'] }, { add: ['calisma-koltugu'] }, WALL, FLOOR, { add: ['kitaplik'] }, CEILING_LIGHT, CURTAIN],
  ENTRANCE: [WALL, FLOOR, { add: ['ayakkabilik-portmanto'] }, CEILING_LIGHT],
  HALLWAY: [WALL, FLOOR, CEILING_LIGHT],
});

const entryLabel = (e: CoreEntry): string => `${e.add.join('|')}${e.target ? `:${e.target}` : ''}${e.needsWindow ? ' (only with a window)' : ''}${e.count && e.count > 1 ? ` x${e.count}` : ''}`;

/** The static CORE table of the flag-on brief prefix (byte-stable: depends only on `ROOM_CORE`). */
export const coreTable = (): string =>
  Object.entries(ROOM_CORE).map(([type, list]) => `${type}: ${list!.map(entryLabel).join(', ')}`).join('\n');

export interface BackfillInput {
  room: RoomDocument;
  /** Category slugs of the scene's existing items. */
  existingCategories: ReadonlySet<string>;
  pinnedCategories: ReadonlySet<string>;
  /** Object items the proposal may add (after the pinned products; null = no limit besides `AI_MAX_NEW_ITEMS`). */
  maxNewItems: number | null;
  /** `capacity.floorItems` (null = unknown, no floor limit). */
  floorItems: number | null;
  /** Categories with at least one live product; absent or empty = unknown, nothing is filtered. */
  availableCategories?: readonly string[];
  /** RD-4 fix: categories the user forbade (typed `excluded` plus the text parse); never added, whatever the room type's core says. */
  excludedCategories?: ReadonlySet<string>;
  /** RD-4 fix: surfaces the user wants kept ("zemini koru", "duvara dokunma"); no finish slot is added for them. */
  keptSurfaces?: ReadonlySet<string>;
  /**
   * RD-4 fix: surfaces that already carry a chosen finish product in the starting scene. The backfill only fills what is bare: it never
   * replaces an existing finish (the model's own surface slots still can, when the user asked for finishes or redesigns the room).
   */
  finishedSurfaces?: ReadonlySet<string>;
}

export interface BackfillResult {
  brief: Brief;
  /** Counts only (trace): categories added, and entries skipped by reason. */
  added: { category: string; count: number }[];
  skipped: { present: number; noWindow: number; unavailable: number; floorFull: number; itemsFull: number; slotsFull: number; excluded?: number; existingFinish?: number; narrow?: number; furnished?: number };
}

/** Maximum existing items for a room to still count as empty / near-empty (eligible for core backfill without an explicit whole-room cue). */
export const NEAR_EMPTY_MAX_ITEMS = 1;

/**
 * RD-4 fix: decides whether core backfill is gated off for this request.
 * - `'narrow'`: the user asked for specific item(s) only; never backfill.
 * - `'furnished'`: the room is already furnished (`existingItemCount > NEAR_EMPTY_MAX_ITEMS`) and the user did not ask for an explicit
 *   whole-room (re)design (`scope.wholeRoom`); never backfill unsolicited categories (e.g. ceiling lights).
 * - `null`: backfill may run (empty/near-empty room OR explicit whole-room cue).
 */
export function backfillGateReason(scope: { narrow: boolean; wholeRoom: boolean }, existingItemCount: number): 'narrow' | 'furnished' | null {
  if (scope.narrow) return 'narrow';
  if (existingItemCount > NEAR_EMPTY_MAX_ITEMS && !scope.wholeRoom) return 'furnished';
  return null;
}

/**
 * RD-4: appends every missing core category of the brief's room type as a low-priority, unnamed slot. Deterministic and pure. Never
 * adds what exists, is pinned or is planned; never exceeds `maxNewItems`, the brief slot cap or `capacity.floorItems` (planned floor
 * objects + pinned; the existing furniture is already subtracted from the capacity); a curtain needs a window; a category without a
 * live product is replaced by the next listed one or skipped.
 */
export function backfillCore(brief: Brief, input: BackfillInput): BackfillResult {
  const skipped: BackfillResult["skipped"] = { present: 0, noWindow: 0, unavailable: 0, floorFull: 0, itemsFull: 0, slotsFull: 0 };
  const entries = ROOM_CORE[brief.roomType];
  if (!entries) return { brief, added: [], skipped };
  const live = input.availableCategories?.length ? new Set(input.availableCategories) : null;
  const slots: BriefSlot[] = [...brief.slots];
  const isItem = (s: BriefSlot) => !isSurfaceCategory(s.category) && !isOpeningCategory(s.category) && !input.pinnedCategories.has(s.category);
  let items = slots.filter(isItem).reduce((n, s) => n + s.count, 0);
  let floor = slots.filter((s) => isItem(s) && isFloorObjectCategory(s.category)).reduce((n, s) => n + s.count, 0)
    + [...input.pinnedCategories].filter(isFloorObjectCategory).length;
  const itemLimit = Math.min(AI_MAX_NEW_ITEMS, input.maxNewItems ?? AI_MAX_NEW_ITEMS);
  const hasWindow = curtainWindows(input.room).length > 0;
  const surfaceTargets = new Set<string>();
  for (const s of slots) {
    const target = effectiveSurfaceTarget(s);
    if (target) surfaceTargets.add(target);
  }
  const planned = new Set(slots.map((s) => s.category));
  const added: BackfillResult['added'] = [];

  for (const e of entries) {
    const names = [...e.add, ...(e.also ?? [])];
    const present = e.target
      ? surfaceTargets.has(e.target) || names.some((n) => input.pinnedCategories.has(n))
      : names.some((n) => planned.has(n) || input.existingCategories.has(n) || input.pinnedCategories.has(n));
    if (present) { skipped.present += 1; continue; }
    // RD-4 fix: the user's scope wins over completeness.
    if (e.target ? input.keptSurfaces?.has(e.target) || e.add.every((c) => input.excludedCategories?.has(c)) : e.add.every((c) => input.excludedCategories?.has(c))) {
      skipped.excluded = (skipped.excluded ?? 0) + 1; continue;
    }
    if (e.target && input.finishedSurfaces?.has(e.target)) { skipped.existingFinish = (skipped.existingFinish ?? 0) + 1; continue; }
    if (e.needsWindow && !hasWindow) { skipped.noWindow += 1; continue; }
    const category = e.add.find((c) => (!live || live.has(c)) && !input.excludedCategories?.has(c));
    if (!category) { skipped.unavailable += 1; continue; }
    if (slots.length >= MAX_BRIEF_SLOTS) { skipped.slotsFull += 1; continue; }
    let count = 1;
    if (!e.target) {
      count = e.count ?? 1;
      if (isFloorObjectCategory(category)) {
        count = Math.min(count, (input.floorItems ?? Infinity) - floor);
        if (count < (e.min ?? e.count ?? 1)) { skipped.floorFull += 1; continue; }
      }
      count = Math.min(count, itemLimit - items);
      if (count < (e.min ?? e.count ?? 1)) { skipped.itemsFull += 1; continue; }
      items += count;
      if (isFloorObjectCategory(category)) floor += count;
    }
    slots.push({
      category, surfaceTarget: e.target ?? 'NONE', count: count as BriefSlot['count'], priority: 2, mustHave: false, named: false, colours: [],
    });
    planned.add(category);
    if (e.target) surfaceTargets.add(e.target);
    added.push({ category, count });
  }
  return { brief: added.length ? { ...brief, slots } : brief, added, skipped };
}

// ── RD-4 fix B: a rug (or other big flat floor item) that cannot lie inside the room ─────────────────────────────────────────

/** Margin kept free on each side of a rug (m). */
export const RUG_MARGIN_M = 0.3;
const GRID_STEP = 0.1;

/**
 * An occupancy grid of the room polygon (0.1 m cells, cell centre inside the polygon) with prefix sums: `fits(w, d)` is true when an
 * axis-aligned `w` x `d` rectangle (either orientation) lies entirely on cells inside the room. Walls' thickness, columns and furniture
 * are not subtracted (a rug may lie under furniture); a rotated room is judged on its own axes, which is conservative.
 */
export function roomRectFit(room: RoomDocument): (w: number, d: number) => boolean {
  const poly = room.floorPolygon;
  const xs = poly.map((p) => p[0]); const zs = poly.map((p) => p[1]);
  const x0 = Math.min(...xs); const z0 = Math.min(...zs);
  const nx = Math.max(1, Math.ceil((Math.max(...xs) - x0) / GRID_STEP)); const nz = Math.max(1, Math.ceil((Math.max(...zs) - z0) / GRID_STEP));
  const sum = new Int32Array((nx + 1) * (nz + 1));
  const at = (i: number, j: number) => j * (nx + 1) + i;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const inside = pointInPolygon([x0 + (i + 0.5) * GRID_STEP, z0 + (j + 0.5) * GRID_STEP], poly) ? 1 : 0;
    sum[at(i + 1, j + 1)] = inside + sum[at(i, j + 1)]! + sum[at(i + 1, j)]! - sum[at(i, j)]!;
  }
  const full = (w: number, d: number): boolean => {
    const cw = Math.ceil(w / GRID_STEP - 1e-9); const cd = Math.ceil(d / GRID_STEP - 1e-9);
    if (cw > nx || cd > nz) return false;
    for (let j = 0; j + cd <= nz; j++) for (let i = 0; i + cw <= nx; i++) {
      if (sum[at(i + cw, j + cd)]! - sum[at(i, j + cd)]! - sum[at(i + cw, j)]! + sum[at(i, j)]! === cw * cd) return true;
    }
    return false;
  };
  return (w, d) => full(w, d) || full(d, w);
}

/**
 * RD-4 fix B (flag-gated by the caller): keeps the rug candidates whose footprint plus `RUG_MARGIN_M` per side fits the room. When none
 * fits (or the slot is not a rug) the pool is returned unchanged: a slot is never emptied by this filter.
 */
export function filterRugsThatFit<T extends { kind: string; dimsM?: readonly number[] }>(
  category: string, pool: readonly T[], fits: (w: number, d: number) => boolean,
): T[] {
  if (category !== 'hali') return [...pool];
  const ok = pool.filter((c) => c.kind !== 'OBJECT' || !c.dimsM || fits(c.dimsM[0]! + 2 * RUG_MARGIN_M, c.dimsM[1]! + 2 * RUG_MARGIN_M));
  return ok.length > 0 ? ok : [...pool];
}

/** RD-4: living-room rugs that read as a doormat. Longer side at least this (m) ... */
export const RUG_MIN_LONG_M = 1.9;
/** ... shorter side at least this (m) ... */
export const RUG_MIN_SHORT_M = 1.4;
/** ... and the longer side at least this share of the sofa's width when it is known. */
export const RUG_SOFA_SHARE = 0.8;

/**
 * RD-4: the rug pool of a slot: rugs that fit the room first (`filterRugsThatFit`'s test, strictly), then, for `sized` (a living room),
 * rugs sized to the seating group: longer side >= max(1.9 m, 0.8 x sofa width), shorter side >= 1.4 m. A step that would empty the pool
 * is skipped (size is only applied when a fitting alternative remains; no fitting rug keeps the original pool).
 */
export function selectRugs<T extends { kind: string; dimsM?: readonly number[] }>(
  category: string, pool: readonly T[], fits: (w: number, d: number) => boolean, sized?: { sofaWidthM?: number },
): T[] {
  if (category !== 'hali') return [...pool];
  const fitting = pool.filter((c) => c.kind !== 'OBJECT' || !c.dimsM || fits(c.dimsM[0]! + 2 * RUG_MARGIN_M, c.dimsM[1]! + 2 * RUG_MARGIN_M));
  if (fitting.length === 0) return [...pool];
  if (!sized) return fitting;
  const long = Math.max(RUG_MIN_LONG_M, (sized.sofaWidthM ?? 0) * RUG_SOFA_SHARE);
  const big = fitting.filter((c) => c.kind !== 'OBJECT' || !c.dimsM
    || (Math.max(c.dimsM[0]!, c.dimsM[1]!) >= long - 1e-9 && Math.min(c.dimsM[0]!, c.dimsM[1]!) >= RUG_MIN_SHORT_M - 1e-9));
  return big.length > 0 ? big : fitting;
}

/**
 * Effective surface target of a brief slot, matching `planSlots` in `slots.ts`: `ACCENT_WALL` resolves to `WALL`, and `NONE` or an
 * invalid target for the surface category coerces to `SURFACE_CATEGORIES[category][0]`. Returns `undefined` for non-surface slots.
 */
export function effectiveSurfaceTarget(slot: Pick<BriefSlot, 'category' | 'surfaceTarget'>): 'FLOOR' | 'WALL' | 'CEILING' | undefined {
  const allowed = SURFACE_CATEGORIES[slot.category];
  if (!allowed) return undefined;
  const wanted = slot.surfaceTarget === 'ACCENT_WALL' ? 'WALL' : slot.surfaceTarget === 'NONE' ? undefined : slot.surfaceTarget;
  return (wanted && allowed.includes(wanted) ? wanted : allowed[0]) as 'FLOOR' | 'WALL' | 'CEILING';
}

/**
 * RD-4 fix: removes every slot that breaks the user's scope — an excluded category or a surface slot whose effective target
 * (matching `planSlots` coercion) is a kept surface. The model cannot bypass exclusions or kept-surface locks via `named: true` or
 * `surfaceTarget: 'NONE'`. When every slot is dropped, returns `{ ...brief, slots: [] }` so `backfillCore` (when `!scope.narrow`)
 * can still populate valid in-scope core slots without keeping forbidden ones. Pure.
 */
export function dropOutOfScopeSlots(brief: Brief, scope: { excludedCategories: ReadonlySet<string>; keptSurfaces: ReadonlySet<string> }): { brief: Brief; dropped: number } {
  const out = (s: BriefSlot) => {
    if (scope.excludedCategories.has(s.category)) return true;
    const target = effectiveSurfaceTarget(s);
    return target !== undefined && scope.keptSurfaces.has(target);
  };
  const slots = brief.slots.filter((s) => !out(s));
  const dropped = brief.slots.length - slots.length;
  return dropped > 0 ? { brief: { ...brief, slots }, dropped } : { brief, dropped: 0 };
}

/**
 * RD-4: removes the brief's slots whose category has no live product (`available` = categories with at least one), unless the user
 * named it (a named slot stays, so the response says why it is unplaced). Absent or empty `available` = unknown, nothing is removed.
 * Pure; returns the same brief object when nothing goes.
 */
export function dropUnavailableSlots(brief: Brief, available: readonly string[] | undefined): { brief: Brief; dropped: number } {
  if (!available?.length) return { brief, dropped: 0 };
  const live = new Set(available);
  const slots = brief.slots.filter((s) => s.named || live.has(s.category));
  const dropped = brief.slots.length - slots.length;
  // A brief must keep at least one slot (the schema's min(1)); an all-unavailable brief is left as the model wrote it.
  return slots.length > 0 && dropped > 0 ? { brief: { ...brief, slots }, dropped } : { brief, dropped: 0 };
}

/**
 * RD-4: size sanity of candidates whose catalogue category is sometimes misfiled (a 1.8 x 0.9 x 0.75 m dining table under `sehpa`).
 * Small and documented: coffee table <= 0.55 m high and <= 1.5 m long; side table <= 0.75 m high; TV unit <= 0.9 m high. No other
 * envelope exists in the pipeline to reuse (`candidate-query` only checks room and opening fit).
 */
export const SIZE_ENVELOPES: Readonly<Record<string, { maxHeightM?: number; maxLongM?: number }>> = Object.freeze({
  sehpa: { maxHeightM: 0.55, maxLongM: 1.5 },
  'yan-sehpa': { maxHeightM: 0.75 },
  'tv-unitesi': { maxHeightM: 0.9 },
});

/** Keeps the candidates inside the category's envelope; the pool is returned unchanged when none (or the category has no envelope). */
export function filterBySizeEnvelope<T extends { kind: string; dimsM?: readonly number[] }>(category: string, pool: readonly T[]): T[] {
  const env = SIZE_ENVELOPES[category];
  if (!env) return [...pool];
  const ok = pool.filter((c) => c.kind !== 'OBJECT' || !c.dimsM
    || ((env.maxHeightM === undefined || c.dimsM[2]! <= env.maxHeightM + 1e-9) && (env.maxLongM === undefined || Math.max(c.dimsM[0]!, c.dimsM[1]!) <= env.maxLongM + 1e-9)));
  return ok.length > 0 ? ok : [...pool];
}
