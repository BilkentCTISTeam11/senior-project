import { PlacedItemSchema, Vec2Schema, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { type ExternalProductFacts, homeItemBoxesOf, isExternalItem, itemDims, withExternalDims, type HomeItemDims, type PlanFurnitureItem, type PricedProduct } from '@keyif/scene-engine';

/**
 * PRO-V1-3 (docs/tasks/pro/PRO-V1-3-furniture-plan.md §4): the pure half of `GET /home-designs/:id/furniture`. The service reads each placed
 * room's outline, ceiling and member design's `scene.items` (unvalidated) and one catalogue; this turns them into the plan's items.
 *
 * Position, yaw and skips are `homeItemBoxesOf`'s (the home view's design-item boxes), so the plan and the 3D view agree. The size drawn
 * and listed is the product's CATALOGUE size (`listing`: the listed width/depth/height, e.g. Ege Kanepe 228×98), not the measured 3D
 * model bounds the engine uses, axis by axis falling back to the 3D size where the listing has none; a configured or stretched item keeps
 * its own size (`itemDims`). No ceiling clamp. Surface guests (`parentItemId`) are left out; an item whose product is not in the catalogue
 * any more (deleted) is counted as `unknownProduct`. An off-platform item (PRO-V1-8) is always drawn: with the row's size and name, or with the
 * size it was saved with and no name when its product is deleted.
 */

export interface FurnitureRoomInput {
  spaceId: string;
  floorPolygon: unknown;
  ceilingHeight: number;
  items: unknown;
}

export interface FurnitureResult {
  items: PlanFurnitureItem[];
  skipped: { unknownProduct: number };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
const listed = (v: number | undefined, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback);

/** The catalogue (listing) size of a product, as `catalogForProductIds`'s `fixtures` carry it. */
export type ListingSize = Pick<HomeItemDims, 'width' | 'depth' | 'height'>;

function parseItems(raw: unknown): PlacedItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((i) => {
    const parsed = PlacedItemSchema.safeParse(i);
    return parsed.success ? [parsed.data] : [];
  });
}

export function buildFurniture(
  rooms: readonly FurnitureRoomInput[],
  catalogueDims: ReadonlyMap<string, HomeItemDims>,
  priced: ReadonlyMap<string, PricedProduct>,
  listing: ReadonlyMap<string, ListingSize>,
  external: ReadonlyMap<string, ExternalProductFacts> = new Map(),
): FurnitureResult {
  const itemsOf = new Map(rooms.map((r) => [r, parseItems(r.items)]));
  const dims = withExternalDims(catalogueDims, [...itemsOf.values()].flat(), external);
  // The engine dims with the listed size where there is one, so `itemDims` then applies a config or a stretch on top as usual.
  const sized = new Map<string, HomeItemDims>();
  for (const [id, d] of dims) {
    const l = listing.get(id);
    sized.set(id, l ? { ...d, width: listed(l.width, d.width), depth: listed(l.depth, d.depth), height: listed(l.height, d.height) } : d);
  }
  const items: PlanFurnitureItem[] = [];
  let unknownProduct = 0;
  for (const room of rooms) {
    const polygon = Vec2Schema.array().min(3).safeParse(room.floorPolygon);
    if (!polygon.success || !Number.isFinite(room.ceilingHeight) || room.ceilingHeight <= 0) continue;
    const geometry = { floorPolygon: polygon.data as Vec2[], ceilingHeight: room.ceilingHeight };
    const own = (itemsOf.get(room) ?? []).filter((i) => i.parentItemId === undefined);
    const known = own.filter((i) => dims.has(i.productId));
    unknownProduct += own.length - known.length;
    const byId = new Map(known.map((i) => [i.id, i]));
    for (const box of homeItemBoxesOf(known, dims, geometry).objects) {
      const item = byId.get(box.i);
      const size = item ? itemDims(item, sized) : undefined;
      if (!item || !size) continue;
      const p = priced.get(item.productId);
      items.push({
        spaceId: room.spaceId,
        itemId: item.id,
        productId: item.productId,
        variantId: item.variantId ?? null,
        name: p?.name ?? external.get(item.productId)?.name ?? '',
        variantName: (item.variantId && p?.variants.find((v) => v.id === item.variantId)?.name) || null,
        vendorName: p && !p.configTemplate ? p.vendor.companyName : null,
        x: box.x,
        y: box.y,
        z: box.z,
        w: round3(size.width),
        d: round3(size.depth),
        h: round3(size.height),
        r: box.r,
        ...(isExternalItem(item) ? { external: true as const } : {}),
      });
    }
  }
  return { items, skipped: { unknownProduct } };
}
