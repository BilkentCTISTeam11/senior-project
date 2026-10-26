import { type MaterialRef, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { openingProductIds, surfaceReferences } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { resolveCeilingKey } from './materials';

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
