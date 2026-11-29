import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import {
  beddingLayersDiffer,
  convexPolygonsOverlap,
  footprintCorners,
  hostAcceptsGuest,
  hostCarriesGuest,
  isRecessGuest,
  itemDims,
  itemSurfaceSupport,
  placedItemRotationY,
  productDimsOf,
  surfaceGuestFootprintOf,
  type ProductDims,
} from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { layeredBase } from './beddingLayers';
import { slotReplaced } from './beddingSlots';

/**
 * Task 66-A: the products that sit on a product ("Üzerindekiler"). Pure helpers, no store: the toolbar button, the list
 * sheet, the catalogue filter and the store's `addOnTop` all read the same definitions.
 */

/**
 * G1: the guests of `hostId` in placement order: SURFACE items whose `parentItemId` is the host (surface guests and
 * recessed guests). Kitchen slot guests, run members and modular members have their own tools and locks and are not listed.
 */
export function guestsOf(scene: Pick<SceneDocument, 'items'>, hostId: string): PlacedItem[] {
  return scene.items.filter(
    (item) =>
      item.parentItemId === hostId &&
      item.id !== hostId &&
      item.anchor === 'SURFACE' &&
      item.slot === undefined &&
      item.runId === undefined &&
      item.compositionId === undefined,
  );
}

/** G2: the client-side "can carry something" test on the host's editor product (the final authority stays `hostAcceptsGuest`). */
export function carriesAnything(
  product: Pick<EditorProduct, 'carriesItems' | 'acceptsRecessed' | 'softHostGuests'> | undefined,
): boolean {
  return Boolean(product && (product.carriesItems === true || product.acceptsRecessed === true || (product.softHostGuests?.length ?? 0) > 0));
}

/** Whether a placed item may be a host at all: a root FLOOR or WALL item (nesting is refused), not owned by a run or group. */
export function isHostItem(item: PlacedItem | undefined): item is PlacedItem {
  return (
    item !== undefined &&
    item.parentItemId === undefined &&
    (item.anchor === 'FLOOR' || item.anchor === 'WALL') &&
    item.runId === undefined &&
    item.slot === undefined &&
    item.compositionId === undefined
  );
}

/**
 * Whether the "Üzerindekiler" button/sheet applies to `item`: a host with at least one guest, or a host that can carry
 * something (the list then shows its empty state and "Üstüne ekle").
 */
export function showsGuestList(
  scene: Pick<SceneDocument, 'items'>,
  item: PlacedItem | undefined,
  product: Parameters<typeof carriesAnything>[0],
): boolean {
  if (!isHostItem(item)) return false;
  return guestsOf(scene, item.id).length > 0 || carriesAnything(product);
}

/** The rule's dims for one editor product. */
const dimsFor = (product: EditorProduct): ProductDims => productDimsOf(product);

/** G6: whether `host` (a placed item of `hostProduct`) may carry `guest`: the one shared `hostAcceptsGuest` rule. */
export function canCarry(host: Pick<PlacedItem, 'anchor'>, hostProduct: EditorProduct | undefined, guest: EditorProduct | undefined): boolean {
  if (!hostProduct || !guest) return false;
  return hostAcceptsGuest(dimsFor(hostProduct), host.anchor, dimsFor(guest));
}

/** The editor products of `products` that `host` accepts (the hydrated authority for the catalogue filter). */
export function acceptedBy(host: Pick<PlacedItem, 'anchor'>, hostProduct: EditorProduct | undefined, products: readonly EditorProduct[]): EditorProduct[] {
  return products.filter((product) => canCarry(host, hostProduct, product));
}

/**
 * Catalogue prefilter (a card has no dims yet): a `carriesItems` host keeps every card; a soft host keeps only the guest
 * categories its rule lists; a recess-only host keeps every card (a card carries no resolved recess depth, so the recess
 * fit is checked after hydration).
 */
export function cardAcceptedBy(
  hostProduct: Pick<EditorProduct, 'carriesItems' | 'acceptsRecessed' | 'softHostGuests'> | undefined,
  /** A MOD-8 series card has no category: it is no bedding or soft-host guest, and keeps the pre-66-D behaviour otherwise. */
  card: { category?: { slug: string } | null },
  /** A replaced guest's own category always stays listed, even when its host no longer accepts it (a legacy guest). */
  ownCategory?: string,
): boolean {
  if (!hostProduct) return false;
  const slug = card.category?.slug;
  if (slug !== undefined) {
    if (ownCategory !== undefined && slug === ownCategory) return true;
    // 66-D: a bedding card is listed through the soft-host list only, never through `carriesItems` (the engine's `hostCarriesGuest`).
    if (hostCarriesGuest(hostProduct, { categorySlug: slug })) return true;
    if (hostProduct.softHostGuests?.includes(slug)) return true;
  } else if (hostProduct.carriesItems === true) {
    return true;
  }
  return hostProduct.acceptsRecessed === true && (hostProduct.softHostGuests?.length ?? 0) === 0;
}

