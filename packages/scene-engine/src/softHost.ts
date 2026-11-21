/**
 * Task 63 — soft hosts. A sofa, armchair or bed does not carry items (owner rule 2026-10-24) but accepts the guest
 * categories its rule lists (cushions). The guest rests on the seat plane, a fixed fraction of the host's model height
 * (the heightMap is a follow-up: most seeded sofas have none). One pure definition for the server and the editor.
 */
import type { AnchorType } from '@keyif/scene-schema';
import { isRecessGuest } from './recessPlacement';
import { surfaceSupport, type SurfaceSupport } from './surfaceSupport';
import type { Footprint } from './geometry';
import type { ProductDims } from './validation';

export const SOFT_SEAT_MIN_FRACTION = 0.05;
export const SOFT_SEAT_MAX_FRACTION = 0.95;
/** A model whose height is outside this band is not trusted to carry the fraction (fail closed). Metres. */
export const SOFT_HOST_HEIGHT_BAND = { min: 0.3, max: 1.3 } as const;
/**
 * Below this height the model is a platform/divan bed (or a low sofa): its top is the mattress/seat itself, not a
 * headboard or backrest, so the seat plane is `LOW_MODEL_SEAT_FRACTION` of the height instead of the rule's fraction.
 */
export const LOW_MODEL_HEIGHT = 0.6;
export const LOW_MODEL_SEAT_FRACTION = 0.9;

/**
 * Task 66-D: the four bedding categories and their layer on one bed (a lower layer rests under a higher one: bedspread or
 * duvet < throw < pillow). Keyed by category slug, so it lives with the soft-host rules.
 */
export const BEDDING_LAYERS: Readonly<Record<string, number>> = {
  'yatak-ortusu': 0,
  'yorgan-nevresim': 0,
  battaniye: 1,
  yastik: 2,
};

/** 66-D: a pillow's head edge rests this far from the host bbox's head (local -Z) end, metres. */
export const BED_HEAD_ZONE_OFFSET = 0.1;

/** The bedding layer of a category slug (0 lowest), or null for any other category. */
export function beddingLayerOf(categorySlug: string | undefined | null): number | null {
  return categorySlug && Object.hasOwn(BEDDING_LAYERS, categorySlug) ? BEDDING_LAYERS[categorySlug]! : null;
}

/** 66-D: two bedding guests of different layers (duvet under pillow) overlap by design; the same layer, or any non-bedding guest, still warns. The one definition validation and the editor share. */
export function beddingLayersDiffer(a: Pick<ProductDims, 'categorySlug'>, b: Pick<ProductDims, 'categorySlug'>): boolean {
  const la = beddingLayerOf(a.categorySlug), lb = beddingLayerOf(b.categorySlug);
  return la !== null && lb !== null && la !== lb;
}

/** Bedding guests are accepted on a host only through its soft-host list, never through `carriesItems` (66-D, CV2-24 E5). */
export function isBeddingGuest(guest: Pick<ProductDims, 'categorySlug'> | undefined): boolean {
  return beddingLayerOf(guest?.categorySlug) !== null;
}

/** Whether `host` carries `guest` through `carriesItems`: true except for a bedding guest (soft-host list only). */
export function hostCarriesGuest(host: Pick<ProductDims, 'carriesItems'>, guest: Pick<ProductDims, 'categorySlug'> | undefined): boolean {
  return host.carriesItems === true && !isBeddingGuest(guest);
}

/** The seat fraction a FLOOR host offers this guest, or null when it is not a soft host for it. */
export function softSeatFraction(
  host: ProductDims,
  hostAnchor: AnchorType,
  guest: Pick<ProductDims, 'categorySlug'>,
): number | null {
  const f = host.softHostSeatFraction;
  if (hostAnchor !== 'FLOOR' || typeof f !== 'number' || !Number.isFinite(f)) return null;
  if (f < SOFT_SEAT_MIN_FRACTION || f > SOFT_SEAT_MAX_FRACTION) return null;
  if (!guest.categorySlug || !host.softHostGuests?.includes(guest.categorySlug)) return null;
  if (!(host.height >= SOFT_HOST_HEIGHT_BAND.min && host.height <= SOFT_HOST_HEIGHT_BAND.max)) return null;
  return host.height < LOW_MODEL_HEIGHT ? LOW_MODEL_SEAT_FRACTION : f;
}

/**
 * Whether `host` (placed with `hostAnchor`) may carry `guest`: the recess capability for a recessed guest, otherwise
 * `carriesItems` or the soft-host list. The one definition the picker, drag, bundles, replacement and validation share.
 */
export function hostAcceptsGuest(host: ProductDims | undefined, hostAnchor: AnchorType, guest: ProductDims | undefined): boolean {
  if (!host) return false;
  if (isRecessGuest(guest)) return host.acceptsRecessed === true;
  return hostCarriesGuest(host, guest) || (guest !== undefined && softSeatFraction(host, hostAnchor, guest) !== null);
}

/** The y range a soft guest may rest in (fraction edits or a rollback never make saved cushions unsavable). */
export function softSeatRange(bottomY: number, height: number) {
  return { min: bottomY + SOFT_SEAT_MIN_FRACTION * height, max: bottomY + SOFT_SEAT_MAX_FRACTION * height };
}

export type SeatSupport =
  | { supported: true; topY: number; source: 'seat-fraction'; range: { min: number; max: number } }
  | Extract<SurfaceSupport, { supported: false }>;

/** Footprint support as `surfaceSupport` (no heightMap), with the top at the seat plane. */
export function softSeatSupport(
  host: Footprint,
  bottomY: number,
  height: number,
  fraction: number,
  guest: Footprint,
): SeatSupport {
  const base = surfaceSupport(host, bottomY, height, undefined, guest);
  if (!base.supported) return base;
  return { supported: true, topY: bottomY + fraction * height, source: 'seat-fraction', range: softSeatRange(bottomY, height) };
}
