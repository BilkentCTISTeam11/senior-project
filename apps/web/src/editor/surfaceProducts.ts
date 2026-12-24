import { type MaterialRef, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { isExternalItem, openingProductIds, pricedSurface, surfaceReferences, type PricedSurface } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { materialByKey, resolveCeilingKey } from './materials';

export type SurfaceTarget = 'FLOOR' | 'WALL' | 'CEILING';
export interface SurfaceSpec {
  productId: string;
  targets: SurfaceTarget[];
  priceUnit: 'M2' | 'LITRE';
  repeatWidth: number;
  repeatHeight: number;
  colorMapUrl: string | null;
  normalMapUrl: string | null;
  roughnessMapUrl: string | null;
  paintHex: string | null;
  paintCode: string | null;
  coverageM2PerLitre: number | null;
  coats: number;
  /** CV2-18: vendor waste override (percent) and m² per box/roll; absent from an older API. */
  wastePct?: number | null;
  packM2?: number | null;
}
export interface OpeningSpec {
  productId: string;
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
  /** CV2-16d0a: optional (null = as before). Metres. */
  clearWidth?: number | null;
  clearHeight?: number | null;
  sillHeight?: number | null;
  slideDepth?: number | null;
  stackHint?: 'LEFT' | 'RIGHT' | null;
  /**
   * CV2-16g1b-1a-i: how a SLIDING product moves (importer-only; the vendor form never sends it and the API refuses it). Read-only here.
   * For SURFACE `clearWidth/clearHeight` are the hole the leaf overhangs.
   */
  slideMode?: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null;
}

export function surfaceRef(
  scene: SceneDocument,
  target: SurfaceTarget,
  wallIndex?: number,
): MaterialRef {
  if (target === 'FLOOR') return scene.floor;
  if (target === 'CEILING') return { ...scene.ceiling, key: resolveCeilingKey(scene.ceiling?.key) };
  return scene.walls.find((w) => w.wallIndex === wallIndex)?.material ?? scene.defaultWall;
}

/** 51-B: a column's or interior wall's material, else the room's default wall material. */
export function structureSurfaceRef(scene: SceneDocument, structureId: string): MaterialRef {
  return scene.structureFinishes?.find((f) => f.structureId === structureId)?.material ?? scene.defaultWall;
}

/** The effective wall override is shared by the picker and renderer. Missing products keep their library key. */
export function resolveSurface(
  ref: MaterialRef,
  products: Record<string, EditorProduct>,
  target: SurfaceTarget,
) {
  const candidate = ref.productId ? products[ref.productId] : undefined;
  const product =
    candidate?.kind === 'SURFACE' &&
    candidate.available &&
    candidate.surface?.targets.includes(target)
      ? candidate
      : undefined;
  return {
    key: ref.key,
    product,
    variant: product?.variants.find((v) => v.id === ref.variantId),
    unavailable: Boolean(ref.productId && !product),
  };
}

export function editorProductIds(scene: SceneDocument, room?: RoomDocument): string[] {
  return [
    ...new Set([
      // PRO-V1-8: an off-platform product is not in the catalogue (`external/externalItems.ts` maps it).
      ...scene.items.filter((item) => !isExternalItem(item)).map((item) => item.productId),
      ...surfaceReferences(scene, room).flatMap((ref) =>
        ref.material.productId ? [ref.material.productId] : [],
      ),
      ...openingProductIds(scene),
    ]),
  ];
}

export function productSurfaceRef(
  fallback: MaterialRef,
  productId: string,
  variantId?: string,
): MaterialRef {
  return { key: fallback.key, productId, ...(variantId ? { variantId } : {}) };
}

/** LV-8 ADR-1: the solid colour of a ref: its free `colorHex` wins, else its library key's colour. */
export function refColorOf(ref: MaterialRef): string {
  return ref.colorHex ?? materialByKey(ref.key).color;
}

/**
 * The solid colour of a wall's body: outer face, top, ends, reveals, its corner half and (51-A) the
 * floor slab's side under it, which reads as the same face continuing down. A vendor paint gives
 * its own colour. A textured product keeps its fallback library colour outside, as before.
 */
export function wallBodyColorOf(
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  wallIndex: number,
): string {
  const ref = surfaceRef(scene, 'WALL', wallIndex);
  const product = resolveSurface(ref, products, 'WALL').product;
  const paint = product?.surface?.priceUnit === 'LITRE' ? product.surface.paintHex : null;
  return paint ?? refColorOf(ref);
}

/**
 * 57-C: the solid colour of the ceiling slab's cut (the rim's top and room-facing face), resolved
 * like the ceiling plane: a vendor ceiling paint gives its own colour, otherwise (no product, or a
 * textured / unusable one) the resolved ceiling key's library colour.
 */
export function ceilingColorOf(scene: SceneDocument, products: Record<string, EditorProduct>): string {
  const ref = surfaceRef(scene, 'CEILING');
  const product = resolveSurface(ref, products, 'CEILING').product;
  const paint = product?.surface?.priceUnit === 'LITRE' ? product.surface.paintHex : null;
  return paint ?? refColorOf(ref);
}

/**
 * CV2-18: the one typed place that builds the cost-side surface of an editor product (the API does the same through
 * `pricedSurface(row, category.slug)`). A payload without a slug can only be a legacy shape; it is priced without a category
 * default (waste 0) on purpose (a dev warning is logged), never by an accidental empty string at the call site.
 * Every live source (editor batch, share view via the batch, product detail) carries the slug; see `catalog-surfaces.e2e.ts`.
 */
export const LEGACY_SURFACE_CATEGORY = 'legacy-no-category';
export function pricedEditorSurface(p: EditorProduct): PricedSurface | undefined {
  if (p.kind !== 'SURFACE' || !p.available || !p.surface) return undefined;
  if (p.categorySlug === undefined && import.meta.env.DEV)
    console.warn(`[CV2-18] surface product ${p.id} has no categorySlug: priced without a category waste default.`);
  return pricedSurface(p.surface, p.categorySlug ?? LEGACY_SURFACE_CATEGORY);
}
