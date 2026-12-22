import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import {
  beddingFitMode,
  beddingLayerOf,
  beddingLayersDiffer,
  beddingSpot,
  convexPolygonsOverlap,
  drapeOf,
  pickBedding,
  footprintCorners,
  itemSurfaceSupport,
  productDimsOf,
  surfaceGuestFootprintOf,
  type ProductDims,
} from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { layeredBase } from './beddingLayers';
import { beddingDrapeDeclared } from './beddingDrapeGate';
import { slotReplaced } from './beddingSlots';
import { onTopSpot } from './guests';

/**
 * Task 66-D (part 2): the size pick for a bedding product on a bed. Pure and synchronous: the store never waits for the
 * network, so the members of a size family come from a small cache the async callers fill first (`beddingPrefetch.ts`).
 * An uncached family is never an error: the chosen member is placed as it is and the support rule decides.
 */

/** The notice key when no member of a cached size family fits the bed. */
export const BEDDING_NO_SIZE = 'editor.bedding.noSize';
/** 66-E E3: the notice key when a draped-bedding product has no draped and no folded size that fits the bed. */
export const BEDDING_FOLD_FIT = 'editor.surface.fold-fit';

/** The engine dims of a product with the draped-bedding metadata when this build declares it (flag off: flat dims, as `dimsOf`). */
const beddingDimsOf = (product: EditorProduct): ProductDims => productDimsOf({ ...product, drapeEnabled: beddingDrapeDeclared() });

/** familyId -> the ids of its usable members (available, with a 3D model, picker axis); the products live in the store's `products`. */
const families = new Map<string, readonly string[]>();

/** Remember the usable members of a size family (the caller also hands the products to the store). */
export function cacheFamilyMembers(familyId: string, members: readonly EditorProduct[]): void {
  families.set(familyId, members.map((member) => member.id));
}

/** Bumped by every `clearFamilyMembers`: a prefetch that started before a design load must not cache into the new one. */
let generation = 0;
export const familyGeneration = (): number => generation;

/** Forget every cached family (a design load, a test). */
export function clearFamilyMembers(): void {
  families.clear();
  generation++;
}

/**
 * The one definition of "family cached": an entry exists and every member product is in `products`. The pick, the no-size notice and
 * the prefetch (which retries when this is false) all read it.
 */
export function isFamilyCached(familyId: string | null | undefined, products: Record<string, EditorProduct>): boolean {
  return cachedMembers(familyId, products) !== null;
}

/** The cached members as products, or null when the family is not cached or one of its products is not (any more) in `products`. */
function cachedMembers(familyId: string | null | undefined, products: Record<string, EditorProduct>): EditorProduct[] | null {
  const ids = familyId ? families.get(familyId) : undefined;
  if (!ids) return null;
  const members: EditorProduct[] = [];
  for (const id of ids) {
    const member = products[id];
    if (!member) return null;
    members.push(member);
  }
  return members;
}

/** The members the pick chooses from: the cached family with `product` itself in it (as chosen, fresh), or null when uncached. */
export function familyOptionsOf(product: EditorProduct, products: Record<string, EditorProduct>): EditorProduct[] | null {
  const members = cachedMembers(product.familyId, products);
  if (!members) return null;
  return members.some((member) => member.id === product.id)
    ? members.map((member) => (member.id === product.id ? product : member))
    : [...members, product];
}

export type BeddingPick =
  /** `fold` is set (true) only when the member is to be shown folded (66-E: its draped model does not fit this bed, or the user forced it). */
  | { ok: true; product: EditorProduct; fold?: true }
  | { ok: false; reason: typeof BEDDING_NO_SIZE | typeof BEDDING_FOLD_FIT };

/**
 * The member of `product`'s size family that fits a host with `hostDims` (`pickBedding`: the largest fitting duvet or
 * bedspread, the chosen pillow or throw or the largest fitting smaller one) and, for a draped-bedding family (66-E), the state
 * to show it in (`fold`). A product that is not bedding, or whose family is not cached, is returned unchanged (a draped product
 * of an uncached family is still resolved on its own: draped, folded or refused); no fitting member refuses with
 * `editor.bedding.noSize` (`editor.surface.fold-fit` for a draped-bedding product: not even the folded model fits). `force: 'folded'`
 * is the user's choice; `only` keeps the member (no size change, only its state is resolved; a flat product is returned as it is).
 */
export function pickBeddingMember(
  hostDims: ProductDims,
  product: EditorProduct,
  products: Record<string, EditorProduct>,
  options: { force?: 'folded'; only?: boolean } = {},
): BeddingPick {
  const mode = beddingFitMode(product.categorySlug);
  const productDims = mode ? beddingDimsOf(product) : null;
  const draped = productDims !== null && drapeOf(productDims) !== null;
  if (options.only && !draped) return { ok: true, product };
  const family = mode ? (options.only ? [product] : (familyOptionsOf(product, products) ?? (draped ? [product] : null))) : null;
  if (!mode || !family) return { ok: true, product };
  const memberDims = family.map(beddingDimsOf);
  const picked = pickBedding(memberDims, hostDims, productDims, mode, options.force);
  const member = picked ? family[memberDims.indexOf(picked.member)] : undefined;
  if (!picked || !member) return { ok: false, reason: draped ? BEDDING_FOLD_FIT : BEDDING_NO_SIZE };
  return picked.state === 'folded' ? { ok: true, product: member, fold: true } : { ok: true, product: member };
}

