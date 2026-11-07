import type { LayoutInput } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { CAPACITY_RULE, isFloorObjectCategory, roomCapacity, type CapacityRule, type RoomCapacity } from '../../../src/ai/propose/capacity';
import { instanceOfId, withoutInstances, type SlotMeta } from './density-sim';
import type { LayoutCaptureFile } from './layout-capture';

/**
 * AI-07 E10e-a (spec 4.6.5.2, re-review R2): the capacity guard G1 simulated on a captured corpus ($0). Owner decision 5
 * (2026-11-01): the guard never ships (no requested item is removed); `capacityGuard` lives here, eval-only, as evidence tooling.
 * It is the arithmetic the guard would have run in `planSlots`; a capture holds the solver input after A5. The simulation therefore applies `capacityGuard` to the
 * frozen brief's slots of the cell (`BriefIndex.metaOf`, the plan the pipeline made), maps every removed instance to its captured
 * solver request (`requestSlots`, instance number from the request id) and removes those requests and every reference to them
 * from the solver input, as the E9e density simulation does (`withoutInstances`). A3-A5 would have differed (other candidates,
 * other relations); the simulation is a lower bound on that, and it does not simulate the prompt's own planning restraint.
 *
 * Two arms (R2):
 * - `raw`: exempt = the brief's `mustHave` (and pinned slots `p…`, none in the eval). The worst case: the model ignores the
 *   named rule.
 * - `emulated`: exempt = `mustHave` ∪ the eval brief's essentials (a stand-in for `named`, which the new prompt makes `mustHave`).
 *   The slot metadata of this arm marks those slots `mustHave` too, so `--importance` makes them essential and the E9e density
 *   drop keeps them, as the prompt would. An upper bound of the prompt's effect.
 *
 * Differences from the live guard, all small: `metaOf` slots are the plan after the slot cap and the item quota (the live guard
 * runs before both; they change a plan only above 20 slots or 15 items); planned instances that never reached the solver
 * (`NO_MATCH`, `NOT_SELECTED`, E9e `ROOM_FULL`, curtains) are counted by the guard but remove no request.
 */

export type CapacityArm = 'raw' | 'emulated';

export interface CapacitySim {
  capacity: RoomCapacity;
  /** Planned floor-object instances (the guard's unit) before the guard, exempt ones included. */
  plannedFloorItems: number;
  /** E, max(0, N − E), and the optional floor-object instances before / after the guard. */
  exemptFloorItems: number;
  allowed: number;
  optionalBefore: number;
  optionalAfter: number;
  /** Planned instances the guard removed (one `ROOM_FULL` row each), and their categories (sorted). */
  removedInstances: number;
  removedCategories: string[];
  /** Removed instances that were solver requests in the capture. */
  removedRequests: string[];
  /** Removed instances of must-have slots (0 by construction) and of eval-essential categories. */
  mustHaveRemoved: number;
  essentialInstancesRemoved: number;
  /** Eval essentials the plan had and the guard removed entirely (every planned instance of the category). */
  essentialsLost: string[];
  /** The slot metadata of the arm (emulated: essentials marked `mustHave`). */
  meta: SlotMeta;
  /** The solver input without the removed requests (the input itself when nothing was removed). */
  input: LayoutInput;
  orphanGuests: string[];
}

const slotNumber = (slotId: string): number => {
  const m = /^s(\d+)$/.exec(slotId);
  return m ? Number(m[1]) : Number.NaN;
};

/**
 * The brief plan of a capture in the model's order (`s1..sN`, expansions left out), the pinned floor products (`p…` slots, exempt
 * products outside the brief; the eval pins nothing) and the planned floor-object instances (the guard's unit, exempt included).
 */
export function plannedSlotsOf(capture: LayoutCaptureFile, meta: SlotMeta): {
  slots: { id: string; category: string; count: number; priority: number; exempt: boolean }[]; pinnedFloor: number; plannedFloorItems: number;
} {
  const categoryOf = new Map((capture.proposal?.core.slots ?? []).map((s) => [s.slotId, s.category]));
  const ordered = [...meta.slots].filter(([id]) => Number.isFinite(slotNumber(id))).sort(([a], [b]) => slotNumber(a) - slotNumber(b));
  const slots = ordered.map(([id, s]) => ({ id, category: categoryOf.get(id) ?? '?', count: s.count, priority: s.priority, exempt: s.mustHave }));
  const pinnedFloor = new Set(Object.values(capture.proposal?.requestSlots ?? {}).filter((s) => s.slotId.startsWith('p') && isFloorObjectCategory(s.category)).map((s) => s.slotId)).size;
  return { slots, pinnedFloor, plannedFloorItems: pinnedFloor + slots.reduce((n, s) => n + (isFloorObjectCategory(s.category) ? s.count : 0), 0) };
}