/** Clearance kept between the new guest and a sibling (metres). */
const SIBLING_GAP = 0.01;
/** Probe pitch (5 cm) and its per-axis cap. */
const PITCH = 0.05;
const GRID_MIN = 8;
const GRID_MAX = 48;

/**
 * G6: the first spot on `host` where an ordinary (not recessed) `guest` is supported and clear of every sibling guest.
 * Host-local probes on a 5 cm grid, nearest the host centre first (then row, column), so the first guest lands in the
 * middle and the next ones beside it. `support` is the shared `itemSurfaceSupport` (soft hosts offer the seat plane).
 * Null when nothing fits. Pure: nothing in the scene changes.
 */
export function onTopSpot(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  siblings: readonly { item: PlacedItem; dims: ProductDims }[],
  polygon: readonly Vec2[],
): { position: PlacedItem['position']; rotationY: number } | null {
  if (isRecessGuest(guestDims)) return null;
  const rotationY = placedItemRotationY(host, polygon);
  // 66-D: a sibling of another bedding layer (a duvet under a pillow) is free space: they overlap by design.
  // 66-E E6b: so is a sibling in the same exclusive slot (the new duvet replaces the bedspread).
  const occupied = siblings
    .filter(({ dims }) => !beddingLayersDiffer(guestDims, dims) && !slotReplaced(guestDims, dims))
    .map(({ item, dims }) => footprintCorners(surfaceGuestFootprintOf(item, dims, polygon)));
  const c = Math.cos(rotationY),
    s = Math.sin(rotationY);
  const nx = Math.min(GRID_MAX, Math.max(GRID_MIN, Math.ceil(hostDims.width / PITCH)));
  const nz = Math.min(GRID_MAX, Math.max(GRID_MIN, Math.ceil(hostDims.depth / PITCH)));
  const cells: { lx: number; lz: number; distance: number; row: number; col: number }[] = [{ lx: 0, lz: 0, distance: -1, row: -1, col: -1 }];
  for (let row = 0; row < nz; row++)
    for (let col = 0; col < nx; col++) {
      const lx = ((col + 0.5) / nx - 0.5) * hostDims.width;
      const lz = ((row + 0.5) / nz - 0.5) * hostDims.depth;
      cells.push({ lx, lz, distance: Math.hypot(lx, lz), row, col });
    }
  cells.sort((a, b) => a.distance - b.distance || a.row - b.row || a.col - b.col);
  for (const cell of cells) {
    const x = host.position.x + cell.lx * c + cell.lz * s;
    const z = host.position.z - cell.lx * s + cell.lz * c;
    const probe: PlacedItem = { ...guest, anchor: 'SURFACE', parentItemId: host.id, rotationY, position: { x, y: 0, z } };
    // 66-E E2: the probe is the guest's support footprint (a draped duvet's skirt may overhang a sibling's space) plus the gap.
    const support = surfaceGuestFootprintOf(probe, guestDims, polygon);
    const corners = footprintCorners({ ...support, width: support.width + 2 * SIBLING_GAP, depth: support.depth + 2 * SIBLING_GAP });
    if (occupied.some((other) => convexPolygonsOverlap(corners, other))) continue;
    const result = itemSurfaceSupport(host, hostDims, probe, guestDims, polygon);
    if (result.supported) return { position: { x, y: layeredBase(result, probe, guestDims, siblings, polygon), z }, rotationY };
  }
  return null;
}

/**
 * Dims of the placed siblings of `guest` on `host` (the guests of the host except `guest` itself), for `onTopSpot`; null
 * when one of them has no dims in the cache (its footprint is unknown, so no spot can be proven clear of it).
 */
export function siblingDims(
  scene: Pick<SceneDocument, 'items'>,
  hostId: string,
  guestId: string,
  dims: ReadonlyMap<string, ProductDims>,
): { item: PlacedItem; dims: ProductDims }[] | null {
  const result: { item: PlacedItem; dims: ProductDims }[] = [];
  for (const item of guestsOf(scene, hostId)) {
    if (item.id === guestId) continue;
    const d = itemDims(item, dims);
    if (!d) return null;
    result.push({ item, dims: d });
  }
  return result;
}

/** The copy key of an `addOnTop` refusal: a known `editor.*` key as it is, anything else (`NOT_FOUND`, an unknown code) the generic error. */
export function onTopReasonKey(reason: string | undefined): string {
  return reason?.startsWith('editor.') ? reason : 'common.error';
}

/**
 * The category slugs to send to the products endpoint (comma-separated `category`, descendants included) for a soft host,
 * so the server pages only what the host can carry; null for any other host (nothing to narrow server-side).
 */
export function hostCategoryScope(
  hostProduct: Pick<EditorProduct, 'carriesItems' | 'softHostGuests'> | undefined,
  ownCategory?: string,
): string[] | null {
  if (!hostProduct || hostProduct.carriesItems === true || !hostProduct.softHostGuests?.length) return null;
  return [...new Set([...hostProduct.softHostGuests, ...(ownCategory ? [ownCategory] : [])])];
}
