import { ConflictException } from '@nestjs/common';
import { ACIK_KATALOG_VENDOR_SLUG, DISPLAY_ONLY_SOURCES } from '@keyif/catalog-manifest/display-only';

/**
 * S5 (docs/tasks/catalog/S5-display-only-abo.md): the ONE rule that says whether a product may be sold, quoted or inquired
 * about. A display-only product (Renoda Açık Katalog, ABO data set, CC BY 4.0) is shown in the catalogue and the editor but
 * never sold. Every commerce path (inquiries, product Q&A, and S8's cart/order code) calls `isPurchasable` / `assertPurchasable`
 * here; clients only read the `displayOnly` field the API derives from it and never re-derive it.
 *
 * Fail closed: any arm makes a product display-only — the vendor (a hand-made listing under the ABO vendor), the product's own
 * source (an ABO anchor under any vendor) or its source model's product (an attached family sibling of an ABO anchor).
 * Derived, not stored: nothing to backfill or keep in sync with the importer.
 */

export const DISPLAY_ONLY_VENDOR_SLUGS: readonly string[] = Object.freeze([ACIK_KATALOG_VENDOR_SLUG]);
export { DISPLAY_ONLY_SOURCES };

export const isDisplayOnlyVendorSlug = (slug: string): boolean => DISPLAY_ONLY_VENDOR_SLUGS.includes(slug);

/** Spread into a product query's `select` / `include` (provenance relations; only the source name leaves the query). */
export const DISPLAY_ONLY_PRODUCT_SELECT = {
  catalogSourceProduct: { select: { source: true } },
  catalogSourceModel: { select: { sourceProduct: { select: { source: true } } } },
} as const;

/**
 * Every key is required (values may be null): a query that forgot one of the selects above does not type-check, so a caller can
 * never get "purchasable" for an ABO row just because the provenance was not loaded.
 */
export interface DisplayOnlyInput {
  vendor: { slug: string };
  catalogSourceProduct: { source: string } | null;
  catalogSourceModel: { sourceProduct: { source: string } } | null;
}

const isDisplayOnlySource = (source: string | undefined): boolean =>
  source !== undefined && DISPLAY_ONLY_SOURCES.includes(source);

export function isDisplayOnly(product: DisplayOnlyInput): boolean {
  // Fail closed at runtime too: a row that reached here without the selects (a cast, `any`, a raw row) is not purchasable.
  if (!product.vendor?.slug || product.catalogSourceProduct === undefined || product.catalogSourceModel === undefined) return true;
  return (
    isDisplayOnlyVendorSlug(product.vendor.slug) ||
    isDisplayOnlySource(product.catalogSourceProduct?.source) ||
    isDisplayOnlySource(product.catalogSourceModel?.sourceProduct.source)
  );
}

export const isPurchasable = (product: DisplayOnlyInput): boolean => !isDisplayOnly(product);

export const PRODUCT_DISPLAY_ONLY = 'PRODUCT_DISPLAY_ONLY';
export const VENDOR_DISPLAY_ONLY = 'VENDOR_DISPLAY_ONLY';

/** 409 `PRODUCT_DISPLAY_ONLY` for a display-only product: the guard for inquiries, product Q&A and any cart/order/quote code. */
export function assertPurchasable(product: DisplayOnlyInput): void {
  if (isDisplayOnly(product))
    throw new ConflictException({
      code: PRODUCT_DISPLAY_ONLY,
      message: 'This is a display product and is not for sale.',
    });
}

/** The subset of `ids` that is display-only (one query), for paths that hold many products, e.g. a design's lines. */
export async function displayOnlyIds(
  prisma: { product: { findMany: (args: DisplayOnlyFindArgs) => Promise<(DisplayOnlyInput & { id: string })[]> } },
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await prisma.product.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, vendor: { select: { slug: true } }, ...DISPLAY_ONLY_PRODUCT_SELECT },
  });
  return new Set(rows.filter(isDisplayOnly).map((r) => r.id));
}
type DisplayOnlyFindArgs = {
  where: { id: { in: string[] } };
  select: { id: true; vendor: { select: { slug: true } } } & typeof DISPLAY_ONLY_PRODUCT_SELECT;
};

/** 409 `VENDOR_DISPLAY_ONLY` for a vendor-level inquiry (no product) to a display-only vendor. */
export function assertVendorSells(vendor: { slug: string }): void {
  if (isDisplayOnlyVendorSlug(vendor.slug))
    throw new ConflictException({
      code: VENDOR_DISPLAY_ONLY,
      message: 'This catalogue is for display only and takes no inquiries.',
    });
}
