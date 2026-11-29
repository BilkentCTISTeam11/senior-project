/**
 * Task 66-D — bedding on a bed: the size pick, the category spots and the layer lift. Pure, shared by the editor store and
 * (for the rules that validation reads) the server. The category table and the host rule live in `softHost.ts`.
 *
 * Axes (CV2-24 §4.1, 66-D §5.8): host-local X is the width, +Z the foot end of the bed's bbox, -Z the head end. Host-local
 * to world is `x*(c,-s) + z*(s,c)` with `c,s = cos,sin(rotationY)`, as `surfaceSpot` and `footprintCorners` do.
 */
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap, footprintCorners, placedItemRotationY, type Footprint } from './geometry';
import { BED_HEAD_ZONE_OFFSET, BEDDING_NO_LIFT_CATEGORIES, BEDDING_STACK_ALLOWANCE, beddingLayerOf, softSeatFraction, softSeatSupport } from './softHost';
import { guestBaseY, itemSurfaceSupport, surfaceGuestFootprintOf, type SurfaceSpot } from './surfacePlacement';
import { drapeDownOf, drapeOf, isDrapedLayerZero, supportDimsOf } from './drape';
import { beddingStateOf, foldedFits, type BeddingState } from './beddingState';
import { surfaceSupport } from './surfaceSupport';
import type { ProductDims } from './validation';

/** `match`: the largest member that fits (duvet, bedspread). `fitDown`: keep the chosen member while it fits, never upsize (pillow, throw). */
export type BeddingMode = 'match' | 'fitDown';

// 66-E E6b: `carsaf` is deliberately not flag-gated here (nor in BEDDING_LAYERS); no carsaf product exists anywhere yet, so nothing observes it.
const FIT_MODES: Readonly<Record<string, BeddingMode>> = {
  carsaf: 'match',
  'yorgan-nevresim': 'match',
  'yatak-ortusu': 'match',
  yastik: 'fitDown',
  battaniye: 'fitDown',
};

/** The pick mode of a bedding category slug, or null for any other category. */
export function beddingFitMode(categorySlug: string | undefined | null): BeddingMode | null {
  return categorySlug && Object.hasOwn(FIT_MODES, categorySlug) ? FIT_MODES[categorySlug]! : null;
}

/**
 * The host-local (x, z) centre where a bedding guest rests on a soft host whose guest list includes the guest's bedding category
 * (a bed, a cot, a sofa for a throw); null otherwise. Duvet, bedspread and throw: foot edge (local +Z) at the host bbox +Z end.
 * Pillow: head edge (local -Z) at the bbox -Z end plus `BED_HEAD_ZONE_OFFSET`. Always centred across.
 * 66-E E2: for a draped guest the SUPPORT foot edge is at the host bbox end, so the (outer bbox) centre is `+foot` further
 * (`host.depth/2 - depth/2 + foot`); a folded guest is passed with its folded dims (`itemDims`) and has no drape.
 */
export function beddingSpotLocal(
  hostDims: Pick<ProductDims, 'width' | 'depth' | 'softHostGuests'>,
  guestDims: Pick<ProductDims, 'depth' | 'categorySlug' | 'drape'>,
): { x: number; z: number } | null {
  const slug = guestDims.categorySlug;
  if (beddingLayerOf(slug) === null || !hostDims.softHostGuests?.includes(slug!)) return null;
  return slug === 'yastik'
    ? { x: 0, z: -hostDims.depth / 2 + BED_HEAD_ZONE_OFFSET + guestDims.depth / 2 }
    : { x: 0, z: hostDims.depth / 2 - guestDims.depth / 2 + (drapeOf(guestDims)?.foot ?? 0) };
}

/**
 * The world spot of a bedding guest on a soft host that lists its category, at the seat plane, or null when the host does not list it, the
 * guest is not bedding, or the footprint is not supported there (the caller decides: refuse or free-spot search).
 * The y is the seat plane; `beddingLayerLift` raises an upper layer.
 */
export function beddingSpot(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
  rotationY = placedItemRotationY(host, polygon),
): SurfaceSpot | null {
  const local = beddingSpotLocal(hostDims, guestDims);
  if (!local) return null;
  const c = Math.cos(rotationY), s = Math.sin(rotationY);
  const x = host.position.x + local.x * c + local.z * s;
  const z = host.position.z - local.x * s + local.z * c;
  const probe = { ...guest, rotationY, position: { x, y: 0, z } };
  const result = itemSurfaceSupport(host, hostDims, probe, guestDims, polygon);
  return result.supported ? { hostId: host.id, position: { x, y: guestBaseY(result.topY, guestDims, guest), z }, rotationY } : null;
}

const FIT_EPSILON = 1e-9;
const area = (d: Pick<ProductDims, 'width' | 'depth'>) => d.width * d.depth;

