/**
 * CV2-24 / 66-E E0: the draped-bedding data contract (spec `CV2-24-bedding-guests.md` rev 15 §4.2b.4, §4.2b.7, §5a.1, §5a.3).
 *
 * A duvet or fitted sheet asset may carry per-asset drape metadata (side/foot overhang, `down`, the reference bed size). The engine
 * only trusts it when the version's RULE row exists for the product's leaf and the metadata describes the bounds in use; anything
 * else (unknown version, vendor model, other category, inconsistent numbers) is "no drape": the product stays flat. This module is
 * pure data and checks; E0 wires nothing into placement or validation.
 *
 * `DRAPE_RULES_BY_VERSION` mirrors the `rules` table of `drape-v1.json` version 4 (catalogue branch,
 * `tools/catalog-cv216/blender/drape-v1.json`); `drapeCatalogue.parity.test.ts` checks it against the real file copied in `__fixtures__/` (E7a).
 */
import type { PlacedItem } from '@keyif/scene-schema';
import { itemDims } from './itemDims';
import { beddingLayerOf } from './softHost';
import type { ProductDims } from './validation';

export interface DrapeMeta {
  version: number;
  /** Overhang each side (m), measured from the support-footprint edge. */
  side: number;
  /** Overhang at the foot (m). */
  foot: number;
  /** The mattress top (rest plane) below the model origin (m); measured per asset. */
  down: number;
  /** Reference bed (mattress) width and length the asset was cut for (m). */
  refW: number;
  refL: number;
}

export interface FoldMeta { width: number; depth: number; height: number }

/** A leaf's version rule (§4.2b.7). */
export interface DrapeRule {
  /** Distance from the mattress head end to the start of the cover (m). */
  headOffsetM: number;
  /** Support footprint = reference size + margin (m). */
  supportMarginW: number;
  supportMarginL: number;
  /** side = foot = 0 required (the fitted sheet has no skirt). */
  zeroOverhang: boolean;
  /** Allowed `height - down` range (m), the cover's thickness above its rest plane. */
  heightAboveRest: { min: number; max: number };
}

/** Metadata tolerance (m) of the width and depth checks. */
export const DRAPE_TOLERANCE = 0.005;
/** Largest gap (m) between host and support footprint (plus head offset along depth) a draped guest may leave. */
export const DRAPE_UNDERSIZE_MAX = 0.12;
/** Minimum clearance (m) of the lowest draped point above the floor. */
export const DRAPE_FLOOR_CLEARANCE = 0.02;
/** A drape or fold guest's position may differ this much (m) from its derived spot (§5a.5, `drape-offset`). */
export const DRAPE_OFFSET_TOLERANCE = 0.01;
/** A drape or fold guest's rotation may differ this much (rad, 1 degree) from its host's (`drape-rotation`). */
export const DRAPE_ROTATION_TOLERANCE = Math.PI / 180;
/** Category slugs of the hosts a drape guest may sit on (the bed and the cot); any other host is `drape-host`. */
export const DRAPE_HOST_CATEGORIES: readonly string[] = ['yatak', 'cocuk-karyolasi'];
/** The DB CHECK range of the catalogue (migration 20261114120000_catalog_asset_drape; the rules table's duvet `sideM`/`footM`): `0 <= side, foot <= 0.35`, `0 < down <= 0.6`. */
export const DRAPE_OVERHANG_MAX = 0.35;
export const DRAPE_DOWN_MAX = 0.6;
/** `side = foot = 0` is compared with this float slack. */
const ZERO_EPS = 1e-6;

/** Leaves with an accepted rule, per `drape_version`. Version 3 is no longer accepted; an unlisted version fails closed. */
export const DRAPE_RULES_BY_VERSION: Readonly<Record<number, Readonly<Record<string, DrapeRule>>>> = {
  4: {
    'yorgan-nevresim': { headOffsetM: 0.55, supportMarginW: 0.025, supportMarginL: 0.008, zeroOverhang: false, heightAboveRest: { min: 0.05, max: 0.2 } },
    // 66-E E6b: the fitted sheet, a `down`-carrying guest (`|height - down - 0.007| <= 0.002`, params-24i.json: skin 0.007, margin 0.014).
    carsaf: { headOffsetM: 0, supportMarginW: 0.014, supportMarginL: 0.014, zeroOverhang: true, heightAboveRest: { min: 0.005, max: 0.009 } },
  },
};

/**
 * Leaves whose version-4 row is announced but not sent yet (`yatak-ortusu`: head offset 0.55 per D19, margins "set by the slab
 * rebuild"). It is NOT in the accepted set, so a `yatak-ortusu` with drape metadata stays flat until the catalogue sends its row.
 * (`carsaf` moved to the accepted set in E6b together with its `BEDDING_LAYERS`/`FIT_MODES` entries.)
 */
export const DRAPE_PENDING_LEAVES_BY_VERSION: Readonly<Record<number, readonly string[]>> = { 4: ['yatak-ortusu'] };

