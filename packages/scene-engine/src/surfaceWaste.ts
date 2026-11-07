/**
 * CV2-18: waste allowance ("fire payı") of M2 surface finishes. Pure, shared by the editor cost sheet and the API.
 * Effective % = vendor override ?? category default ?? 0, clamped to 0..30. Paint (LITRE) never carries waste.
 */
export const MAX_WASTE_PCT = 30;

/** Category slug -> default waste percent. `boya` is intentionally absent (paint uses coats x coverage). */
export const CATEGORY_WASTE_DEFAULTS: Readonly<Record<string, number>> = Object.freeze({
  parke: 7,
  'zemin-kaplama': 7,
  fayans: 10,
  tas: 12,
  'duvar-kagidi': 12,
  'hali-kaplama': 10,
  'duvar-kaplama': 10,
  'tavan-kaplama': 8,
  'beton-mikrocement': 5,
});

export interface PricedSurface {
  priceUnit: 'M2' | 'LITRE';
  coverageM2PerLitre?: number | null;
  coats?: number;
  wastePct?: number | null;
  packM2?: number | null;
  /** Required so a caller that forgets the category does not compile. */
  categorySlug: string;
}

export interface SurfaceRowLike {
  priceUnit: 'M2' | 'LITRE';
  coverageM2PerLitre?: number | null;
  coats?: number | null;
  wastePct?: number | null;
  packM2?: number | null;
}

/** The one place both callers build the surface part of a PricedProduct. */
export function pricedSurface(row: SurfaceRowLike, categorySlug: string): PricedSurface {
  return {
    priceUnit: row.priceUnit,
    coverageM2PerLitre: row.coverageM2PerLitre ?? null,
    coats: row.coats ?? undefined,
    wastePct: row.wastePct ?? null,
    packM2: row.packM2 ?? null,
    categorySlug,
  };
}

const clampPct = (v: number): number =>
  Number.isFinite(v) ? Math.min(MAX_WASTE_PCT, Math.max(0, v)) : 0;

/** Effective waste percent of a surface product; 0 for LITRE. */
export function effectiveWastePct(
  surface: Pick<PricedSurface, 'priceUnit' | 'wastePct' | 'categorySlug'>,
): number {
  if (surface.priceUnit !== 'M2') return 0;
  return clampPct(surface.wastePct ?? CATEGORY_WASTE_DEFAULTS[surface.categorySlug] ?? 0);
}

/** Where the effective percent comes from (tooltip). */
export function wasteSource(surface: Pick<PricedSurface, 'wastePct'>): 'vendor' | 'category' {
  return surface.wastePct == null ? 'category' : 'vendor';
}
