import { type CostSummary, type PricedProduct, type RunCostLine, type TemplateCatalog, summarizeCost } from '@keyif/scene-engine';
import { CONFIG_MODULE_CATEGORY_SLUG, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { pricedEditorSurface } from './surfaceProducts';

/** Client-side mirror of the server summary (same engine): the cost of a scene with the editor's product cache. */
export function costOf(
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  room?: RoomDocument | null,
  templates?: TemplateCatalog,
  runLines?: RunCostLine[],
): CostSummary {
  const priced = new Map<string, PricedProduct>();
  for (const p of Object.values(products)) {
    priced.set(p.id, {
      surface: pricedEditorSurface(p),
      opening: p.available && p.opening ? { openingType: p.opening.openingType } : undefined,
      // CV3-01b: a template product is never priced by its list price or vendor (as on the server). The reserved leaf
      // holds template products only, so it marks one whose line is DRAFT too (served with `configTemplate: null`).
      ...(p.configTemplate || p.categorySlug === CONFIG_MODULE_CATEGORY_SLUG
        ? { configTemplate: { lineId: p.configTemplate?.lineId ?? '' } }
        : {}),
      // CV2-16e0b: plumbed from the catalogue like the server does; priced from 16e0c on.
      ...(p.paramSpec
        ? { paramSpec: { priceUnit: p.paramSpec.priceUnit, basePrice: p.paramSpec.basePrice, minBillable: p.paramSpec.minBillable, revision: p.paramSpec.revision } }
        : {}),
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
  // CV3-04 §8.2: the run lines come from the one `runPartsFor` selector, never a second run of the engine.
  return summarizeCost(scene, priced, room ?? undefined, templates, undefined, { runLines });
}