/** The accepted rule of a leaf for a drape version; null when the version is unknown or the leaf has no accepted row. */
export function drapeRuleFor(version: number, categorySlug: string | undefined): DrapeRule | null {
  if (categorySlug === undefined) return null;
  const leaves = Object.prototype.hasOwnProperty.call(DRAPE_RULES_BY_VERSION, version) ? DRAPE_RULES_BY_VERSION[version] : undefined;
  if (!leaves || !Object.prototype.hasOwnProperty.call(leaves, categorySlug)) return null;
  return leaves[categorySlug] ?? null;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Whether the metadata describes the bounds in use (version-4 checks, §4.2b.7):
 * `|width - 2 side - (refW + marginW)|`, `|depth - foot - (refL + marginL - headOffset)|` within 0.005, and
 * `height - down` inside the rule's range; a `zeroOverhang` rule also needs side = foot = 0. Non-finite input fails.
 */
export function drapeDescribesBounds(rule: DrapeRule, bounds: { width: number; depth: number; height: number }, drape: DrapeMeta): boolean {
  const { width, depth, height } = bounds;
  const { side, foot, down, refW, refL } = drape;
  if (![width, depth, height, side, foot, down, refW, refL].every(finite)) return false;
  if (width <= 0 || depth <= 0 || height <= 0 || side < 0 || foot < 0 || down <= 0 || down >= height) return false;
  if (side > DRAPE_OVERHANG_MAX + 1e-9 || foot > DRAPE_OVERHANG_MAX + 1e-9 || down > DRAPE_DOWN_MAX + 1e-9) return false; // E7a: the reference guard's range checks
  if (rule.zeroOverhang && (Math.abs(side) > ZERO_EPS || Math.abs(foot) > ZERO_EPS)) return false;
  if (Math.abs(width - 2 * side - (refW + rule.supportMarginW)) > DRAPE_TOLERANCE) return false;
  if (Math.abs(depth - foot - (refL + rule.supportMarginL - rule.headOffsetM)) > DRAPE_TOLERANCE) return false;
  // Rounded to 1e-6 like the Python reference, so a cover at exactly the range edge does not fail on float noise.
  const above = Math.round((height - down) * 1e6) / 1e6;
  return above >= rule.heightAboveRest.min && above <= rule.heightAboveRest.max;
}

/** The drape of dims (host-independent); null for a flat product. */
export function drapeOf(dims: { drape?: DrapeMeta | null } | null | undefined): DrapeMeta | null {
  return dims?.drape ?? null;
}

/** How far (m) the item's rest plane lies above its position y: the drape's `down` for a draped guest, 0 for a folded or non-drape one. */
export function drapeDownOf(item: Pick<PlacedItem, 'fold'>, dims: { drape?: DrapeMeta | null } | null | undefined): number {
  return item.fold === true ? 0 : (drapeOf(dims)?.down ?? 0);
}

/**
 * 66-E D1: whether a SURFACE item is a draped or folded layer-0 bedding guest (its dims, from `itemDims`, carry the drape, or `fold`
 * is set on a product with fold metadata): the cover a throw or pillow may stack on past the soft host's seat range.
 */
export function isDrapedLayerZero(
  item: Pick<PlacedItem, 'fold' | 'anchor'>,
  dims: { drape?: DrapeMeta | null; fold?: FoldMeta | null; categorySlug?: string } | null | undefined,
): boolean {
  if (!dims || item.anchor !== 'SURFACE') return false;
  if ((beddingLayerOf(dims.categorySlug) ?? 0) !== 0) return false;
  return item.fold === true ? !!dims.fold : drapeOf(dims) !== null;
}

/** The support footprint size (the cover's outline at its rest plane); the dims' own size when there is no drape. */
export function supportDimsOf(dims: { width: number; depth: number; drape?: DrapeMeta | null }): { width: number; depth: number } {
  const drape = drapeOf(dims);
  return drape ? { width: dims.width - 2 * drape.side, depth: dims.depth - drape.foot } : { width: dims.width, depth: dims.depth };
}

/**
 * 66-E E1: the ids of the scene's draped bedding guests, for the `bedding-drape-v1` scene capability: SURFACE items of a layer-0
 * bedding leaf (duvet, bedspread, fitted sheet) whose dims carry `drape`. Empty while no dims carry a drape (flag off, vendor
 * models, pinned older versions). The `fold` flag does not matter: a folded guest of a draped product is still `bedding-fold-v1`
 * content and its draped sibling state is one toggle away, so the scene needs both keys.
 */
export function drapedBeddingItemIds(
  scene: { items: readonly Pick<PlacedItem, 'id' | 'productId' | 'anchor' | 'config' | 'params' | 'fold'>[] },
  dimsById: ReadonlyMap<string, ProductDims>,
): Set<string> {
  const ids = new Set<string>();
  for (const item of scene.items) {
    if (item.anchor !== 'SURFACE') continue;
    // The folded state is judged on the draped sibling's metadata (see above), so the lookup ignores `fold`.
    const dims = itemDims({ ...item, fold: false }, dimsById);
    if (dims && drapeOf(dims) !== null && beddingLayerOf(dims.categorySlug) === 0) ids.add(item.id);
  }
  return ids;
}
