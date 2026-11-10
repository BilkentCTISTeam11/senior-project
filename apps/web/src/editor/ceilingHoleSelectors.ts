import { ceilingHolePlanes, type CeilingHolePlane2D } from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type ValidationResult } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { dimsOf } from './editor.store';

/**
 * CV2-04g §5.1: memoised feed of the ceiling holes for the renderer. Pure engine query (`ceilingHolePlanes`) plus two render
 * rules the engine cannot know:
 * - a guest with a BLOCK of its own is drawn uncut (an invalid circle would break the triangulation; its issue shows);
 * - holes are FROZEN while a spot is dragged: the dragged guest is excluded from the list (its old hole closes, it is drawn
 *   uncut) and nothing is recomputed on pointer moves; the holes rebuild once on commit (the drag ends, the scene changes),
 *   cancel and undo/redo restore the same planes and keep their identity.
 * A plane whose content did not change keeps its object identity, so its geometry is not rebuilt.
 */
export type CeilingHoleFeed = ReadonlyMap<string, CeilingHolePlane2D>;
export const EMPTY_CEILING_HOLE_FEED: CeilingHoleFeed = new Map();

interface HoleSource {
  scene: Pick<SceneDocument, 'items'> | null;
  room: Pick<
    RoomDocument,
    'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'
  > | null;
  products: Record<string, EditorProduct>;
  validation: Pick<ValidationResult, 'issues'> | null;
  dragging: boolean;
  selectedId: string | null;
}

const samePlane = (a: CeilingHolePlane2D, b: CeilingHolePlane2D) =>
  a.planeY === b.planeY &&
  JSON.stringify([a.outline, a.innerHoles, a.holes]) ===
    JSON.stringify([b.outline, b.innerHoles, b.holes]);

function reuse(previous: CeilingHoleFeed, next: Map<string, CeilingHolePlane2D>): CeilingHoleFeed {
  if (next.size === 0) return EMPTY_CEILING_HOLE_FEED;
  let identical = previous.size === next.size;
  for (const [key, plane] of next) {
    const old = previous.get(key);
    if (old && samePlane(old, plane)) next.set(key, old);
    else identical = false;
  }
  return identical ? previous : next;
}

/** Ids of the items with a BLOCK of their own. */
export function blockedItemIds(validation: Pick<ValidationResult, 'issues'> | null): Set<string> {
  const ids = new Set<string>();
  for (const issue of validation?.issues ?? [])
    if (issue.severity === 'BLOCK') for (const id of issue.itemIds) ids.add(id);
  return ids;
}

// Module-global on purpose: one editor (one RoomShell) exists per page and the cache holds only the last inputs and result, so
// it needs no per-instance state, and keeping it outside React lets `selectCeilingHoles` return a stable object to every
// subscriber without a store field. A second editor instance on the same page would only cause extra recomputation (the cache
// is keyed on room/products/items/validation identity), never a wrong feed.
let cache: {
  items: readonly PlacedItem[];
  room: HoleSource['room'];
  products: Record<string, EditorProduct>;
  validation: HoleSource['validation'];
  frozenFor: string | null;
  feed: CeilingHoleFeed;
  /** The last feed computed outside a drag: the identity base, so cancel/undo after a drag reuse the original planes. */
  stable: CeilingHoleFeed;
} | null = null;

export function selectCeilingHoles(source: HoleSource): CeilingHoleFeed {
  const { scene, room, products, validation, dragging, selectedId } = source;
  if (!scene || !room) return EMPTY_CEILING_HOLE_FEED;
  const frozenFor = dragging ? selectedId : null;
  if (cache && cache.room === room && cache.products === products) {
    // Frozen: the same drag of the same item never recomputes, whatever the transient scene and validation do.
    if (dragging && cache.frozenFor === frozenFor) return cache.feed;
    if (
      !dragging &&
      cache.frozenFor === null &&
      cache.items === scene.items &&
      cache.validation === validation
    )
      return cache.feed;
  }
  const exclude = blockedItemIds(validation);
  if (frozenFor) exclude.add(frozenFor);
  const next = ceilingHolePlanes(room, scene, dimsOf(products), { exclude });
  const feed = reuse(cache?.stable ?? EMPTY_CEILING_HOLE_FEED, next);
  cache = {
    items: scene.items,
    room,
    products,
    validation,
    frozenFor,
    feed,
    stable: frozenFor ? (cache?.stable ?? EMPTY_CEILING_HOLE_FEED) : feed,
  };
  return feed;
}
