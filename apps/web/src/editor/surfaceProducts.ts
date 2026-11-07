import { type MaterialRef, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { openingProductIds, surfaceReferences } from '@keyif/scene-engine';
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
      ...scene.items.map((item) => item.productId),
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
  return paint ?? materialByKey(ref.key).color;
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
  return paint ?? materialByKey(ref.key).color;
}
