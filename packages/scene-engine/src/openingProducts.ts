import {
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
  type StructureOpening,
} from '@keyif/scene-schema';

/**
 * Task 50-A: how far a door/window product's frame-inclusive width or height may differ from the
 * opening it replaces and still be offered as a fit. Picking it then resizes the opening to the
 * product. A real door leaf is never cut down to size, but a few centimetres of jamb lining are
 * ordinary on site.
 */
export const OPENING_PRODUCT_TOLERANCE = 0.05;

export interface OpeningProductRef {
  openingId: string;
  productId: string;
  variantId?: string;
}

/** Every opening of the room, wherever it is stored: outer walls and interior walls (50-E). */
export function roomOpenings(
  room: Pick<RoomDocument, 'openings'> & Partial<Pick<RoomDocument, 'structureOpenings'>>,
): (RoomOpening | StructureOpening)[] {
  return [...(room.openings ?? []), ...(room.structureOpenings ?? [])];
}

/**
 * The door/window products a scene fits into its room's openings. Given the room, a finish
 * whose opening no longer exists (removed since) is left out, so it is neither priced nor
 * validated.
 */
export function openingProductRefs(
  scene: Pick<SceneDocument, 'openings'>,
  room?: Pick<RoomDocument, 'openings'> & Partial<Pick<RoomDocument, 'structureOpenings'>>,
): OpeningProductRef[] {
  const ids = room ? new Set(roomOpenings(room).map((o) => o.id)) : null;
  return (scene.openings ?? []).flatMap((finish) =>
    finish.productId && (!ids || ids.has(finish.openingId))
      ? [
          {
            openingId: finish.openingId,
            productId: finish.productId,
            ...(finish.variantId ? { variantId: finish.variantId } : {}),
          },
        ]
      : [],
  );
}

export function openingProductIds(scene: Pick<SceneDocument, 'openings'>): string[] {
  return [...new Set(openingProductRefs(scene).map((r) => r.productId))];
}

/** True when a product's frame-inclusive size is within the tolerance of the opening's. */
export function productFitsOpening(
  product: { width: number; height: number },
  opening: Pick<RoomOpening, 'width' | 'height'>,
  tolerance = OPENING_PRODUCT_TOLERANCE,
): boolean {
  return (
    Math.abs(product.width - opening.width) <= tolerance + 1e-9 &&
    Math.abs(product.height - opening.height) <= tolerance + 1e-9
  );
}
