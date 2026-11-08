/**
 * Mounting-height rules (moved from the web editor's heightRules.ts, CV2-07a C8). They follow the
 * item's actual anchor, not the product's default one, so a TV on the wall and the same TV on the
 * floor answer differently. Engine types never import the editor's product shape.
 */
import {
  type AnchorType,
  type CurtainRail,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { footprintCorners } from './geometry';
import { CEILING_EDGE_THICKNESS } from './extrude';
import { railAt } from './curtainRails';
import { geometricSize, type ProductWithBounds } from './geometricSize';
import { wallsOf } from './polygon';

/** What the height rules read: the item's anchor plus two product facts. */
export interface HeightSubject {
  anchor: AnchorType;
  fixtureType: string;
  categorySlug?: string;
}
type HeightProduct = Omit<HeightSubject, 'anchor'> & ProductWithBounds;

/** Ceiling fixtures fixed flush to the ceiling (recessed spots, cove LED strips). Chandeliers and
 *  pendants, and any other ceiling item, keep their rod and can be lowered. */
const FLUSH_FIXTURES = new Set(['SPOT', 'LED_STRIP']);
/** Wall items that hang from the ceiling line (a curtain rail), not at a chosen height. */
const CEILING_HUNG_CATEGORIES = new Set(['perde']);

/**
 * Whether the user may move an item up and down (task 43). A chandelier or pendant hangs on a rod
 * and can be lowered, and a sconce, painting or TV strip sits at any height on its wall. A spot or
 * ceiling LED strip is built into the ceiling, and a curtain hangs from its rail at the ceiling, so
 * neither has a height of its own: the handle, the toolbar field and the store all ask this one rule.
 */
export function isHeightAdjustable(subject: HeightSubject): boolean {
  if (subject.anchor === 'CEILING') return !FLUSH_FIXTURES.has(subject.fixtureType);
  if (subject.anchor === 'WALL') return !CEILING_HUNG_CATEGORIES.has(subject.categorySlug ?? '');
  return false;
}

/** A curtain (54-C): a wall item of a ceiling-hung category; it hangs from a curtain rail, its top at the rod. */
export function isCurtain(subject: Pick<HeightSubject, 'anchor' | 'categorySlug'>): boolean {
  return subject.anchor === 'WALL' && CEILING_HUNG_CATEGORIES.has(subject.categorySlug ?? '');
}

/**
 * 54-B: how deep a spot may sink into the ceiling slab, in metres: the slab's thickness, or the
 * spot's own height if that is less (its light face must stay visible). 0 for anything else.
 */
export function maxRecess(subject: HeightSubject & ProductWithBounds): number {
  if (subject.anchor !== 'CEILING' || subject.fixtureType !== 'SPOT') return 0;
  // 2 mm short of its full height, so its face never sits on (and flickers with) the ceiling plane.
  return Math.max(0, Math.min(CEILING_EDGE_THICKNESS, geometricSize(subject).height - 0.002));
}

/** A spot's recess from the scene's fixture settings, kept within `maxRecess`. */
export function recessOf(
  scene: Pick<SceneDocument, 'lighting'>,
  itemId: string,
  subject: HeightSubject & ProductWithBounds,
): number {
  const recess = scene.lighting.fixtures?.find((f) => f.itemId === itemId)?.recess ?? 0;
  return Math.max(0, Math.min(maxRecess(subject), recess));
}

/**
 * For a fixed-height item, the only height it may have: its top at the local ceiling, for a
 * recessed spot (54-B) its top `recess` metres up inside the ceiling slab, and for a curtain on a
 * rail (54-C) its top at the rod.
 */
export function pinnedHeight(
  room: RoomDocument,
  item: Pick<PlacedItem, 'position' | 'anchor'> & Partial<Pick<PlacedItem, 'wallIndex' | 'rotationY'>>,
  product: HeightProduct,
  recess = 0,
  rails?: readonly CurtainRail[],
): number | null {
  if (item.anchor !== 'WALL' && item.anchor !== 'CEILING') return null;
  if (isHeightAdjustable({ ...product, anchor: item.anchor })) return null;
  // 54-C: a curtain on a rail hangs from the rod, not from the ceiling.
  const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  if (rails && wall && item.wallIndex !== undefined && isCurtain({ ...product, anchor: item.anchor })) {
    const along =
      (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = railAt(rails, item.wallIndex, along);
    if (rail) return Math.max(0, rail.height - geometricSize(product).height);
  }
  // LV-5c: an item straddling a ceiling step is held to the lowest ceiling under its footprint.
  // Known limit: only the centre and the four corners are sampled, so a non-convex low region
  // narrower than the item (and not containing a corner) can be missed.
  const footprint = footprintCorners({
    cx: item.position.x,
    cz: item.position.z,
    width: geometricSize(product).width,
    depth: geometricSize(product).depth,
    rotationY: item.rotationY ?? 0,
  });
  const localCeiling = Math.min(
    ceilingElevationAt(room, item.position.x, item.position.z),
    ...footprint.map(([x, z]) => ceilingElevationAt(room, x, z)),
  );
  return Math.max(
    0,
    localCeiling -
      geometricSize(product).height +
      Math.max(0, Math.min(maxRecess({ ...product, anchor: item.anchor }), recess)),
  );
}

/**
 * Puts every fixed-height item back at the ceiling — designs saved before task 43 may hold a spot
 * or curtain that was pulled down, and a ceiling-height change must carry them along. Returns the
 * same scene object when nothing moves.
 */
export function pinFixedItems(
  room: RoomDocument,
  scene: SceneDocument,
  products: Readonly<Record<string, HeightProduct>>,
): SceneDocument {
  let changed = false;
  const items = scene.items.map((item) => {
    const product = products[item.productId];
    const y = product ? pinnedHeight(room, item, product, recessOf(scene, item.id, { ...product, anchor: item.anchor }), scene.curtainRails) : null;
    if (y === null || Math.abs(item.position.y - y) < 1e-6) return item;
    changed = true;
    return { ...item, position: { ...item.position, y } };
  });
  return changed ? { ...scene, items } : scene;
}

/** Where a wall-mounted item's default height is measured from. */
export interface WallMountDefault {
  reference: 'centre' | 'bottom';
  heightM: number;
}

/**
 * Default wall-mount height per category slug (B3: one table shared by web and server, no DB
 * column). Recommendations only — 07a does not wire them into placement (C8).
 */
export const DEFAULT_WALL_MOUNT: Readonly<Record<string, WallMountDefault>> = {
  televizyon: { reference: 'centre', heightM: 1.1 },
  ayna: { reference: 'centre', heightM: 1.5 },
  tablo: { reference: 'centre', heightM: 1.5 },
  'duvar-rafi': { reference: 'bottom', heightM: 1.2 },
  'mutfak-dolabi': { reference: 'bottom', heightM: 1.45 },
  'lavabo-dolabi': { reference: 'bottom', heightM: 0.5 },
  davlumbaz: { reference: 'bottom', heightM: 1.55 },
  klima: { reference: 'bottom', heightM: 2.1 },
  'semsiye-tente': { reference: 'bottom', heightM: 2.2 },
};
/** Today's default for any other wall item: `Math.min(1.4, maxY)` in the editor. */
export const FALLBACK_WALL_MOUNT_BOTTOM = 1.4;
/** Ceiling-adjacent wall items: their top sits this far below the local ceiling. */
const CEILING_ADJACENT_GAP: Readonly<Record<string, number>> = { 'guvenlik-dedektor': 0.1 };

/**
 * The recommended bottom (`position.y`) of a wall-mounted item, clamped to [0, ceiling − height].
 * A centre reference puts the item's middle at the table height.
 */
export function defaultWallMountHeight(
  categorySlug: string | undefined,
  productHeight: number,
  ceilingHeight: number,
): number {
  const maxY = Math.max(0, ceilingHeight - productHeight);
  const gap = categorySlug ? CEILING_ADJACENT_GAP[categorySlug] : undefined;
  if (gap !== undefined) return Math.max(0, maxY - gap);
  const rule = categorySlug ? DEFAULT_WALL_MOUNT[categorySlug] : undefined;
  const bottom = rule
    ? rule.heightM - (rule.reference === 'centre' ? productHeight / 2 : 0)
    : FALLBACK_WALL_MOUNT_BOTTOM;
  return Math.max(0, Math.min(maxY, bottom));
}
