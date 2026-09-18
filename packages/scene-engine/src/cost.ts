/**
 * FR-DSN-15/16 — running cost summary: per item (incl. variant delta), subtotal per vendor,
 * grand total. Captured objects are never priced (FR-SCAN-10). Pure function; the server
 * computes the authoritative figures from the catalog at save/inquiry time.
 */
import { type SceneDocument } from '@keyif/scene-schema';

export interface PricedProduct {
  productId: string;
  name: string;
  price: number;
  currency: string;
  vendor: { id: string; slug: string; companyName: string };
  variants: { id: string; name: string; priceDelta: number }[];
}

export interface CostLine {
  itemId: string;
  productId: string;
  name: string;
  variantName: string | null;
  unitPrice: number;
  vendorId: string;
}

export interface VendorSubtotal {
  vendorId: string;
  vendorSlug: string;
  companyName: string;
  itemCount: number;
  subtotal: number;
}

export interface CostSummary {
  currency: string;
  lines: CostLine[];
  vendors: VendorSubtotal[];
  total: number;
  itemCount: number;
  /** Items whose product is missing from the catalog snapshot (deleted listing). */
  unpriced: string[];
}

export function summarizeCost(scene: SceneDocument, products: ReadonlyMap<string, PricedProduct>): CostSummary {
  const lines: CostLine[] = [];
  const unpriced: string[] = [];
  let currency = 'TRY';
  for (const item of scene.items) {
    const p = products.get(item.productId);
    if (!p) {
      unpriced.push(item.id);
      continue;
    }
    currency = p.currency;
    const variant = item.variantId ? p.variants.find((v) => v.id === item.variantId) : undefined;
    lines.push({
      itemId: item.id,
      productId: p.productId,
      name: p.name,
      variantName: variant?.name ?? null,
      unitPrice: round2(p.price + (variant?.priceDelta ?? 0)),
      vendorId: p.vendor.id,
    });
  }
  const byVendor = new Map<string, VendorSubtotal>();
  for (const line of lines) {
    const p = products.get(line.productId)!;
    const v = byVendor.get(line.vendorId) ?? { vendorId: p.vendor.id, vendorSlug: p.vendor.slug, companyName: p.vendor.companyName, itemCount: 0, subtotal: 0 };
    v.itemCount += 1;
    v.subtotal = round2(v.subtotal + line.unitPrice);
    byVendor.set(line.vendorId, v);
  }
  const vendors = [...byVendor.values()].sort((a, b) => b.subtotal - a.subtotal);
  return {
    currency,
    lines,
    vendors,
    total: round2(vendors.reduce((s, v) => s + v.subtotal, 0)),
    itemCount: lines.length,
    unpriced,
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
