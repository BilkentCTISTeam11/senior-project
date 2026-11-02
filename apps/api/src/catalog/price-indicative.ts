import { type ProductKind, type SurfacePriceUnit } from '../generated/prisma/client';

/**
 * CV2-16b1a §8 "Tahmini": the prices of an importer-bound vendor (a row in `catalog_import_vendors`, e.g. Renoda Stüdyo's
 * paints and Renoda Açık Katalog's ABO products) are estimates set by the importer, not a vendor's own quote. The relation
 * is selected as an id only; nothing else of the import row leaves the API.
 */
export const IMPORT_VENDOR_SELECT = { catalogImportVendor: { select: { id: true } } } as const;

export const isPriceIndicative = (vendor: {
  catalogImportVendor?: { id: string } | null;
}): boolean => vendor.catalogImportVendor != null;

/** A card's price unit: the SURFACE spec's unit (per m² or per litre); null for an object (priced per piece). */
export const cardPriceUnit = (
  kind: ProductKind,
  surface: { priceUnit: SurfacePriceUnit } | null | undefined,
): SurfacePriceUnit | null => (kind === 'SURFACE' ? (surface?.priceUnit ?? null) : null);
