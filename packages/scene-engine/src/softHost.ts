/**
 * Task 63 — soft hosts. A sofa, armchair or bed does not carry items (owner rule 2026-10-24) but accepts the guest
 * categories its rule lists (cushions). The guest rests on the seat plane, a fixed fraction of the host's model height
 * (the heightMap is a follow-up: most seeded sofas have none). One pure definition for the server and the editor.
 */
import type { AnchorType } from '@keyif/scene-schema';
import { isRecessGuest } from './recessPlacement';
import { DRAPE_FLOOR_CLEARANCE, DRAPE_HOST_CATEGORIES, DRAPE_UNDERSIZE_MAX } from './drape';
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
// 66-E E6b: `carsaf` is deliberately not flag-gated here (nor in FIT_MODES); no carsaf product exists anywhere yet, so nothing observes it.
export const BEDDING_LAYERS: Readonly<Record<string, number>> = {
  carsaf: 0,
  'yatak-ortusu': 0,
  'yorgan-nevresim': 0,
  battaniye: 1,
  yastik: 2,
};

/** 66-E E6b: the slot kinds of a bed (CV2-24 §4.2b.6, 66-E §9). */
export type BeddingSlotKind = 'pillow' | 'sheet' | 'top' | 'throw';

/**
 * 66-E E6b: bedding category slug -> slot kind (an engine constant, no DB column). `pillow` and `throw` allow several guests per bed;
 * `sheet` and `top` allow one (`BEDDING_EXCLUSIVE_SLOTS`): the full-bed covers (duvet, bedspread) exclude each other and a new one
 * replaces the old. The throw is not exclusive with the top cover and may lie over it. Parity-tested against the frozen carsaf data.
 */
export const BEDDING_SLOTS: Readonly<Record<string, BeddingSlotKind>> = {
  yastik: 'pillow',
  kirlent: 'pillow',
  carsaf: 'sheet',
  'yorgan-nevresim': 'top',
  'yatak-ortusu': 'top',
  battaniye: 'throw',
};

/** The slot kinds that hold at most one guest per bed. */
export const BEDDING_EXCLUSIVE_SLOTS: readonly BeddingSlotKind[] = ['sheet', 'top'];

/** The slot kind of a category slug, or null when it is not a bedding slot category. */
export function beddingSlotOf(categorySlug: string | undefined | null): BeddingSlotKind | null {
  return categorySlug && Object.hasOwn(BEDDING_SLOTS, categorySlug) ? BEDDING_SLOTS[categorySlug]! : null;
}

/**
 * 66-E E6b: whether `a` and `b` compete for one exclusive slot of a bed (two sheets, or a duvet / bedspread pair): the new one
 * replaces the old. Pillows and throws never compete.
 */
export function beddingSlotsConflict(a: Pick<ProductDims, 'categorySlug'>, b: Pick<ProductDims, 'categorySlug'>): boolean {
  const sa = beddingSlotOf(a.categorySlug);
  return sa !== null && BEDDING_EXCLUSIVE_SLOTS.includes(sa) && sa === beddingSlotOf(b.categorySlug);
}

/** 66-E E6b: the fitted sheet is a 7 mm skin no guest lifts for: pillows and throws rest on the seat plane over it. */
export const BEDDING_NO_LIFT_CATEGORIES: readonly string[] = ['carsaf'];

/**
 * 66-E D1: how far (m) above the soft host's seat range a layer > 0 bedding guest (throw, pillow) may rest when the host holds a draped
 * or folded layer-0 child: the cover is ~0.13 m high above its rest plane and the throw lies on top of it, past the 95 % band of a low
 * bed. Applies only with such a child (drape metadata, so the flag is on); the old accepted range stays a subset.
 */
export const BEDDING_STACK_ALLOWANCE = 0.25;

/** 66-D: a pillow's head edge rests this far from the host bbox's head (local -Z) end, metres. */
export const BED_HEAD_ZONE_OFFSET = 0.1;

