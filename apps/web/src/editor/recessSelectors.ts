import {
  isRecessGuest,
  itemDims,
  recessCutoutsByHost,
  recessPlacement,
  type RecessCutout,
  type ProductDims,
} from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { dimsOf, recessRootGeometryMapOf } from './editor.store';

/**
 * CV2-09b1: memoised store selectors that feed 09a2's pure queries to the renderer (09b2). They hold no
 * policy: ordering, the four-opening cap and `overflow` are decided by `recessCutoutsByHost`. They read
 * the scene as stored, so the saved, read-only, walkthrough and undo scenes all draw the same openings.
 */
export interface RecessFeedEntry {
  cutouts: RecessCutout[];
  overflow: boolean;
}
export type RecessFeed = ReadonlyMap<string, RecessFeedEntry>;

/** The stable "nothing is recessed" feed; the only value while the gate is off. */
export const EMPTY_RECESS_FEED: RecessFeed = new Map();

interface FeedSource {
  scene: Pick<SceneDocument, 'items'> | null;
  room: Pick<RoomDocument, 'floorPolygon'> | null;
  products: Record<string, EditorProduct>;
}

const sameCutout = (a: RecessCutout, b: RecessCutout) =>
  a.guestId === b.guestId &&
  a.cx === b.cx &&
  a.cz === b.cz &&
  a.hx === b.hx &&
  a.hz === b.hz &&
  a.rotationY === b.rotationY &&
  a.yMin === b.yMin &&
  a.yMax === b.yMax;
const sameEntry = (a: RecessFeedEntry, b: RecessFeedEntry) =>
  a.overflow === b.overflow &&
  a.cutouts.length === b.cutouts.length &&
  a.cutouts.every((cutout, i) => sameCutout(cutout, b.cutouts[i]!));

/** Keep the previous object for every host whose openings did not change, so consumers can compare by identity. */
function reuse(previous: RecessFeed, next: Map<string, RecessFeedEntry>): RecessFeed {
  if (next.size === 0) return EMPTY_RECESS_FEED;
  let identical = previous.size === next.size;
  for (const [hostId, entry] of next) {
    const old = previous.get(hostId);
    if (old && sameEntry(old, entry)) next.set(hostId, old);
    else identical = false;
  }
  return identical ? previous : next;
}

let feedCache: {
  items: readonly PlacedItem[];
  products: Record<string, EditorProduct>;
  polygon: RoomDocument['floorPolygon'];
  feed: RecessFeed;
} | null = null;

/**
 * Cutouts per root host for the stored scene: exactly `recessCutoutsByHost(scene, dims, polygon, rootGeometry)`.
 * Memoised on the identity of `scene.items`, `products` and the floor polygon (an unrelated scene edit such as a
 * wall colour recomputes nothing), and structurally stable across edits that do not move an opening.
 */
export function selectRecessCutouts(source: FeedSource): RecessFeed {
  const { scene, room, products } = source;
  if (!scene || !room) return EMPTY_RECESS_FEED;
  if (
    feedCache &&
    feedCache.items === scene.items &&
    feedCache.products === products &&
    feedCache.polygon === room.floorPolygon
  )
    return feedCache.feed;
  const next = recessCutoutsByHost(
    scene,
    dimsOf(products),
    room.floorPolygon,
    recessRootGeometryMapOf(products),
  );
  const feed = reuse(feedCache?.feed ?? EMPTY_RECESS_FEED, next);
  feedCache = { items: scene.items, products, polygon: room.floorPolygon, feed };
  return feed;
}

/** The openings of one host, or `undefined`. A stable reference while that host's openings are unchanged. */
export const selectHostRecessCutouts =
  (hostId: string) =>
  (source: FeedSource): RecessFeedEntry | undefined =>
    selectRecessCutouts(source).get(hostId);

/** The preview opening while a recessed guest is being picked: only for the active host, derived, never stored. */
export interface RecessPreview {
  hostId: string;
  cutout: RecessCutout;
}

interface PreviewSource extends FeedSource {
  surfacePick: { preview: PlacedItem | null; reason: string | null } | null;
}

let previewCache: {
  preview: PlacedItem | null;
  items: readonly PlacedItem[] | undefined;
  products: Record<string, EditorProduct>;
  result: RecessPreview | null;
} | null = null;

export function selectRecessPreview(source: PreviewSource): RecessPreview | null {
  const { surfacePick: pick, scene, room, products } = source;
  const preview = pick && !pick.reason ? pick.preview : null;
  if (!preview || !scene || !room || !preview.parentItemId) return null;
  if (
    previewCache &&
    previewCache.preview === preview &&
    previewCache.items === scene.items &&
    previewCache.products === products
  )
    return previewCache.result;
  const dims: ReadonlyMap<string, ProductDims> = dimsOf(products);
  const result = isRecessGuest(itemDims(preview, dims))
    ? (() => {
        const placement = recessPlacement(
          scene,
          dims,
          preview,
          { id: preview.parentItemId! },
          room.floorPolygon,
          recessRootGeometryMapOf(products),
        );
        return placement.supported
          ? { hostId: preview.parentItemId!, cutout: placement.cutout }
          : null;
      })()
    : null;
  previewCache = { preview, items: scene.items, products, result };
  return result;
}

let idsCache: {
  items: readonly PlacedItem[];
  products: Record<string, EditorProduct>;
  ids: ReadonlySet<string>;
} | null = null;
const NO_IDS: ReadonlySet<string> = new Set();

/** Placed items that currently resolve a recess depth (empty while the gate is off); drives the issue copy. */
export function recessGuestIdsOf(
  scene: Pick<SceneDocument, 'items'> | null,
  products: Record<string, EditorProduct>,
): ReadonlySet<string> {
  if (!scene) return NO_IDS;
  if (idsCache && idsCache.items === scene.items && idsCache.products === products) return idsCache.ids;
  const dims = dimsOf(products);
  const found = scene.items.filter((item) => item.anchor === 'SURFACE' && isRecessGuest(itemDims(item, dims)));
  const ids = found.length ? new Set(found.map((item) => item.id)) : NO_IDS;
  idsCache = { items: scene.items, products, ids };
  return ids;
}
