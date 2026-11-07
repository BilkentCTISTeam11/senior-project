import { ceilingArea, floorArea, pricedSurface, summarizeCost, wallArea, wallsArea, type PricedProduct } from '@keyif/scene-engine';
import { emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { CompactCandidate } from '../candidate-query.types';
import type { PlanSlot } from './slots';
import { budgetKeyOf, BUDGET_KEYS, type BudgetKey } from './vocabulary';

/** A slot's chosen (candidate, variant). `candidates` is the whole choice list the downgrade may walk down. */
export interface Pick {
  slot: PlanSlot;
  candidates: readonly CompactCandidate[];
  candidateIndex: number;
  /** Index into the candidate's `variants`, or null for the base product. */
  variantIndex: number | null;
  pinned: boolean;
  /** Instances to price (object slots); defaults to `slot.count`. */
  instances?: number;
}

export interface Choice { candidateIndex: number; variantIndex: number | null; unitPrice: number }
/** A choice with the TRY total the slot would cost with it (`summarizeCost` for surfaces, unit price x instances otherwise). */
export interface PricedChoice extends Choice { total: number }

export const candidateOf = (p: Pick): CompactCandidate => p.candidates[p.candidateIndex]!;
export const variantIdOf = (p: Pick): string | null => (p.variantIndex === null ? null : candidateOf(p).variants[p.variantIndex]?.id ?? null);
export const unitPriceOf = (p: Pick): number => {
  const c = candidateOf(p);
  return p.variantIndex === null ? c.price : (c.variants[p.variantIndex]?.price ?? c.price);
};

/** Every (candidate, variant|base) of one pick's list, cheapest first (ties keep list order). */
export function choicesOf(candidates: readonly CompactCandidate[]): Choice[] {
  const out: Choice[] = [];
  candidates.forEach((c, candidateIndex) => {
    out.push({ candidateIndex, variantIndex: null, unitPrice: c.price });
    c.variants.forEach((v, variantIndex) => out.push({ candidateIndex, variantIndex, unitPrice: v.price }));
  });
  return out.sort((a, b) => a.unitPrice - b.unitPrice || a.candidateIndex - b.candidateIndex || (a.variantIndex ?? -1) - (b.variantIndex ?? -1));
}

const sameChoice = (a: Choice, b: Choice): boolean => a.candidateIndex === b.candidateIndex && a.variantIndex === b.variantIndex;

/**
 * What the slot costs in TRY with the given choice. A surface slot is priced by the real `summarizeCost` of that single pick
 * (area, coats and coverage included): unit prices of M2 and LITRE products are not comparable, so 150 TRY/L can cost more or
 * less than 100 TRY/m2. Object and opening slots are linear in the unit price.
 */
export function choiceTotal(roomId: string, room: RoomDocument, pick: Pick, choice: Choice): number {
  if (pick.slot.kind === 'SURFACE') return pickCost(roomId, room, { ...pick, candidateIndex: choice.candidateIndex, variantIndex: choice.variantIndex });
  return choice.unitPrice * (pick.instances ?? pick.slot.count);
}

/** The pick's choices ordered by their TRY total, cheapest first (ties keep the unit-price order, then list order). */
export function choicesByTotal(roomId: string, room: RoomDocument, pick: Pick): PricedChoice[] {
  const ordered = choicesOf(pick.candidates).map((ch, i) => ({ ch, i, total: choiceTotal(roomId, room, pick, ch) }));
  return ordered.sort((a, b) => a.total - b.total || a.i - b.i).map(({ ch, total }) => ({ ...ch, total }));
}

/**
 * CV2-18: a surface is priced with the waste default of its category, as the server cost does. The candidate carries no vendor
 * override or pack size, so a product that has one is estimated here and priced exactly by the final `evaluate`.
 */
export function toPriced(c: CompactCandidate, categorySlug: string): PricedProduct {
  return {
    productId: c.id, name: c.name, price: c.price, currency: 'TRY',
    vendor: { id: 'ai-scratch', slug: 'ai-scratch', companyName: 'ai-scratch' },
    variants: c.variants.map((v) => ({ id: v.id, name: v.name, priceDelta: Math.round((v.price - c.price) * 100) / 100 })),
    ...(c.kind === 'SURFACE'
      ? { surface: pricedSurface({ priceUnit: c.priceUnit, coverageM2PerLitre: c.coverageM2PerLitre, coats: c.coats }, categorySlug) }
      : c.opening ? { opening: { openingType: c.opening.type } } : {}),
  };
}

/** Quantity in m2 a surface slot covers. */
export function surfaceAreaOf(slot: PlanSlot, room: RoomDocument): number {
  if (slot.surfaceTarget === 'FLOOR') return floorArea(room);
  if (slot.surfaceTarget === 'CEILING') return ceilingArea(room);
  return slot.accentWallIndex !== undefined ? wallArea(room, slot.accentWallIndex) : wallsArea(room);
}

/**
 * The scene of only what the AI adds (items at the origin, surface refs, opening finishes). `summarizeCost` over it is exact
 * for surfaces and doors/windows and has no layout dependency, so the budget is settled before any placement.
 */
export function scratchScene(roomId: string, picks: readonly Pick[]): SceneDocument {
  const scene = emptyScene(roomId);
  const items: SceneDocument['items'] = [];
  const openings: SceneDocument['openings'] = [];
  const walls: SceneDocument['walls'] = [];
  for (const pick of picks) {
    const c = candidateOf(pick);
    const variantId = variantIdOf(pick);
    const ref = { key: 'scratch', productId: c.id, ...(variantId ? { variantId } : {}) };
    const { slot } = pick;
    if (slot.openingId) openings.push({ openingId: slot.openingId, productId: c.id, ...(variantId ? { variantId } : {}) });
    else if (slot.kind === 'OBJECT' && c.kind === 'OBJECT') {
      for (let n = 0; n < (pick.instances ?? slot.count); n++) {
        items.push({
          id: `scratch-${slot.slotId}-${n}`, productId: c.id, variantId, assetVersion: c.assetVersion,
          position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: c.anchorType, origin: 'AI',
        });
      }
    } else if (slot.surfaceTarget === 'FLOOR') scene.floor = ref;
    else if (slot.surfaceTarget === 'CEILING') scene.ceiling = ref;
    else if (slot.accentWallIndex !== undefined) walls.push({ wallIndex: slot.accentWallIndex, material: ref });
    else scene.defaultWall = ref;
  }
  return { ...scene, items, openings, walls };
}

export function proposalTotal(roomId: string, room: RoomDocument, picks: readonly Pick[]): { total: number; unpriced: string[] } {
  const priced = new Map(picks.map((p) => [candidateOf(p).id, toPriced(candidateOf(p), p.slot.category)]));
  const cost = summarizeCost(scratchScene(roomId, picks), priced, room);
  return { total: cost.total, unpriced: cost.unpriced };
}

/** Cost of one pick alone (used to find the cheapest feasible choice of a surface or object slot). */
export const pickCost = (roomId: string, room: RoomDocument, pick: Pick): number => proposalTotal(roomId, room, [pick]).total;

export interface UnitBudget { slotBudget: number; unitBudget: number }

/**
 * Per-slot budgets. `available` = band max minus pinned total. A layer gets its share (rescaled over the layers that have a
 * slot, so money is never reserved for nothing); inside a layer a slot weighs priority x count. Surface slots keep the whole
 * slot budget in `slotBudget` and divide by the quantity at query time.
 */
export function unitBudgets(slots: readonly PlanSlot[], share: Record<BudgetKey, number>, available: number): Map<string, UnitBudget> {
  const present = BUDGET_KEYS.filter((k) => slots.some((s) => budgetKeyOf(s.layer) === k));
  const shareSum = present.reduce((n, k) => n + share[k], 0);
  const out = new Map<string, UnitBudget>();
  for (const key of present) {
    const layerBudget = Math.max(0, available) * (shareSum > 1e-9 ? share[key] / shareSum : 1 / present.length);
    const inLayer = slots.filter((s) => budgetKeyOf(s.layer) === key);
    const weights = inLayer.map((s) => s.priority * (s.kind === 'SURFACE' ? 1 : s.count));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    inLayer.forEach((s, i) => {
      const slotBudget = layerBudget * (weights[i]! / total);
      out.set(s.slotId, { slotBudget, unitBudget: s.kind === 'SURFACE' ? slotBudget : slotBudget / s.count });
    });
  }
  return out;
}

/**
 * Surface price window in per-unit terms: M2 products divide by the area, LITRE products by area x coats / coverage. There is
 * no floor: a real parquet (180 TRY/m2) sits below the 30% floor a small budget share creates, and `enforceBudget` already
 * keeps the total inside the band, so a floor only ever hid products.
 */
export function surfaceUnitWindow(slotBudget: number, area: number): { min: number; max: number } {
  const perLitre = slotBudget / Math.max((area * 2) / 10, 1e-6);
  return { min: 0, max: 1.25 * perLitre };
}

/** How far above the unit budget the one relaxed object query reaches. */
export const RELAXED_UNIT_FACTOR = 4;

export interface Downgrade { slotId: string; fromProductId: string; toProductId: string; savedTry: number }

export type BudgetOutcome =
  | { ok: true; picks: Pick[]; downgrades: Downgrade[]; dropped: { slotId: string }[]; trimmed: { slotId: string }[]; total: number }
  | { ok: false; minimumTotal: number };

/** AI-16 E (AI-14 review B1): instances of a slot the budget must keep; the rest of `count` may be trimmed one by one. */
export const protectedOf = (slot: PlanSlot): number => Math.min(slot.count, slot.protectedCount ?? slot.count);

/**
 * Deterministic budget enforcement (Haiku is never asked about money). While the total is above `max`: take the non-pinned
 * picks in order of lowest priority (ties: higher unit price, then slot id) and move the first one that still has a strictly
 * cheaper choice in its own list (by the slot's TRY total, see `choiceTotal`) to the next cheaper choice; `savedTry` is the
 * difference of those two totals. Only when every pick is at its cheapest choice is the
 * non-mustHave pick of lowest priority dropped (`OVER_BUDGET`). AI-16 E (review B1): with no such pick left, one instance above a
 * slot's `protectedCount` (a named curtain keeps one) is trimmed, lowest priority first, each reported in `trimmed` (the pick's
 * `slot.count` goes down by one). Nothing left to change is `ok: false`.
 */
export function enforceBudget(roomId: string, room: RoomDocument, input: readonly Pick[], max: number): BudgetOutcome {
  let picks = [...input];
  const downgrades: Downgrade[] = [];
  const dropped: { slotId: string }[] = [];
  const trimmed: { slotId: string }[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const { total } = proposalTotal(roomId, room, picks);
    if (total <= max + 1e-9) return { ok: true, picks, downgrades, dropped, trimmed, total };
    const order = picks.filter((p) => !p.pinned).sort((a, b) =>
      a.slot.priority - b.slot.priority || unitPriceOf(b) - unitPriceOf(a) || (a.slot.slotId < b.slot.slotId ? -1 : a.slot.slotId > b.slot.slotId ? 1 : 0));
    let changed = false;
    // 1. Downgrade: the lowest-priority pick that still has a strictly cheaper choice moves to the next cheaper one.
    for (const pick of order) {
      const choices = choicesByTotal(roomId, room, pick);
      const here: Choice = { candidateIndex: pick.candidateIndex, variantIndex: pick.variantIndex, unitPrice: unitPriceOf(pick) };
      const hereTotal = choices.find((ch) => sameChoice(ch, here))?.total ?? choiceTotal(roomId, room, pick, here);
      // "Cheaper" is judged by the slot's TRY total, so a LITRE/M2 mix can never move a slot to a dearer choice.
      const cheaper = choices.filter((ch) => ch.total < hereTotal - 1e-9).at(-1);
      if (!cheaper) continue;
      const from = candidateOf(pick);
      const next: Pick = { ...pick, candidateIndex: cheaper.candidateIndex, variantIndex: cheaper.variantIndex };
      picks = picks.map((p) => (p === pick ? next : p));
      downgrades.push({ slotId: pick.slot.slotId, fromProductId: from.id, toProductId: candidateOf(next).id, savedTry: Math.round((hereTotal - cheaper.total) * 100) / 100 });
      changed = true;
      break;
    }
    // 2. Every pick is at its cheapest choice: drop the non-mustHave pick of lowest priority (OVER_BUDGET).
    if (!changed) {
      const victim = order.find((p) => !p.slot.mustHave);
      if (victim) {
        picks = picks.filter((p) => p !== victim);
        dropped.push({ slotId: victim.slot.slotId });
        changed = true;
      }
    }
    // 3. AI-16 E: trim one unprotected instance of a mustHave object slot (objects only; `instances` follows the count).
    if (!changed) {
      const victim = order.find((p) => p.slot.kind === 'OBJECT' && p.slot.openingId === undefined && (p.instances ?? p.slot.count) > protectedOf(p.slot));
      if (victim) {
        const count = (victim.instances ?? victim.slot.count) - 1;
        const next: Pick = { ...victim, slot: { ...victim.slot, count }, ...(victim.instances !== undefined ? { instances: count } : {}) };
        picks = picks.map((p) => (p === victim ? next : p));
        trimmed.push({ slotId: victim.slot.slotId });
        changed = true;
      }
    }
    if (!changed) return { ok: false, minimumTotal: total };
  }
  return { ok: false, minimumTotal: proposalTotal(roomId, room, picks).total };
}

/**
 * Cheapest feasible total of pinned + every mustHave slot (each at its cheapest choice). AI-16 E (review B1): an object slot counts
 * only its protected instances (`protectedOf`); the others can be trimmed by `enforceBudget`.
 */
export function minimumTotal(roomId: string, room: RoomDocument, pinned: readonly Pick[], mustHave: readonly Pick[]): number {
  const cheapest = mustHave.filter((p) => p.candidates.length > 0).map((p) => {
    const kept = p.slot.kind === 'OBJECT' && p.slot.openingId === undefined ? { instances: protectedOf(p.slot) } : {};
    const best = choicesOf(p.candidates).map((ch) => ({ ...p, ...kept, candidateIndex: ch.candidateIndex, variantIndex: ch.variantIndex }))
      .map((pick) => ({ pick, cost: pickCost(roomId, room, pick) }))
      .sort((a, b) => a.cost - b.cost)[0]!;
    return best.pick;
  });
  return proposalTotal(roomId, room, [...pinned, ...cheapest]).total;
}