/**
 * Whether `member`, placed at its category spot on `host` (host-local, bed at the origin), passes the `surfaceSupport` rule on both axes.
 * 66-E E3: a member with a drape fits when it has a state on this host (draped, or folded; `force` 'folded' skips the draped one).
 */
function fitsHost(host: ProductDims, member: ProductDims, force?: 'folded'): boolean {
  if (drapeOf(member)) return beddingStateOf(host, member, force) !== null;
  const spot = beddingSpotLocal(host, member) ?? { x: 0, z: 0 }; // a host that does not list it: the centre, the most permissive spot
  const hostFp: Footprint = { cx: 0, cz: 0, width: host.width, depth: host.depth, rotationY: 0 };
  const guestFp: Footprint = { cx: spot.x, cz: spot.z, width: member.width, depth: member.depth, rotationY: 0 };
  const fraction = softSeatFraction(host, 'FLOOR', member);
  const support = fraction !== null
    ? softSeatSupport(hostFp, 0, host.height, fraction, guestFp)
    : surfaceSupport(hostFp, 0, host.height, host.heightMap, guestFp);
  return support.supported;
}

/**
 * The member of a size family that fits `host` (its dims), or null when none does. Geometry only: whether the host accepts the
 * category at all stays `hostAcceptsGuest`. Members are `ProductDims` (width/depth are the geometric size); `current` is the
 * member the user chose (or null), matched by `productId`.
 * - `match`: the largest fitting member by footprint area (ties: `current`, then wider, then lower id).
 * - `fitDown`: `current` while it fits, otherwise the largest fitting member that is not larger than `current`; never upsizes.
 * Fit means the footprint at the category spot has at most `SURFACE_OVERHANG` over the host on each side of both axes.
 */
export function pickFittingMember<T extends ProductDims>(
  members: readonly T[],
  host: ProductDims,
  current: Pick<ProductDims, 'productId' | 'width' | 'depth'> | null,
  mode: BeddingMode,
): T | null {
  return pickBedding(members, host, current, mode)?.member ?? null;
}

/** The member `pickBedding` chose and the state to show it in: `draped` or `folded` for a member with a drape, null for a flat one. */
export interface BeddingPick<T> {
  member: T;
  state: BeddingState | null;
}

/**
 * 66-E E3: `pickFittingMember` with the state. A `match` family whose members carry a drape is picked by the reference mattress
 * (§5a.5): the widest draped-eligible member by SUPPORT dims (ties: outer width, `current`, lower id), which with the undersize bound is the
 * member built for the bed's mattress; when none is draped-eligible the shopper's `current` member shown folded if it fits, else the member
 * with the largest folded footprint (area, then width) that fits, else null. It never falls to a smaller draped member. `force: 'folded'`
 * skips the draped step (the user's choice). A flat family keeps the 66-D algorithm exactly (state null); members without a drape
 * in a drape family are not candidates.
 */
export function pickBedding<T extends ProductDims>(
  members: readonly T[],
  host: ProductDims,
  current: Pick<ProductDims, 'productId' | 'width' | 'depth'> | null,
  mode: BeddingMode,
  force?: 'folded',
): BeddingPick<T> | null {
  if (mode === 'match' && members.some((m) => drapeOf(m) !== null)) return pickDraped(members.filter((m) => drapeOf(m) !== null), host, current, force);
  const member = pickFlat(members, host, current, mode);
  return member ? { member, state: null } : null;
}

function pickDraped<T extends ProductDims>(
  members: readonly T[],
  host: ProductDims,
  current: Pick<ProductDims, 'productId' | 'width' | 'depth'> | null,
  force: 'folded' | undefined,
): BeddingPick<T> | null {
  if (force !== 'folded') {
    let best: T | null = null;
    const better = (a: T, b: T): boolean => {
      const sa = supportDimsOf(a).width, sb = supportDimsOf(b).width;
      if (Math.abs(sa - sb) > FIT_EPSILON) return sa > sb;
      if (Math.abs(a.width - b.width) > FIT_EPSILON) return a.width > b.width;
      if (current && (a.productId === current.productId) !== (b.productId === current.productId)) return a.productId === current.productId;
      return a.productId < b.productId;
    };
    for (const m of members) if (beddingStateOf(host, m) === 'draped' && (!best || better(m, best))) best = m;
    if (best) return { member: best, state: 'draped' };
  }
  const own = current ? members.find((m) => m.productId === current.productId) : undefined;
  if (own && foldedFits(host, own)) return { member: own, state: 'folded' };
  let largest: T | null = null;
  const foldArea = (m: T) => (m.fold?.width ?? 0) * (m.fold?.depth ?? 0);
  for (const m of members) {
    if (!foldedFits(host, m)) continue;
    if (!largest || foldArea(m) > foldArea(largest) + FIT_EPSILON || (Math.abs(foldArea(m) - foldArea(largest)) <= FIT_EPSILON && (m.fold!.width > largest.fold!.width + FIT_EPSILON || (Math.abs(m.fold!.width - largest.fold!.width) <= FIT_EPSILON && m.productId < largest.productId))))
      largest = m;
  }
  return largest ? { member: largest, state: 'folded' } : null;
}

