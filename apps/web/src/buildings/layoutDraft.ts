import {
  PLACEMENT_HISTORY_CAP,
  closeFootprint,
  createUnitPlacementHistory,
  homeFramePolygons,
  placeOutline,
  placementCanUndo,
  placementCommit,
  placementMoved,
  placementNormaliseAngle,
  placementUndo,
  unionOutlines,
  unitPlacementBase,
  unitPlacementOf,
  unitPoseOf,
  type ClosedFootprint,
  type MultiPoly2,
  type PlacementDraft,
  type PlacementHistory,
  type PlacementPose,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { BuildingUnit, PlacementItem, UnitMapping } from './buildings.api';

/**
 * R3-7 (docs/tasks/mobile/P3-8a-building-model.md, Rev 3): the draft, history and start pose of the building layout mode. Pure; no DOM, no
 * network. The engine does the geometry (`unitSnap.ts`, `placementDraft.ts`, `buildingMassing.ts`); this file only adds what the layout
 * needs around it:
 *
 * - THE DRAFT is `placementDraft`'s own: home id -> pose `(x, z, rotationY) = (bx, bz, bRotationY)`; only the units the user touched are in it.
 *   `PlacementDraft` cannot say "not placed", so an unplace is the reserved key `clear:<homeId>` (a zero pose, never read as one): it
 *   means "this unit goes back to unplaced" and is only ever written for a unit that has a stored placement. Pose and clear key never coexist.
 * - THE HISTORY is the engine's (`createUnitPlacementHistory`, 100 steps, nudge coalescing) plus a redo stack kept here.
 * - THE BASES: the `updatedAt` a unit had when it first got a draft entry. A refetch while the draft is open does not move it, so a unit
 *   somebody else changed meanwhile answers 409 on save instead of being overwritten.
 * - THE BATCH BODY (`layoutItems`) is the changed units only: `placementMoved` over the stored placements (a pose equal to the stored one is
 *   no move) plus a `null` for each clear key.
 */

export type LayoutUnit = Pick<BuildingUnit, 'homeId' | 'placement' | 'updatedAt' | 'removed' | 'mappings'>;

export const CLEAR_PREFIX = 'clear:';
export const clearKey = (homeId: string): string => `${CLEAR_PREFIX}${homeId}`;
const ZERO: PlacementPose = { x: 0, z: 0, rotationY: 0 };

/** The pose a unit has with the draft laid over it; null = not placed (stored unplaced, or cleared in the draft). */
export function effectivePose(unit: Pick<LayoutUnit, 'homeId' | 'placement'>, draft: PlacementDraft): PlacementPose | null {
  const entry = draft[unit.homeId];
  if (entry) return entry;
  if (draft[clearKey(unit.homeId)]) return null;
  return unit.placement ? unitPoseOf(unit.placement) : null;
}

/** The draft with `pose` for the unit (it is placed there; a clear key goes). */
export function draftPose(draft: PlacementDraft, homeId: string, pose: PlacementPose): PlacementDraft {
  const { [clearKey(homeId)]: _cleared, ...rest } = draft;
  return { ...rest, [homeId]: pose };
}

/** The draft with the unit unplaced: a clear key for a unit that has a stored placement, no entry at all for one that has none. */
export function draftClear(draft: PlacementDraft, unit: Pick<LayoutUnit, 'homeId' | 'placement'>): PlacementDraft {
  const { [unit.homeId]: _pose, [clearKey(unit.homeId)]: _cleared, ...rest } = draft;
  return unit.placement ? { ...rest, [clearKey(unit.homeId)]: ZERO } : rest;
}

const draftHomeId = (key: string): string => (key.startsWith(CLEAR_PREFIX) ? key.slice(CLEAR_PREFIX.length) : key);
const liveUnits = (units: readonly LayoutUnit[]) => units.filter((u) => !u.removed);
const baseOf = (units: readonly LayoutUnit[]) => unitPlacementBase(liveUnits(units).map((u) => ({ id: u.homeId, placement: u.placement })));

// ───────────────────────── state ─────────────────────────

export interface LayoutState {
  history: PlacementHistory;
  /** Undone drafts, the last one is the next redo. A commit clears it. */
  future: PlacementDraft[];
  /** Home id -> the unit's `updatedAt` when it first got a draft entry (see the module comment). */
  bases: Readonly<Record<string, string>>;
}

/** `bases` follows the draft: kept for a unit that still has an entry, taken from the unit when the entry is new, forgotten when it is gone. */
function reconcile(state: LayoutState, units: readonly LayoutUnit[]): LayoutState {
  const byId = new Map(units.map((u) => [u.homeId, u]));
  const bases: Record<string, string> = {};
  for (const key of Object.keys(state.history.present)) {
    const id = draftHomeId(key);
    const kept = state.bases[id];
    const base = kept ?? byId.get(id)?.updatedAt;
    if (base !== undefined) bases[id] = base;
  }
  return { ...state, bases };
}

export function createLayoutState(units: readonly LayoutUnit[], draft: PlacementDraft = {}, bases: Readonly<Record<string, string>> = {}): LayoutState {
  const history = createUnitPlacementHistory(liveUnits(units).map((u) => ({ id: u.homeId, placement: u.placement })), draft);
  return reconcile({ history, future: [], bases }, units);
}

/** The history with the stored placements of `units` as its base (a refetch may have moved them; the base is what "unchanged" is measured against). */
const rebased = (state: LayoutState, units: readonly LayoutUnit[]): PlacementHistory => ({ ...state.history, base: baseOf(units) });

/** One gesture (a drop, a turn, a nudge burst, an unplace, a place) as one history step; a draft that changes nothing is no step. */
export function layoutCommit(state: LayoutState, units: readonly LayoutUnit[], next: PlacementDraft, options: { at: number; nudge?: boolean }): LayoutState {
  const input = rebased(state, units);
  const history = placementCommit(input, next, options);
  if (history === input) return state;
  return reconcile({ history, future: [], bases: state.bases }, units);
}

export const layoutCanUndo = (state: LayoutState): boolean => placementCanUndo(state.history);
export const layoutCanRedo = (state: LayoutState): boolean => state.future.length > 0;

export function layoutUndo(state: LayoutState, units: readonly LayoutUnit[]): LayoutState {
  if (!layoutCanUndo(state)) return state;
  return reconcile({ ...state, history: placementUndo(rebased(state, units)), future: [...state.future, state.history.present] }, units);
}

export function layoutRedo(state: LayoutState, units: readonly LayoutUnit[]): LayoutState {
  const next = state.future[state.future.length - 1];
  if (!next) return state;
  const past = [...state.history.past, state.history.present];
  if (past.length > PLACEMENT_HISTORY_CAP) past.splice(0, past.length - PLACEMENT_HISTORY_CAP);
  return reconcile({ ...state, history: { ...rebased(state, units), past, present: next, nudgedAt: null }, future: state.future.slice(0, -1) }, units);
}

const pruned = (draft: PlacementDraft, keep: (homeId: string) => boolean): PlacementDraft =>
  Object.fromEntries(Object.entries(draft).filter(([key]) => keep(draftHomeId(key))));

/**
 * Follows a new read of the units: the history's base (the stored placements) is refreshed and entries of units that are gone or removed
 * are dropped from the present, the steps and the redo stack. A draft entry for a unit that still exists keeps its recorded base.
 */
export function syncLayout(state: LayoutState, units: readonly LayoutUnit[]): LayoutState {
  const live = new Set(liveUnits(units).map((u) => u.homeId));
  const keep = (id: string) => live.has(id);
  const history: PlacementHistory = { ...state.history, base: baseOf(units), past: state.history.past.map((d) => pruned(d, keep)), present: pruned(state.history.present, keep) };
  return reconcile({ ...state, history, future: state.future.map((d) => pruned(d, keep)) }, units);
}

/** A 409 / 404 named these units: their draft is dropped (pose and clear key); the rest stays, with a fresh history (undo cannot bring them back). */
export function dropLayoutUnits(state: LayoutState, units: readonly LayoutUnit[], homeIds: readonly string[]): LayoutState {
  const drop = new Set(homeIds);
  const present = pruned(state.history.present, (id) => !drop.has(id));
  const bases = Object.fromEntries(Object.entries(state.bases).filter(([id]) => !drop.has(id)));
  return createLayoutState(units, present, bases);
}

/**
 * The batch body of the draft: the units it really changes, in the order of `units`. `baseUpdatedAt` is the base recorded when the unit
 * first got an entry (the unit's current `updatedAt` when none was recorded). Rotations go out in (-pi, pi].
 */
export function layoutItems(units: readonly LayoutUnit[], draft: PlacementDraft, bases: Readonly<Record<string, string>>): PlacementItem[] {
  const lived = liveUnits(units);
  const moved = new Map(placementMoved(unitPlacementBase(lived.map((u) => ({ id: u.homeId, placement: u.placement }))), draft).map((m) => [m.spaceId, m.to]));
  const items: PlacementItem[] = [];
  for (const unit of lived) {
    const to = moved.get(unit.homeId);
    const baseUpdatedAt = bases[unit.homeId] ?? unit.updatedAt;
    if (to) items.push({ homeId: unit.homeId, baseUpdatedAt, placement: unitPlacementOf({ ...to, rotationY: placementNormaliseAngle(to.rotationY) }) });
    else if (unit.placement && draft[clearKey(unit.homeId)]) items.push({ homeId: unit.homeId, baseUpdatedAt, placement: null });
  }
  return items;
}

// ───────────────────────── geometry ─────────────────────────

/** A unit's outline on the shown level with the pose it has now. */
export interface PlacedOutline {
  outline: MultiPoly2;
  pose: PlacementPose;
}

/** The unit's home-frame outline in the building frame. */
export const placedRings = (outline: MultiPoly2, pose: PlacementPose): MultiPoly2 => placeOutline(outline, { bx: pose.x, bz: pose.z, bRotationY: pose.rotationY });

export interface Box {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** Bounding box of every vertex of the multi-polygons; null when there is none. */
export function boxOfOutlines(outlines: readonly MultiPoly2[]): Box | null {
  let box: Box | null = null;
  for (const mp of outlines) {
    for (const poly of mp) {
      for (const ring of poly) {
        for (const [x, z] of ring) {
          if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
          box = box ? { minX: Math.min(box.minX, x), minZ: Math.min(box.minZ, z), maxX: Math.max(box.maxX, x), maxZ: Math.max(box.maxZ, z) } : { minX: x, minZ: z, maxX: x, maxZ: z };
        }
      }
    }
  }
  return box;
}

/** Whole millimetres (and never -0): the stored pose of a start placement is a clean number. */
const mm = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/**
 * The start pose of a newly placed unit (Rev 3 decision 15), as built:
 * - rotation: `rotationY` as given (the caller passes `defaultUnitRotation(home)` = `-homeViewAngle`, which squares the walls to the grid);
 * - an EMPTY level (no placed unit on it): the home origin goes to the building origin, `(0, 0)`;
 * - otherwise the unit's outline, turned by that rotation, goes 2 m to the right of the bounding box of the level's current footprints
 *   (its left edge at their right edge + 2 m) with its top edge on theirs (its minimal z = their minimal z); millimetres.
 * `others` are the units on the level as they are now (draft included); `outline` is the unit's home-frame outline on that level.
 */
export function startPose(outline: MultiPoly2, rotationY: number, others: readonly PlacedOutline[]): PlacementPose {
  const own = boxOfOutlines([placeOutline(outline, { bx: 0, bz: 0, bRotationY: rotationY })]);
  const level = boxOfOutlines(others.map((o) => placedRings(o.outline, o.pose)));
  if (!own || !level) return { x: 0, z: 0, rotationY };
  return { x: mm(level.maxX + START_GAP - own.minX), z: mm(level.minZ - own.minZ), rotationY };
}
/** The gap between the current footprints and a newly placed unit, metres. */
export const START_GAP = 2;

/** The part of a `GET /homes/:id` the footprint of a unit needs. */
export interface FootprintHome {
  spaces: readonly { levelId: string; placed: boolean; kind: string; roomType: string | null; x: number; z: number; rotationY: number; room: { floorPolygon: unknown } }[];
}

/**
 * The unit's closed outline per BUILDING level, computed on the client the way the API does for `GET …/footprints` (placed, indoor
 * spaces; `homeFramePolygons` then `closeFootprint`; home levels mapped to the same building level are unioned). Needed for a unit
 * that is not placed yet, which the footprints endpoint leaves out. A level without rooms has no entry.
 */
export function unitOutlinesByLevel(home: FootprintHome, mappings: readonly UnitMapping[]): Map<string, MultiPoly2> {
  const parts = new Map<string, ClosedFootprint[]>();
  for (const m of mappings) {
    const rows = home.spaces
      .filter((s) => s.levelId === m.homeLevelId && s.placed && s.kind !== 'OUTDOOR' && s.roomType !== 'OUTDOOR')
      .map((s) => ({ floorPolygon: s.room.floorPolygon, x: s.x, z: s.z, rotationY: s.rotationY }));
    const closed = closeFootprint(homeFramePolygons(rows));
    if (closed.outline.length > 0) parts.set(m.buildingLevelId, [...(parts.get(m.buildingLevelId) ?? []), closed]);
  }
  return new Map([...parts].map(([levelId, list]) => [levelId, unionOutlines(list).outline]));
}

// ───────────────────────── the view ─────────────────────────

export interface View {
  minX: number;
  minZ: number;
  width: number;
  height: number;
}

/** Room around the footprints to drag into, metres. */
export const VIEW_PAD = 4;
const EMPTY_VIEW: View = { minX: -VIEW_PAD, minZ: -VIEW_PAD, width: 24, height: 16 };

/** The SVG viewBox for the placed units: their bounding box plus `VIEW_PAD` on every side (never smaller than 12 x 8 m). */
export function layoutView(placed: readonly PlacedOutline[]): View {
  const box = boxOfOutlines(placed.map((p) => placedRings(p.outline, p.pose)));
  if (!box) return EMPTY_VIEW;
  const width = Math.max(box.maxX - box.minX + 2 * VIEW_PAD, 12);
  const height = Math.max(box.maxZ - box.minZ + 2 * VIEW_PAD, 8);
  // millimetres: the viewBox attribute then holds exactly the numbers the pointer map uses
  return { minX: mm((box.minX + box.maxX) / 2 - width / 2), minZ: mm((box.minZ + box.maxZ) / 2 - height / 2), width: mm(width), height: mm(height) };
}

export interface ClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Pixels per metre of an SVG with `viewBox = view` drawn in `rect` (`preserveAspectRatio="xMidYMid meet"`); 0 when the box has no size. */
export function planScale(rect: ClientRect, view: View): number {
  return rect.width > 0 && rect.height > 0 && view.width > 0 && view.height > 0 ? Math.min(rect.width / view.width, rect.height / view.height) : 0;
}

/**
 * A pointer position (client pixels) in the building frame. The same affine map as `getScreenCTM().inverse()` for an SVG that is a
 * plain box (no transform), worked out from the box and the viewBox, so it needs nothing the DOM of a test lacks; null when the box has no size.
 */
export function clientToPlan(rect: ClientRect, view: View, clientX: number, clientY: number): Vec2 | null {
  const s = planScale(rect, view);
  if (!(s > 0)) return null;
  const offsetX = (rect.width - view.width * s) / 2;
  const offsetY = (rect.height - view.height * s) / 2;
  return [view.minX + (clientX - rect.left - offsetX) / s, view.minZ + (clientY - rect.top - offsetY) / s];
}
