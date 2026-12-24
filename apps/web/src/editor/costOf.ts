import { type CostSummary, type LightStair, type PricedExternalProduct, type PricedProduct, type RunCostLine, type TemplateCatalog, summarizeCost } from '@keyif/scene-engine';
import { isConfigModuleCategorySlug, type RateCardV1, type RoomDocument, type SceneDocument, type StorageRateCardV1 } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { pricedEditorSurface } from './surfaceProducts';

/** CV3-05a5d: counts the reference-price evaluations of the cost summary (the render-count test pins a run drag adds none). */
export const costStats = { estimates: 0 };

/** Client-side mirror of the server summary (same engine): the cost of a scene with the editor's product cache. */
export function costOf(
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  room?: RoomDocument | null,
  templates?: TemplateCatalog,
  runLines?: RunCostLine[],
  /** CV3-05a5d: only the editor passes the Renoda reference card (opt-in); the summary then carries an indicative `estimate`. */
  estimate?: RateCardV1,
  /** CV3-09j: with `estimate`, the storage card, so the estimate also prices the storage modules and storage plinths. */
  estimateStorage?: StorageRateCardV1,
  /** CV3-11: with `estimate`, the room's stairs, so their step lights are priced. */
  stairs?: readonly LightStair[],
): CostSummary {
  const priced = new Map<string, PricedProduct>();
  // PRO-V1-8: off-platform products stand in a group of their own; one without a row (deleted, shared) has no name and no price.
  const external = new Map<string, PricedExternalProduct>();
  for (const p of Object.values(products)) {
    if (p.external) {
      if (p.external.row) external.set(p.id, { name: p.external.row.name, price: p.external.row.price });
      continue;
    }
    priced.set(p.id, {
      surface: pricedEditorSurface(p),
      opening: p.available && p.opening ? { openingType: p.opening.openingType } : undefined,
      // CV3-01b: a template product is never priced by its list price or vendor (as on the server). The reserved leaves
      // (kitchen and storage) hold template products only, so it marks one whose line is DRAFT too (served with `configTemplate: null`).
      ...(p.configTemplate || isConfigModuleCategorySlug(p.categorySlug)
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
  if (estimate) costStats.estimates++;
  return summarizeCost(scene, priced, room ?? undefined, templates, undefined, { runLines, external, ...(estimate ? { estimate, ...(estimateStorage ? { estimateStorage } : {}), ...(stairs ? { stairs } : {}) } : {}) });
}
