import type { MaterialRef } from '@keyif/scene-schema';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID } from './newRoomDefaults';

/**
 * M9-9 (docs/tasks/mobile/M9-9-floor-question-spec.md rev 2, part 9a): "Zemin ne?". The scan's floor colour cannot tell parquet from
 * ceramic (M9-8 §9), so the user names the type and the answer brings that type's catalogue member. Pure: the member table, which floor
 * refs an answer may replace, and the answer state derived from the scene plus the per-design memory (`localStorage` in the web).
 *
 * The product ids mirror `surfaceProductIdOf(productKey)` of `@keyif/catalog-manifest` (the web cannot import it), exactly as
 * `newRoomDefaults.ts` does; `apps/api/src/catalog/floor-answer-products.spec.ts` pins each one to its w1b record.
 */
export const FLOOR_ANSWER_TYPES = ['PARQUET', 'CERAMIC', 'CARPET', 'OTHER'] as const;
export type FloorAnswerType = (typeof FLOOR_ANSWER_TYPES)[number];
/** The types that bring a product ("Diğer" opens the floor tab instead). */
export type FloorProductType = Exclude<FloorAnswerType, 'OTHER'>;

export interface FloorAnswerMember {
  readonly type: FloorProductType;
  readonly productId: string;
  /** The catalogue `productKey` (`<source>:<assetId>`) the id derives from. */
  readonly productKey: string;
  /** The w1b leaf category. */
  readonly categorySlug: 'parke' | 'fayans' | 'hali-kaplama';
  /** The built-in key stored next to the product (the fallback an unavailable product draws, and what a refused save restores). */
  readonly key: string;
}

/**
 * v1: one (mid) member per type; light/dark members and the lightness pick are part 9e.
 * PARQUET is the CV2-19 default laminate (owner answer O1 b′): tapping Parke on the default writes nothing.
 * CARPET is "Halıfleks" (wall-to-wall; rugs stay items): the plain neutral of the w1b set.
 */
export const FLOOR_ANSWER_MEMBERS: readonly FloorAnswerMember[] = Object.freeze([
  Object.freeze({ type: 'PARQUET', productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID, productKey: 'polyhaven:laminate-floor-02', categorySlug: 'parke', key: BUILTIN_FLOOR_KEY }),
  Object.freeze({ type: 'CERAMIC', productId: 'acb41f5d-7e67-5b18-bced-9a8b4a04ad12', productKey: 'polyhaven:floor-tiles-08', categorySlug: 'fayans', key: 'floor/white-tile' }),
  Object.freeze({ type: 'CARPET', productId: 'c9683529-2294-5db0-9ca6-c8cc9a60584d', productKey: 'ambientcg:carpet016', categorySlug: 'hali-kaplama', key: 'floor/carpet-beige' }),
] as const satisfies readonly FloorAnswerMember[]);

export const FLOOR_ANSWER_PRODUCT_IDS: readonly string[] = Object.freeze(FLOOR_ANSWER_MEMBERS.map((m) => m.productId));

export function floorAnswerMember(type: FloorProductType): FloorAnswerMember {
  return FLOOR_ANSWER_MEMBERS.find((m) => m.type === type)!;
}

export const floorMemberByProductId = (productId: string | undefined): FloorAnswerMember | undefined =>
  productId === undefined ? undefined : FLOOR_ANSWER_MEMBERS.find((m) => m.productId === productId);

/** The memory of one area: the last answer (`answered:<TYPE>`), "Böyle kalsın" (`kept`), or nothing. */
export type FloorAnswerMemory = { kind: 'answered'; type: FloorProductType } | { kind: 'kept' } | null;

/** `localStorage` value <-> memory. Anything unknown reads as no memory. */
export function parseFloorMemory(raw: string | null | undefined): FloorAnswerMemory {
  if (raw === 'kept') return { kind: 'kept' };
  const m = /^answered:(PARQUET|CERAMIC|CARPET)$/.exec(raw ?? '');
  return m ? { kind: 'answered', type: m[1] as FloorProductType } : null;
}
export const serializeFloorMemory = (memory: Exclude<FloorAnswerMemory, null>): string => (memory.kind === 'kept' ? 'kept' : `answered:${memory.type}`);

const plain = (ref: MaterialRef): boolean => ref.colorHex === undefined && ref.variantId === undefined;

/** Untouched: the built-in floor, or the CV2-19 default product on its key. */
export function floorIsDefaultLike(ref: MaterialRef): boolean {
  if (!plain(ref) || ref.key !== BUILTIN_FLOOR_KEY) return false;
  return ref.productId === undefined || ref.productId === DEFAULT_FLOOR_SURFACE_PRODUCT_ID;
}