function pickFlat<T extends ProductDims>(
  members: readonly T[],
  host: ProductDims,
  current: Pick<ProductDims, 'productId' | 'width' | 'depth'> | null,
  mode: BeddingMode,
): T | null {
  const own = current ? members.find((m) => m.productId === current.productId) : undefined;
  if (mode === 'fitDown' && current && fitsHost(host, own ?? (current as ProductDims))) return own ?? (current as T);
  const cap = mode === 'fitDown' && current ? area(current) + FIT_EPSILON : Infinity;
  let best: T | null = null;
  const prefers = (a: T, b: T): boolean => {
    // Equal footprint: the member the user already has, then the wider one, then the lower id (a stable order).
    if (current) {
      if (a.productId === current.productId) return true;
      if (b.productId === current.productId) return false;
    }
    return a.width > b.width + FIT_EPSILON || (Math.abs(a.width - b.width) <= FIT_EPSILON && a.productId < b.productId);
  };
  for (const m of members) {
    if (area(m) > cap || !fitsHost(host, m)) continue;
    if (!best || area(m) > area(best) + FIT_EPSILON || (Math.abs(area(m) - area(best)) <= FIT_EPSILON && prefers(m, best))) best = m;
  }
  return best;
}

/** A guest or sibling on one host, as the layer lift sees it. `y` is the sibling's bottom; absent means the seat plane. */
export interface BeddingLayerItem {
  footprint: Footprint;
  categorySlug?: string;
  height: number;
  y?: number;
}

/** Whether a sibling of category `lowerSlug` is a lower bedding layer than `upperSlug` (free space for it, rests under it). */
export function isLowerBeddingLayer(upperSlug: string | undefined | null, lowerSlug: string | undefined | null): boolean {
  const upper = beddingLayerOf(upperSlug), lower = beddingLayerOf(lowerSlug);
  return upper !== null && lower !== null && lower < upper;
}

/**
 * The y of an upper-layer bedding guest: the seat plane plus the largest height of the lower-layer siblings its footprint
 * overlaps (a sibling that already sits lifted counts with its own `y`, so a pillow over a throw over a duvet stacks).
 * Never above `maxY` (the soft host's seat range). A guest of the lowest layer, or without overlapping lower siblings, rests at `seatY`.
 */
export function beddingLayerY(
  seatY: number,
  guest: Pick<BeddingLayerItem, 'footprint' | 'categorySlug'>,
  siblings: readonly BeddingLayerItem[],
  maxY = Infinity,
): number {
  let top = seatY;
  let corners: Vec2[] | undefined;
  for (const sibling of siblings) {
    if (!isLowerBeddingLayer(guest.categorySlug, sibling.categorySlug)) continue;
    // 66-E E6b: nothing lifts for the fitted sheet (a 7 mm skin; pillows rest on the seat plane over it).
    if (sibling.categorySlug && BEDDING_NO_LIFT_CATEGORIES.includes(sibling.categorySlug)) continue;
    corners ??= footprintCorners(guest.footprint);
    if (!convexPolygonsOverlap(corners, footprintCorners(sibling.footprint))) continue;
    top = Math.max(top, (sibling.y ?? seatY) + sibling.height);
  }
  return Math.min(top, maxY);
}

/**
 * 66-E D1: the cap of an upper bedding layer's y (the `maxY` of `beddingLayerY`): the soft host's seat range, plus
 * `BEDDING_STACK_ALLOWANCE` when one of the lower-layer `siblings` it may overlap is a draped or folded layer-0 cover. The ONE
 * definition the editor (`layeredBase`), the server re-seat (`resupportGuests`) and validation agree on.
 */
export function beddingStackCap(
  support: { range?: { max: number } },
  siblings: readonly { item: PlacedItem; dims: ProductDims }[],
): number {
  const covered = siblings.some((sibling) => !BEDDING_NO_LIFT_CATEGORIES.includes(sibling.dims.categorySlug ?? '') && isDrapedLayerZero(sibling.item, sibling.dims));
  return (support.range?.max ?? Infinity) + (covered ? BEDDING_STACK_ALLOWANCE : 0);
}

/** Convenience: the bedding layer item of a placed guest, from its dims and polygon (rotation as validation uses). */
export function beddingLayerItemOf(
  item: PlacedItem,
  dims: ProductDims,
  polygon: readonly Vec2[],
): BeddingLayerItem {
  // 66-E E2: `y` is the rest plane and `height` the cover's thickness above it, so `y + height` is the top either way.
  const down = drapeDownOf(item, dims);
  return { footprint: surfaceGuestFootprintOf(item, dims, polygon), categorySlug: dims.categorySlug, height: dims.height - down, y: item.position.y + down };
}