/** The catalogue product a placed (or about to be placed) guest was made from: its category and family, never a size (sizes go through `itemDims`). */
export function chosenProductOf(guest: Pick<PlacedItem, 'productId'>, products: Record<string, EditorProduct>): EditorProduct | undefined {
  return products[guest.productId];
}

/** The picked member as a placed guest's product fields (`assetVersion` follows the member, a variant never carries over). */
export function asProduct(guest: PlacedItem, product: EditorProduct): PlacedItem {
  return guest.productId !== product.id ? { ...guest, productId: product.id, assetVersion: product.asset?.version ?? 1, variantId: null } : guest;
}

/** `guest` as the picked member in the picked state: the product (`asProduct`) and `fold` set when picked folded, removed otherwise (a flat guest without a fold is returned as it is). */
export function asPicked(guest: PlacedItem, picked: Extract<BeddingPick, { ok: true }>): PlacedItem {
  const next = asProduct(guest, picked.product);
  if (picked.fold) return next.fold === true ? next : { ...next, fold: true };
  if (next.fold === undefined) return next;
  const { fold: _fold, ...rest } = next;
  return rest;
}

/**
 * 66-E E3: whether `guest` has one correct position, its spot: a layer-0 bedding guest with a drape (draped) or a fold (folded).
 * `dims` are the guest's own (`itemDims`, folded bounds for a folded one).
 */
export function isDerivedBeddingGuest(guest: Pick<PlacedItem, 'fold'>, dims: ProductDims): boolean {
  return beddingLayerOf(dims.categorySlug) === 0 && (drapeOf(dims) !== null || (guest.fold === true && dims.fold !== undefined));
}

/** A derived guest (see `isDerivedBeddingGuest`) moved onto its spot with its host's rotation (its y is kept); any other guest, or one without a spot, is returned as it is. */
export function snapDerivedGuest(host: PlacedItem, hostDims: ProductDims, guest: PlacedItem, guestDims: ProductDims, polygon: readonly Vec2[]): PlacedItem {
  if (!isDerivedBeddingGuest(guest, guestDims)) return guest;
  const spot = beddingSpot(host, hostDims, guest, guestDims, polygon);
  if (!spot) return guest;
  const { x, z } = spot.position;
  return guest.position.x === x && guest.position.z === z && guest.rotationY === spot.rotationY ? guest : { ...guest, position: { ...guest.position, x, z }, rotationY: spot.rotationY };
}

/**
 * Where "Üstüne ekle" puts `guest` (66-D R2): a bedding guest on a host that lists its category goes to its category spot (duvet
 * and bedspread foot-aligned, pillow in the head zone, throw on the foot zone, centred across) while that spot is clear of the
 * siblings it may not overlap; otherwise, and for every other guest, 66-A's free-spot search.
 */
export function beddingOnTopSpot(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  siblings: readonly { item: PlacedItem; dims: ProductDims }[],
  polygon: readonly Vec2[],
): { position: PlacedItem['position']; rotationY: number } | null {
  const spot = beddingLayerOf(guestDims.categorySlug) === null ? null : beddingSpot(host, hostDims, guest, guestDims, polygon);
  if (spot) {
    const placed: PlacedItem = { ...guest, position: spot.position, rotationY: spot.rotationY };
    const corners: Vec2[] = footprintCorners(surfaceGuestFootprintOf(placed, guestDims, polygon));
    // 66-E E3: a derived guest has no other position; a folded duvet on a bedspread (another leaf, both layer 0) is the accepted v1 overlap (a WARNING).
    const derived = isDerivedBeddingGuest(guest, guestDims);
    const clear = !siblings.some(
      (sibling) =>
        !beddingLayersDiffer(guestDims, sibling.dims) &&
        !slotReplaced(guestDims, sibling.dims) &&
        !(derived && sibling.dims.categorySlug !== guestDims.categorySlug) &&
        convexPolygonsOverlap(corners, footprintCorners(surfaceGuestFootprintOf(sibling.item, sibling.dims, polygon))),
    );
    if (clear) {
      // An upper layer rests on the lower layers under its spot.
      const support = itemSurfaceSupport(host, hostDims, placed, guestDims, polygon);
      const y = support.supported ? layeredBase(support, placed, guestDims, siblings, polygon) : spot.position.y;
      return { position: { ...spot.position, y }, rotationY: spot.rotationY };
    }
  }
  // 66-E E3: a derived guest is never searched elsewhere (the position is derived): a blocked spot is a refusal.
  if (spot && isDerivedBeddingGuest(guest, guestDims)) return null;
  return onTopSpot(host, hostDims, guest, guestDims, siblings, polygon);
}
