import { PlacedItemSchema, Vec2Schema, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { homeItemBoxesOf, itemDims, type HomeItemDims, type PlanFurnitureItem, type PricedProduct } from '@keyif/scene-engine';

/**
 * PRO-V1-3 (docs/tasks/pro/PRO-V1-3-furniture-plan.md §4): the pure half of `GET /home-designs/:id/furniture`. The service reads each placed
 * room's outline, ceiling and member design's `scene.items` (unvalidated) and one catalogue; this turns them into the plan's items.
 *
 * Position, yaw and skips are `homeItemBoxesOf`'s (the home view's design-item boxes), so the plan and the 3D view agree; the size is
 * `itemDims` WITHOUT the view's ceiling clamp; surface guests (`parentItemId`) are left out; an item whose product is not in the catalogue
 * any more (deleted) is counted as `unknownProduct`.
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

function parseItems(raw: unknown): PlacedItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((i) => {
    const parsed = PlacedItemSchema.safeParse(i);
    return parsed.success ? [parsed.data] : [];
  });
}

export function buildFurniture(rooms: readonly FurnitureRoomInput[], dims: ReadonlyMap<string, HomeItemDims>, priced: ReadonlyMap<string, PricedProduct>): FurnitureResult {
  const items: PlanFurnitureItem[] = [];
  let unknownProduct = 0;
  for (const room of rooms) {
    const polygon = Vec2Schema.array().min(3).safeParse(room.floorPolygon);
    if (!polygon.success || !Number.isFinite(room.ceilingHeight) || room.ceilingHeight <= 0) continue;
    const geometry = { floorPolygon: polygon.data as Vec2[], ceilingHeight: room.ceilingHeight };
    const own = parseItems(room.items).filter((i) => i.parentItemId === undefined);
    const known = own.filter((i) => dims.has(i.productId));
    unknownProduct += own.length - known.length;
    const byId = new Map(known.map((i) => [i.id, i]));
    for (const box of homeItemBoxesOf(known, dims, geometry).objects) {
      const item = byId.get(box.i);
      const size = item ? itemDims(item, dims) : undefined;
      if (!item || !size) continue;
      const p = priced.get(item.productId);
      items.push({
        spaceId: room.spaceId,
        itemId: item.id,
        productId: item.productId,
        variantId: item.variantId ?? null,
        name: p?.name ?? '',
        variantName: (item.variantId && p?.variants.find((v) => v.id === item.variantId)?.name) || null,
        vendorName: p && !p.configTemplate ? p.vendor.companyName : null,
        x: box.x,
        y: box.y,
        z: box.z,
        w: round3(size.width),
        d: round3(size.depth),
        h: round3(size.height),
        r: box.r,
      });
    }
  }
  return { items, skipped: { unknownProduct } };
}
