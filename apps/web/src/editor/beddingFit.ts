import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import {
  beddingFitMode,
  beddingLayerOf,
  beddingLayersDiffer,
  beddingSpot,
  convexPolygonsOverlap,
  footprintCorners,
  itemSurfaceSupport,
  pickFittingMember,
  productDimsOf,
  surfaceGuestFootprintOf,
  type ProductDims,
} from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { layeredBase } from './beddingLayers';
import { onTopSpot } from './guests';

/**
 * Task 66-D (part 2): the size pick for a bedding product on a bed. Pure and synchronous: the store never waits for the
 * network, so the members of a size family come from a small cache the async callers fill first (`beddingPrefetch.ts`).
 * An uncached family is never an error: the chosen member is placed as it is and the support rule decides.
 */

/** The notice key when no member of a cached size family fits the bed. */
export const BEDDING_NO_SIZE = 'editor.bedding.noSize';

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

export type BeddingPick = { ok: true; product: EditorProduct } | { ok: false; reason: typeof BEDDING_NO_SIZE };

/**
 * The member of `product`'s size family that fits a host with `hostDims` (`pickFittingMember`: the largest fitting duvet or
 * bedspread, the chosen pillow or throw or the largest fitting smaller one). A product that is not bedding, or whose family is
 * not cached, is returned unchanged; no fitting member refuses with `editor.bedding.noSize`.
 */
export function pickBeddingMember(hostDims: ProductDims, product: EditorProduct, products: Record<string, EditorProduct>): BeddingPick {
  const mode = beddingFitMode(product.categorySlug);
  const options = mode ? familyOptionsOf(product, products) : null;
  if (!mode || !options) return { ok: true, product };
  const memberDims = options.map(productDimsOf);
  const picked = pickFittingMember(memberDims, hostDims, productDimsOf(product), mode);
  const member = picked ? options[memberDims.indexOf(picked)] : undefined;
  return member ? { ok: true, product: member } : { ok: false, reason: BEDDING_NO_SIZE };
}

/** The catalogue product a placed (or about to be placed) guest was made from: its category and family, never a size (sizes go through `itemDims`). */
export function chosenProductOf(guest: Pick<PlacedItem, 'productId'>, products: Record<string, EditorProduct>): EditorProduct | undefined {
  return products[guest.productId];
}

/** The picked member as a placed guest's product fields (`assetVersion` follows the member, a variant never carries over). */
export function asProduct(guest: PlacedItem, product: EditorProduct): PlacedItem {
  return guest.productId !== product.id ? { ...guest, productId: product.id, assetVersion: product.asset?.version ?? 1, variantId: null } : guest;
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
    const clear = !siblings.some(
      (sibling) => !beddingLayersDiffer(guestDims, sibling.dims) && convexPolygonsOverlap(corners, footprintCorners(surfaceGuestFootprintOf(sibling.item, sibling.dims, polygon))),
    );
    if (clear) {
      // An upper layer rests on the lower layers under its spot.
      const support = itemSurfaceSupport(host, hostDims, placed, guestDims, polygon);
      const y = support.supported ? layeredBase(support, placed, guestDims, siblings, polygon) : spot.position.y;
      return { position: { ...spot.position, y }, rotationY: spot.rotationY };
    }
  }
  return onTopSpot(host, hostDims, guest, guestDims, siblings, polygon);
}
