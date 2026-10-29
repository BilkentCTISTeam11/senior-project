import { type CostSummary, type PricedProduct, summarizeCost } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';

/** Client-side mirror of the server summary (same engine): the cost of a scene with the editor's product cache. */
export function costOf(
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  room?: RoomDocument | null,
): CostSummary {
  const priced = new Map<string, PricedProduct>();
  for (const p of Object.values(products)) {
    priced.set(p.id, {
      surface: p.kind === 'SURFACE' && p.available ? p.surface ?? undefined : undefined,
      opening: p.available && p.opening ? { openingType: p.opening.openingType } : undefined,
      productId: p.id,
      name: p.name,
      price: p.price,
      currency: p.currency,
      vendor: p.vendor,
      variants: p.variants.map((v) => ({
        id: v.id,
        name: v.name,
        priceDelta: v.priceDelta,
      })),
    });
  }
  return summarizeCost(scene, priced, room ?? undefined);
}