/** The bedding layer of a category slug (0 lowest), or null for any other category. */
export function beddingLayerOf(categorySlug: string | undefined | null): number | null {
  return categorySlug && Object.hasOwn(BEDDING_LAYERS, categorySlug) ? BEDDING_LAYERS[categorySlug]! : null;
}

/**
 * 66-D: two bedding guests of different layers (duvet under pillow) overlap by design; the same layer, or any non-bedding guest, still
 * warns. 66-E E6b: the fitted sheet (layer 0) is also exempt with the duvet and the bedspread (the `top` slot), not with another sheet.
 * The one definition validation and the editor share.
 */
export function beddingLayersDiffer(a: Pick<ProductDims, 'categorySlug'>, b: Pick<ProductDims, 'categorySlug'>): boolean {
  const la = beddingLayerOf(a.categorySlug), lb = beddingLayerOf(b.categorySlug);
  if (la === null || lb === null) return false;
  if (la !== lb) return true;
  const sa = beddingSlotOf(a.categorySlug), sb = beddingSlotOf(b.categorySlug);
  return (sa === 'sheet' && sb === 'top') || (sa === 'top' && sb === 'sheet');
}

/** Bedding guests are accepted on a host only through its soft-host list, never through `carriesItems` (66-D, CV2-24 E5). */
export function isBeddingGuest(guest: Pick<ProductDims, 'categorySlug'> | undefined): boolean {
  return beddingLayerOf(guest?.categorySlug) !== null;
}

/** Whether `host` carries `guest` through `carriesItems`: true except for a bedding guest (soft-host list only). */
export function hostCarriesGuest(host: Pick<ProductDims, 'carriesItems'>, guest: Pick<ProductDims, 'categorySlug'> | undefined): boolean {
  return host.carriesItems === true && !isBeddingGuest(guest);
}

/**
 * The seat fraction a FLOOR host offers this guest, or null when it is not a soft host for it. 66-E: with `drape` (the guest has
 * one) the host must also be a bed or a cot (`DRAPE_HOST_CATEGORIES`), otherwise null.
 */
export function softSeatFraction(
  host: ProductDims,
  hostAnchor: AnchorType,
  guest: Pick<ProductDims, 'categorySlug'>,
  drape?: { down: number },
): number | null {
  if (drape && !(host.categorySlug && DRAPE_HOST_CATEGORIES.includes(host.categorySlug))) return null;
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

/**
 * Footprint support as `surfaceSupport` (no heightMap), with the top at the seat plane.
 * 66-E: with `drape` (`down`: the rest plane's depth below the model origin, `headOffset`: the cover's head offset from the rule,
 * default 0) the guest footprint is the draped SUPPORT footprint and two more tests apply after the footprint one: the lowest
 * draped point must clear the host bottom (`seat - down >= bottomY + DRAPE_FLOOR_CLEARANCE`, else `fold-required`) and the cover
 * may not be undersized (`host.width - guest.width` and `host.depth - (guest.depth + headOffset)` at most `DRAPE_UNDERSIZE_MAX`,
 * else `drape-undersize`). The footprint failure stays `footprint`/`no-support`; the caller that knows the folded model maps them.
 */
export function softSeatSupport(
  host: Footprint,
  bottomY: number,
  height: number,
  fraction: number,
  guest: Footprint,
  drape?: { down: number; headOffset?: number },
): SeatSupport {
  const base = surfaceSupport(host, bottomY, height, undefined, guest);
  if (!base.supported) return base;
  if (drape) {
    // Compared to a micron, as the catalogue's Python reference does.
    const micron = (n: number) => Math.round(n * 1e6);
    if (micron(fraction * height - drape.down) < micron(DRAPE_FLOOR_CLEARANCE)) return { supported: false, reason: 'fold-required' };
    if (micron(host.width - guest.width) > micron(DRAPE_UNDERSIZE_MAX) || micron(host.depth - (guest.depth + (drape.headOffset ?? 0))) > micron(DRAPE_UNDERSIZE_MAX))
      return { supported: false, reason: 'drape-undersize' };
  }
  return { supported: true, topY: bottomY + fraction * height, source: 'seat-fraction', range: softSeatRange(bottomY, height) };
}