/** The arm's slot metadata: `emulated` marks the slots of eval-essential categories `mustHave`. */
export function armMeta(capture: LayoutCaptureFile, meta: SlotMeta, essentials: readonly string[], arm: CapacityArm): SlotMeta {
  if (arm === 'raw' || meta.match === 'none') return meta;
  const wanted = new Set(essentials);
  const categoryOf = new Map((capture.proposal?.core.slots ?? []).map((s) => [s.slotId, s.category]));
  const slots = new Map([...meta.slots].map(([id, s]) => [id, wanted.has(categoryOf.get(id) ?? '') ? { ...s, mustHave: true } : s]));
  return { ...meta, slots };
}

/** The fixed scene of a captured input (moved items are requests, not fixed furniture; as `simulateDensity`). */
export const fixedSceneOf = (input: LayoutInput): SceneDocument => {
  const requested = new Set(input.requests.map((r) => r.itemId));
  return { ...input.scene, items: input.scene.items.filter((i) => !requested.has(i.id)) };
};

/**
 * One capture under G1. `meta` is the arm's metadata (`armMeta`); `meta.match === 'none'` leaves the input untouched (no brief, no
 * plan to guard). `rule` is the capacity rule (default the frozen `CAPACITY_RULE`; the calibration scans others).
 */
export function simulateCapacity(
  capture: LayoutCaptureFile, input: LayoutInput, meta: SlotMeta, essentials: readonly string[], rule: CapacityRule = CAPACITY_RULE,
): CapacitySim {
  const capacity = roomCapacity(input.room as RoomDocument, fixedSceneOf(input), input.products, rule);
  const { slots, pinnedFloor, plannedFloorItems } = plannedSlotsOf(capture, meta);
  const empty = { removedInstances: 0, removedCategories: [], removedRequests: [], mustHaveRemoved: 0, essentialInstancesRemoved: 0, essentialsLost: [], input, orphanGuests: [] };
  if (meta.match === 'none') {
    return { capacity, plannedFloorItems, exemptFloorItems: 0, allowed: capacity.floorItems, optionalBefore: 0, optionalAfter: 0, meta, ...empty };
  }
  const guard = capacityGuard(slots, capacity.floorItems, pinnedFloor);
  const base = {
    capacity, plannedFloorItems, exemptFloorItems: guard.exemptFloorItems, allowed: guard.allowed, optionalBefore: guard.optionalBefore,
    optionalAfter: guard.optionalAfter, meta,
  };
  if (guard.removed.length === 0) return { ...base, ...empty };
  const wanted = new Set(essentials);
  const removedCategories = guard.removed.map((i) => slots[i]!.category).sort();
  const keepCount = new Map(slots.map((s, i) => [s.id, guard.counts[i]!]));
  const gone = new Set(input.requests.filter((r) => {
    const slot = capture.proposal?.requestSlots[r.itemId];
    if (!slot || !keepCount.has(slot.slotId)) return false;
    return instanceOfId(r.itemId, slot.slotId) > keepCount.get(slot.slotId)!;
  }).map((r) => r.itemId));
  const plannedByCategory = new Map<string, number>(), leftByCategory = new Map<string, number>();
  slots.forEach((s, i) => {
    plannedByCategory.set(s.category, (plannedByCategory.get(s.category) ?? 0) + s.count);
    leftByCategory.set(s.category, (leftByCategory.get(s.category) ?? 0) + guard.counts[i]!);
  });
  const removedRequests = [...gone].sort();
  const stripped = withoutInstances(input, new Set(gone));
  return {
    ...base,
    removedInstances: guard.removed.length, removedCategories, removedRequests,
    mustHaveRemoved: guard.removed.filter((i) => slots[i]!.exempt).length,
    essentialInstancesRemoved: removedCategories.filter((c) => wanted.has(c)).length,
    essentialsLost: [...wanted].filter((c) => (plannedByCategory.get(c) ?? 0) > 0 && (leftByCategory.get(c) ?? 0) === 0).sort(),
    input: stripped.input, orphanGuests: stripped.orphanGuests,
  };
}

// ── The guard's arithmetic (G1, spec revision 1 4.6.1.3, R5; eval-only since owner decision 5) ──────────────────────────────────────────────────────────────────────────────

/** Seat categories (`LAYOUT_KIND_SLUGS.tuckingSeat`) and the tables they go with (spec 4.6.1.3 seat rule). */
export const GUARD_SEAT_CATEGORIES: ReadonlySet<string> = new Set(['sandalye', 'tabure']);
export const GUARD_TABLE_CATEGORIES: ReadonlySet<string> = new Set(['yemek-masasi', 'toplanti-masasi', 'calisma-masasi']);
/** A seat slot beside a kept table is never trimmed below this many instances. */
export const GUARD_MIN_SEATS = 2;

