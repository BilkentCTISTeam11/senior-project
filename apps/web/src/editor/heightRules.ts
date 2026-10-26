import { type CurtainRail, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { CEILING_EDGE_THICKNESS, ceilingElevationAt, geometricSize, railAt, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';

type HeightProduct = Pick<EditorProduct, 'anchorType' | 'fixtureType' | 'categorySlug'>;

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
export function isHeightAdjustable(product: HeightProduct): boolean {
  if (product.anchorType === 'CEILING') return !FLUSH_FIXTURES.has(product.fixtureType);
  if (product.anchorType === 'WALL')
    return !CEILING_HUNG_CATEGORIES.has(product.categorySlug ?? '');
  return false;
}

/** A curtain (54-C): hangs from a curtain rail, its top at the rod. */
export function isCurtain(product: Pick<EditorProduct, 'anchorType' | 'categorySlug'>): boolean {
  return product.anchorType === 'WALL' && CEILING_HUNG_CATEGORIES.has(product.categorySlug ?? '');
}

/**
 * 54-B: how deep a spot may sink into the ceiling slab, in metres: the slab's thickness, or the
 * spot's own height if that is less (its light face must stay visible). 0 for anything else.
 */
export function maxRecess(product: HeightProduct & Parameters<typeof geometricSize>[0]): number {
  if (product.anchorType !== 'CEILING' || product.fixtureType !== 'SPOT') return 0;
  // 2 mm short of its full height, so its face never sits on (and flickers with) the ceiling plane.
  return Math.max(0, Math.min(CEILING_EDGE_THICKNESS, geometricSize(product).height - 0.002));
}

/** A spot's recess from the scene's fixture settings, kept within `maxRecess`. */
export function recessOf(
  scene: Pick<SceneDocument, 'lighting'>,
  itemId: string,
  product: HeightProduct & Parameters<typeof geometricSize>[0],
): number {
  const recess = scene.lighting.fixtures?.find((f) => f.itemId === itemId)?.recess ?? 0;
  return Math.max(0, Math.min(maxRecess(product), recess));
}

/**
 * For a fixed-height item, the only height it may have: its top at the local ceiling, or for a
 * recessed spot (54-B) its top `recess` metres up inside the ceiling slab.
 */
export function pinnedHeight(
  room: RoomDocument,
  item: Pick<PlacedItem, 'position'> & Partial<Pick<PlacedItem, 'wallIndex'>>,
  product: HeightProduct & Parameters<typeof geometricSize>[0],
  recess = 0,
  rails?: readonly CurtainRail[],
): number | null {
  if (product.anchorType !== 'WALL' && product.anchorType !== 'CEILING') return null;
  if (isHeightAdjustable(product)) return null;
  // 54-C: a curtain on a rail hangs from the rod, not from the ceiling.
  const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
  if (rails && wall && isCurtain(product)) {
    const along =
      (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = railAt(rails, item.wallIndex, along);
    if (rail) return Math.max(0, rail.height - geometricSize(product).height);
  }
  return Math.max(
    0,
    ceilingElevationAt(room, item.position.x, item.position.z) -
      geometricSize(product).height +
      Math.max(0, Math.min(maxRecess(product), recess)),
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
  products: Record<string, EditorProduct>,
): SceneDocument {
  let changed = false;
  const items = scene.items.map((item) => {
    const product = products[item.productId];
    const y = product
      ? pinnedHeight(room, item, product, recessOf(scene, item.id, product), scene.curtainRails)
      : null;
    if (y === null || Math.abs(item.position.y - y) < 1e-6) return item;
    changed = true;
    return { ...item, position: { ...item.position, y } };
  });
  return changed ? { ...scene, items } : scene;
}
