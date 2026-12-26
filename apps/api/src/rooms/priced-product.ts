import { type PricedProduct, pricedSurface } from '@keyif/scene-engine';
import type { Prisma } from '../generated/prisma/client';
import { PLACEMENT_CATEGORY_SELECT } from '../catalog/placement';
import { paramSpecOf } from '../catalog/param-spec';
import { PLATFORM_BINDING_SELECT, TEMPLATE_REF_SELECT } from '../config-lines/template-visibility';

/**
 * The product row the scene catalogue reads (`DesignsService.loadCatalogue`). Exported so a caller outside the service
 * (S4-01 panel demo script) loads exactly the shape `pricedProductOf` maps.
 */
export const CATALOGUE_PRODUCT_INCLUDE = {
  surface: true,
  opening: true,
  curtain: true,
  paramSpec: true,
  vendor: { select: { id: true, slug: true, companyName: true, status: true, isTest: true, ...PLATFORM_BINDING_SELECT } },
  category: { select: PLACEMENT_CATEGORY_SELECT },
  variants: { select: { id: true, name: true, priceDelta: true } },
  configTemplate: { select: TEMPLATE_REF_SELECT },
  assets: {
    where: { isCurrent: true, status: 'VALIDATED' },
    select: { id: true, version: true, isCurrent: true, status: true, glbUrl: true, heightMap: true, boundsWidth: true, boundsDepth: true, boundsHeight: true, recessDepth: true, recessShape: true, drapeVersion: true, drapeSide: true, drapeFoot: true, drapeDown: true, drapeRefW: true, drapeRefL: true, foldGlbUrl: true, foldMobileGlbUrl: true, foldBoundsWidth: true, foldBoundsDepth: true, foldBoundsHeight: true, foldTriangleCount: true, foldFileSize: true },
    orderBy: { version: 'desc' },
    take: 1,
  },
} as const satisfies Prisma.ProductInclude;

export type CatalogueProductRow = Prisma.ProductGetPayload<{ include: typeof CATALOGUE_PRODUCT_INCLUDE }>;

/**
 * S4-01 (amendment 8): the one row → priced-entry mapping of the scene catalogue (what `summarizeCost` prices), pure.
 * `visible` is the row's `placeable` answer: a hidden product keeps its name and price but no surface/opening role.
 * `paramSpec` is the parsed spec when the caller already has it (the service parses it once for the dims too).
 */
export function pricedProductOf(
  p: CatalogueProductRow,
  visible: boolean,
  paramSpec: ReturnType<typeof paramSpecOf> = p.kind === 'SURFACE' ? null : paramSpecOf(p.paramSpec),
): PricedProduct {
  const vendor = { id: p.vendor.id, slug: p.vendor.slug, companyName: p.vendor.companyName };
  const variants = p.variants.map((v) => ({ id: v.id, name: v.name, priceDelta: Number(v.priceDelta) }));
  if (p.kind === 'SURFACE') {
    return {
      surface: visible && p.surface ? pricedSurface(p.surface, p.category.slug) : undefined,
      productId: p.id,
      name: p.name,
      price: Number(p.price),
      currency: p.currency,
      vendor,
      variants,
    };
  }
  return {
    opening: visible && p.opening ? { openingType: p.opening.openingType } : undefined,
    // CV3-01b §6.2: a template product is never priced by its list price or vendor (summarizeCost leaves it unpriced).
    ...(p.configTemplate ? { configTemplate: { lineId: p.configTemplate.lineId } } : {}),
    // CV2-16e0b: plumbing for 16e0c; `summarizeCost` does not read it yet.
    ...(paramSpec ? { paramSpec: { priceUnit: paramSpec.priceUnit, basePrice: paramSpec.basePrice, minBillable: paramSpec.minBillable, revision: paramSpec.revision } } : {}),
    productId: p.id,
    name: p.name,
    price: Number(p.price),
    currency: p.currency,
    vendor,
    variants,
  };
}