export interface GuardSlot {
  category: string;
  count: number;
  priority: number;
  /** Named, must-have or pinned: never touched. */
  exempt: boolean;
}

export interface GuardResult {
  /** The new count of every input slot, by index (0 = the whole slot is dropped). */
  counts: number[];
  /** One entry per removed instance, in removal order: the slot index. */
  removed: number[];
  /** E: exempt floor-object instances (plus the extra exempt ones passed in, e.g. pinned products). */
  exemptFloorItems: number;
  /** max(0, N − E). */
  allowed: number;
  /** Optional floor-object instances before and after the guard. */
  optionalBefore: number;
  optionalAfter: number;
}

/**
 * G1 (spec 4.6.1.3, R1, R5): keep at most `max(0, N − E)` optional floor-object instances. `slots` are in the model's order.
 * - Exempt slots (named, must-have, pinned) and non-floor-object slots are never touched, even when `E > N`.
 * - Trim order: lowest priority first; within a priority, a slot with count > 1 is trimmed toward 1 (one instance at a time,
 *   the later slot in the model's order first) before any whole slot of that priority is dropped (the later slot first).
 * - Seat rule: while a table slot is kept, a seat slot is never trimmed below `GUARD_MIN_SEATS` (or below its own count when that
 *   is smaller) and is never dropped on its own; the table goes together with its non-exempt seats, as one unit at the table's
 *   priority, and only when none of its seats is exempt and the table itself is not exempt. Exempt seats are never trimmed.
 * Pure and deterministic; ties break by the model's order only.
 */
export function capacityGuard(slots: readonly GuardSlot[], floorItems: number, extraExempt = 0): GuardResult {
  const counts = slots.map((s) => s.count);
  const floor = slots.map((s) => isFloorObjectCategory(s.category));
  const exemptFloorItems = extraExempt + slots.reduce((n, s, i) => n + (floor[i] && s.exempt ? s.count : 0), 0);
  const allowed = Math.max(0, floorItems - exemptFloorItems);
  const optional = (i: number) => floor[i]! && !slots[i]!.exempt;
  const optionalCount = () => counts.reduce((n, c, i) => n + (optional(i) ? c : 0), 0);
  const optionalBefore = optionalCount();
  const removed: number[] = [];
  const tables = slots.map((s, i) => (floor[i] && GUARD_TABLE_CATEGORIES.has(s.category) ? i : -1)).filter((i) => i >= 0);
  const seats = slots.map((s, i) => (floor[i] && GUARD_SEAT_CATEGORIES.has(s.category) ? i : -1)).filter((i) => i >= 0);
  const tableKept = () => tables.some((t) => counts[t]! > 0);
  while (optionalCount() > allowed) {
    // Candidate actions: [priority, kind (0 trim, 1 drop), model index (later first), apply].
    type Action = { priority: number; kind: 0 | 1; index: number; apply: () => void };
    const actions: Action[] = [];
    for (let i = 0; i < slots.length; i++) {
      if (!optional(i) || counts[i]! === 0) continue;
      const s = slots[i]!;
      const isSeat = GUARD_SEAT_CATEGORIES.has(s.category);
      const isTable = GUARD_TABLE_CATEGORIES.has(s.category);
      const pairedSeat = isSeat && tableKept();
      const minCount = pairedSeat ? Math.min(GUARD_MIN_SEATS, s.count) : 1;
      if (counts[i]! > minCount) {
        actions.push({ priority: s.priority, kind: 0, index: i, apply: () => { counts[i]! -= 1; removed.push(i); } });
        continue;
      }
      if (pairedSeat) continue; // dropped only together with the table
      if (isTable) {
        const otherTables = tables.filter((t) => t !== i && counts[t]! > 0);
        // With another kept table the seats stay with it; this table goes alone.
        const unitSeats = otherTables.length ? [] : seats.filter((k) => counts[k]! > 0);
        if (unitSeats.some((k) => slots[k]!.exempt)) continue;
        actions.push({
          priority: s.priority, kind: 1, index: i,
          apply: () => {
            for (const k of [i, ...unitSeats]) { for (let n = 0; n < counts[k]!; n++) removed.push(k); counts[k] = 0; }
          },
        });
        continue;
      }
      actions.push({ priority: s.priority, kind: 1, index: i, apply: () => { counts[i] = 0; removed.push(i); } });
    }
    if (actions.length === 0) break;
    actions.sort((a, b) => a.priority - b.priority || a.kind - b.kind || b.index - a.index);
    actions[0]!.apply();
  }
  return { counts, removed, exemptFloorItems, allowed, optionalBefore, optionalAfter: optionalCount() };
}