/**
 * An answer may replace the slot without "Yine de değiştir": it is default-like or answer-owned. Answer-owned is decided by product id
 * ONLY: a key-only ref other than the built-in is a user's library pick and never answer-owned (spec §5).
 */
export function floorSlotWritable(ref: MaterialRef): boolean {
  if (floorIsDefaultLike(ref)) return true;
  return plain(ref) && floorMemberByProductId(ref.productId) !== undefined;
}

export type FloorAnswerState =
  | { kind: 'open' }
  | { kind: 'kept' }
  | { kind: 'answered'; type: FloorProductType; productId?: string }
  | { kind: 'own' };

/** Spec §6 table: the state of one area from its floor ref and the memory. */
export function floorAnswerState(ref: MaterialRef, memory: FloorAnswerMemory): FloorAnswerState {
  const member = plain(ref) ? floorMemberByProductId(ref.productId) : undefined;
  // A member other than the default answers by its id alone (also after the product was delisted).
  if (member && member.productId !== DEFAULT_FLOOR_SURFACE_PRODUCT_ID) return { kind: 'answered', type: member.type, productId: member.productId };
  if (floorIsDefaultLike(ref)) {
    // The default product and the bare built-in are Parke's member and its fallback: answered only when the memory says Parke.
    if (memory?.kind === 'answered' && memory.type === 'PARQUET') return { kind: 'answered', type: 'PARQUET', ...(ref.productId ? { productId: ref.productId } : {}) };
    return memory?.kind === 'kept' ? { kind: 'kept' } : { kind: 'open' };
  }
  // A fallback write (the member was unavailable): the member's key alone, explained by the memory.
  if (plain(ref) && ref.productId === undefined && memory?.kind === 'answered' && ref.key === floorAnswerMember(memory.type).key) return { kind: 'answered', type: memory.type };
  return { kind: 'own' };
}

/** What `applyFloorAnswer` writes for a type: the member with its product when usable, else its key alone. */
export function floorAnswerRef(type: FloorProductType, productUsable: boolean): MaterialRef {
  const member = floorAnswerMember(type);
  return productUsable ? { key: member.key, productId: member.productId } : { key: member.key };
}

/** Same floor (key, product, variant, colour). */
export function sameFloorRef(a: MaterialRef, b: MaterialRef): boolean {
  return a.key === b.key && a.productId === b.productId && a.variantId === b.variantId && a.colorHex === b.colorHex;
}

// ───────────────────────────── 9d: the kitchen area ─────────────────────────────

/** The kitchen's memory (§6): the floor's values plus `same` ("Salonla aynı", "Tek zemin yap", or a kitchen answer equal to the salon). */
export type KitchenAnswerMemory = FloorAnswerMemory | { kind: 'same' };
export function parseKitchenMemory(raw: string | null | undefined): KitchenAnswerMemory {
  return raw === 'same' ? { kind: 'same' } : parseFloorMemory(raw);
}
export const serializeKitchenMemory = (memory: Exclude<KitchenAnswerMemory, null>): string => (memory.kind === 'same' ? 'same' : serializeFloorMemory(memory));

export type KitchenAnswerState = FloorAnswerState | { kind: 'same' };

/**
 * §3.2 (R1): the kitchen's state. A stored zone answers by its finish (a member's product id, or a member's key alone that the memory explains);
 * any other finish is the user's own. Without a zone only "Salonla aynı" (`same`) and "Böyle kalsın" (`kept`) close the kitchen: an answer
 * left in the memory after its zone was undone reads `open` again, and answering the salon never closes it.
 */
export function kitchenAnswerState(zoneFinish: MaterialRef | undefined | null, hasZone: boolean, memory: KitchenAnswerMemory): KitchenAnswerState {
  if (hasZone) {
    if (!zoneFinish) return { kind: 'own' };
    const member = plain(zoneFinish) ? floorMemberByProductId(zoneFinish.productId) : undefined;
    if (member) return { kind: 'answered', type: member.type, productId: member.productId };
    if (plain(zoneFinish) && zoneFinish.productId === undefined && memory?.kind === 'answered' && zoneFinish.key === floorAnswerMember(memory.type).key) return { kind: 'answered', type: memory.type };
    return { kind: 'own' };
  }
  if (memory?.kind === 'same') return { kind: 'same' };
  if (memory?.kind === 'kept') return { kind: 'kept' };
  return { kind: 'open' };
}

/** "If both areas would hold the same product, no zone is written" (§3.2): same product, or the same built-in key when neither has one. */
export function sameFloorProduct(a: MaterialRef, b: MaterialRef): boolean {
  if (a.colorHex !== b.colorHex || a.variantId !== b.variantId) return false;
  return a.productId !== undefined || b.productId !== undefined ? a.productId === b.productId : a.key === b.key;
}
