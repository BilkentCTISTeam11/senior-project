/**
 * CV2-21 (21a): layered curtain rails. A rail may hold 1-3 layers (`CurtainRail.layers`, index 0 = back, next to the window), each
 * layer at most one curtain, hung `CURTAIN_LAYER_PITCH` apart (`railLayerStandoff`). This module holds the pure rules around the
 * data: a curtain's role, the auto order, the normaliser, the legacy-stack split, the fold compression of neighbouring layers, the
 * validation issues and the feature-flag change test. Geometry (standoffs, `layerOfCurtain`) lives in `curtainRails.ts`.
 * Scenes without `layers` are untouched by everything here.
 */
import type { CurtainRail, CurtainRailLayer, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { CURTAIN_LAYER_PITCH, effectiveLayers, railAt, railMount } from './curtainRails';
import { itemDims } from './itemDims';
import { ensureCounterClockwise, wallsOf } from './polygon';
import { itemWallSegment } from './runs/walls';
import { CURTAIN_CATEGORIES } from './mountRules';
import type { PlacementIssue, ProductDims } from './validation';

/** CV2-21 §3.5: what kind of curtain a `perde` product is. Ordered back to front by `ROLE_RANK`. */
export type CurtainLayerRole = 'SHEER' | 'DRAPE' | 'BLACKOUT';

/** The product facts the layer rules read: the catalogue's `curtainType` (null/absent = unknown) and a name or slug for the fallback. */
export interface CurtainRoleProduct {
  curtainType?: CurtainLayerRole | null;
  name?: string;
  slug?: string;
}

/** Back to front: a sheer hangs behind, a blackout in the middle, a drape in front. */
export const CURTAIN_ROLE_RANK: Readonly<Record<CurtainLayerRole, number>> = { SHEER: 0, BLACKOUT: 1, DRAPE: 2 };

const SHEER_WORD = /(?:^|[^\p{L}\p{N}])(?:t[uü]l|sheer|vual|voile)(?:[^\p{L}\p{N}]|$)/iu;
const BLACKOUT_WORD = /(?:^|[^\p{L}\p{N}])(?:blackout|karartma)(?:[^\p{L}\p{N}]|$)/iu;

/**
 * The role of a curtain product: its `curtainType` first. Only an untyped product (`null`/absent: a legacy or demo curtain) falls back
 * to a word token in its name or slug (`tül|tul|sheer|vual|voile` is SHEER, `blackout|karartma` BLACKOUT, anything else DRAPE).
 */
export function curtainLayerRole(product: CurtainRoleProduct | null | undefined): CurtainLayerRole {
  if (product?.curtainType) return product.curtainType;
  const text = `${product?.name ?? ''} ${product?.slug ?? ''}`;
  if (SHEER_WORD.test(text)) return 'SHEER';
  if (BLACKOUT_WORD.test(text)) return 'BLACKOUT';
  return 'DRAPE';
}

/**
 * The layer a new curtain of `role` takes on a layered `rail`: the free layer that keeps the rail's curtains in rank order from back
 * to front. SHEER takes the backmost valid free layer, DRAPE the frontmost, BLACKOUT the middle one when three are valid (else the
 * frontmost). `occupant(itemId)` is the role of the live curtain a slot names, or null when it names nothing live (that slot is free).
 * When no free layer keeps the order, the role's own end of the free layers is used (the user can reorder; nothing is re-sorted
 * afterwards). Null when the rail is full. Equal ranks keep insertion order (a later one goes in front of an equal one).
 */
export function autoOrderLayer(
  rail: Pick<CurtainRail, 'layers'>,
  role: CurtainLayerRole,
  occupant: (itemId: string) => CurtainLayerRole | null,
): number | null {
  const layers = effectiveLayers(rail);
  const roles = layers.map((layer) => (layer.itemId === undefined ? null : occupant(layer.itemId)));
  const free = roles.flatMap((r, k) => (r === null ? [k] : []));
  if (free.length === 0) return null;
  const rank = CURTAIN_ROLE_RANK[role];
  const valid = free.filter((f) =>
    roles.every((r, j) => r === null || (j < f ? CURTAIN_ROLE_RANK[r] <= rank : CURTAIN_ROLE_RANK[r] >= rank)),
  );
  const pool = valid.length > 0 ? valid : free;
  if (role === 'SHEER') return pool[0]!;
  if (role === 'BLACKOUT' && pool.length === 3) return pool[1]!;
  return pool[pool.length - 1]!;
}

/**
 * The role of the live curtain a slot names (the `occupant` argument of `autoOrderLayer`): the item must exist in `scene` and its
 * product be a known curtain; anything else (a dangling id, a non-curtain, an unknown product) is not live, so that slot counts as free.
 */
export function slotOccupantRole(
  scene: Pick<SceneDocument, 'items'>,
  products: ReadonlyMap<string, CurtainDims>,
): (itemId: string) => CurtainLayerRole | null {
  const byId = new Map(scene.items.map((item) => [item.id, item] as const));
  return (itemId) => {
    const item = byId.get(itemId);
    const dims = item && itemDims(item, products);
    return dims && CURTAIN_CATEGORIES.has(dims.categorySlug ?? '') ? curtainLayerRole(dims) : null;
  };
}

/** The rails with `rail` added, or (a layered rail whose slot a placement set) replacing the one with its id. */
export function withCurtainRail(rails: readonly CurtainRail[] | undefined, rail: CurtainRail): CurtainRail[] {
  const list = rails ?? [];
  return list.some((r) => r.id === rail.id) ? list.map((r) => (r.id === rail.id ? rail : r)) : [...list, rail];
}

/** `rail` with layer `layer` naming `itemId` (a copy; the rail must have `layers` and that slot). */
export function withCurtainInLayer(rail: CurtainRail, layer: number, itemId: string): CurtainRail {
  return { ...rail, layers: (rail.layers ?? [{}]).map((l, k) => (k === layer ? { ...l, itemId } : l)) };
}

/**
 * CV2-21 O1: clears every slot that names a missing item or one that is not a curtain (a known product of a non-curtain category), so
 * `CURTAIN_LAYER_STALE` only appears on content the editor has not touched. A removal-only change (never flag gated). An item whose
 * product is not in `products` is kept (not judged). Returns the same scene object when nothing changes.
 */
export function pruneCurtainLayers<S extends Pick<SceneDocument, 'items' | 'curtainRails'>>(
  scene: S,
  products: ReadonlyMap<string, Pick<ProductDims, 'width' | 'depth' | 'height' | 'categorySlug'>>,
  isCurtain: (item: PlacedItem, categorySlug: string | undefined) => boolean,
): S {
  if (!scene.curtainRails?.some((rail) => rail.layers)) return scene;
  const byId = new Map(scene.items.map((item) => [item.id, item] as const));
  const stale = (itemId: string): boolean => {
    const item = byId.get(itemId);
    if (!item) return true;
    const product = itemDims(item, products);
    return product !== undefined && !isCurtain(item, product.categorySlug);
  };
  let changed = false;
  const curtainRails = scene.curtainRails.map((rail) => {
    if (!rail.layers?.some((layer) => layer.itemId !== undefined && stale(layer.itemId))) return rail;
    changed = true;
    const layers = rail.layers.map((layer) => {
      if (layer.itemId === undefined || !stale(layer.itemId)) return layer;
      // The open fraction belongs to the curtain: it leaves with it, so a curtain added to this slot later starts closed.
      const { itemId: _gone, open: _open, ...rest } = layer;
      return rest;
    });
    return { ...rail, layers };
  });
  return changed ? { ...scene, curtainRails } : scene;
}

/** The product facts the layer rules read from a catalogue entry (a `ProductDims` fits). */
export type CurtainDims = Pick<ProductDims, 'width' | 'depth' | 'height' | 'categorySlug'> & CurtainRoleProduct;

/** A curtain on a rail, for the legacy split: its centre along the wall, its width, its role and a name for the tie-break. */
export interface RailCurtain {
  id: string;
  along: number;
  width: number;
  role: CurtainLayerRole;
  name?: string;
}

/**
 * CV2-21 O5 / §3.2: the split of a legacy rail (no `layers`) that holds an overlapping stack of curtains. Curtains are grouped into
 * clusters that overlap along the rail; only a cluster of two or more is a real stack. The largest cluster (ties to the one nearest the
 * rail's start) becomes the layers: ordered by role rank (SHEER, BLACKOUT, DRAPE), then by name, assigned layers 0..n-1; a stack of
 * more than 3 leaves the extras unassigned. Side-by-side curtains (single-curtain clusters) and every other stack stay exactly where
 * they are, unassigned. Null when the rail has no stack (no split button). Pure: the caller re-hangs the curtains.
 */
export function splitLegacyStack(
  rail: Pick<CurtainRail, 'layers'>,
  curtains: readonly RailCurtain[],
): { layers: CurtainRailLayer[]; assigned: string[]; unassigned: string[] } | null {
  if (rail.layers) return null;
  const sorted = [...curtains].sort((a, b) => a.along - b.along || (a.id < b.id ? -1 : 1));
  const clusters: RailCurtain[][] = [];
  let reach = -Infinity;
  for (const curtain of sorted) {
    const start = curtain.along - curtain.width / 2;
    const last = clusters[clusters.length - 1];
    if (last && start < reach - 1e-6) {
      last.push(curtain);
      reach = Math.max(reach, curtain.along + curtain.width / 2);
    } else {
      clusters.push([curtain]);
      reach = curtain.along + curtain.width / 2;
    }
  }
  let stack: RailCurtain[] | undefined;
  for (const cluster of clusters) if (cluster.length >= 2 && (!stack || cluster.length > stack.length)) stack = cluster;
  if (!stack) return null;
  const ordered = [...stack].sort(
    (a, b) =>
      CURTAIN_ROLE_RANK[a.role] - CURTAIN_ROLE_RANK[b.role] ||
      (a.name ?? '').localeCompare(b.name ?? '') ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const assigned = ordered.slice(0, 3).map((c) => c.id);
  return {
    layers: assigned.map((itemId) => ({ itemId })),
    assigned,
    unassigned: curtains.map((c) => c.id).filter((id) => !assigned.includes(id)),
  };
}

/** Render-only fold compression bounds (§4.2). */
export const LAYER_FOLD_SCALE_MIN = 0.6;
const LAYER_FOLD_CLEARANCE = 0.01;

/**
 * CV2-21 §4.2: the render-only scale of a rail's curtains along their local z so neighbouring layers never intersect. `depths[k]` is
 * the depth of the curtain on layer k (null/absent = empty). `s = clamp(min over consecutive occupied layers of (gap - 0.01) /
 * ((dA + dB) / 2), 0.6, 1)`, `gap` being the distance between their rod lines. `tight` is true when the unclamped value is below 0.6:
 * a residual overlap remains (`CURTAIN_LAYER_TIGHT`). A rail with fewer than two curtains has s = 1.
 */
export function layerFoldScale(
  rail: Pick<CurtainRail, 'mount'>,
  depths: readonly (number | null | undefined)[],
): { scale: number; raw: number; tight: boolean } {
  const pitch = CURTAIN_LAYER_PITCH[railMount(rail)];
  let raw = Infinity;
  let previous: { k: number; depth: number } | null = null;
  depths.forEach((depth, k) => {
    if (depth === null || depth === undefined) return;
    if (previous) {
      const mean = (previous.depth + depth) / 2;
      if (mean > 0) raw = Math.min(raw, ((k - previous.k) * pitch - LAYER_FOLD_CLEARANCE) / mean);
    }
    previous = { k, depth };
  });
  if (!Number.isFinite(raw)) return { scale: 1, raw: 1, tight: false };
  return { scale: Math.max(LAYER_FOLD_SCALE_MIN, Math.min(1, raw)), raw, tight: raw < LAYER_FOLD_SCALE_MIN };
}

/**
 * CV2-21 §3.1 (option a): whether `after` has rail layer content that is new or changed against `before`, compared by rail id: a new
 * rail with layers, layers on a rail that had none, a grown `layers`, a slot that newly names an item or a different one, a changed
 * `open`. Unchanged layers and every removal (clearing a slot's `itemId` or `open`, dropping a slot, removing `layers` or the rail)
 * are not changes: this is the flag test of the API's `assertCurtainLayers`.
 */
export function changedRailLayers(
  before: readonly CurtainRail[] | undefined,
  after: readonly CurtainRail[] | undefined,
): boolean {
  const stored = new Map((before ?? []).map((rail) => [rail.id, rail] as const));
  return (after ?? []).some((rail) => {
    if (!rail.layers) return false;
    const was = stored.get(rail.id)?.layers;
    if (!was || rail.layers.length > was.length) return true;
    return rail.layers.some((layer, k) => {
      const old = was[k]!;
      return (layer.itemId !== undefined && layer.itemId !== old.itemId) || (layer.open !== undefined && layer.open !== old.open);
    });
  });
}

/** A placed curtain as the layer validation sees it. */
interface PlacedCurtain {
  id: string;
  dims: Pick<ProductDims, 'width' | 'depth' | 'categorySlug'>;
  item: PlacedItem;
}

/**
 * CV2-21 §3.3: the layer validation, all WARNINGs except `CURTAIN_LAYER_DUPLICATE` (BLOCK: one item id in slots of two rails; within
 * a rail the schema refuses it). A scene without `layers` gets none, so saved legacy content can never trip a new BLOCK.
 * - `CURTAIN_LAYER_STALE`: the slot names a missing item, a non-curtain item, or a curtain not hanging on this rail (`railAt`); the
 *   slot is treated as empty and the editor clears it on the next edit.
 * - `CURTAIN_LAYER_UNASSIGNED`: a curtain in no slot that overlaps, along the rail, the curtain in slot 0 (it hangs at layer 0's line,
 *   so the two would intersect). An unassigned curtain beside the slotted ones is legitimate and silent.
 * - `CURTAIN_LAYER_TIGHT`: the fold compression (`layerFoldScale`) would be below its floor, so neighbouring layers may touch.
 */
export function curtainLayerIssues(
  room: Pick<RoomDocument, 'floorPolygon'>,
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  curtains: ReadonlyMap<string, PlacedCurtain>,
  isCurtainCategory: (categorySlug: string | undefined) => boolean,
): PlacementIssue[] {
  const rails = (scene.curtainRails ?? []).filter((rail) => rail.layers);
  if (rails.length === 0) return [];
  const issues: PlacementIssue[] = [];
  const walls = wallsOf(ensureCounterClockwise(room.floorPolygon));
  const itemsById = new Map(scene.items.map((item) => [item.id, item] as const));
  const alongOf = (item: PlacedItem): number | null => {
    const wall = itemWallSegment(item, room, null, walls);
    return wall ? (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1] : null;
  };

  // BLOCK: one item id in slots of two rails.
  const owners = new Map<string, string[]>();
  for (const rail of rails)
    for (const layer of rail.layers!)
      if (layer.itemId !== undefined && !(owners.get(layer.itemId) ?? []).includes(rail.id))
        owners.set(layer.itemId, [...(owners.get(layer.itemId) ?? []), rail.id]);
  for (const [itemId, railIds] of owners)
    if (railIds.length > 1)
      issues.push({
        code: 'CURTAIN_LAYER_DUPLICATE',
        severity: 'BLOCK',
        itemIds: [itemId],
        message: 'This curtain is attached to layers of two rails.',
        details: { railIds: railIds.join(',') },
      });

  for (const rail of rails) {
    const slotted = new Set<string>();
    rail.layers!.forEach((layer, k) => {
      const id = layer.itemId;
      if (id === undefined) return;
      const item = itemsById.get(id);
      const entry = curtains.get(id);
      let reason: string | null = null;
      if (!item) reason = 'missing';
      else if (entry && !isCurtainCategory(entry.dims.categorySlug)) reason = 'not-a-curtain';
      else if (item.anchor === 'WALL') {
        const along = alongOf(item);
        if (along === null || railAt([rail], item.wallIndex, along) === null) reason = 'off-rail';
      } else reason = 'off-rail';
      if (reason) {
        issues.push({
          code: 'CURTAIN_LAYER_STALE',
          severity: 'WARNING',
          itemIds: item ? [id] : [],
          message: 'The curtain of this layer was not found; the layer counts as empty.',
          details: { railId: rail.id, layer: k, reason },
        });
        return;
      }
      slotted.add(id);
    });

    // Curtains of the rail that no slot names, against the curtain of slot 0.
    const slot0 = rail.layers![0]?.itemId;
    const front = slot0 !== undefined && slotted.has(slot0) ? itemsById.get(slot0) : undefined;
    const frontEntry = slot0 !== undefined ? curtains.get(slot0) : undefined;
    const frontAlong = front ? alongOf(front) : null;
    if (front && frontEntry && frontAlong !== null) {
      for (const [id, entry] of curtains) {
        if (slotted.has(id) || !isCurtainCategory(entry.dims.categorySlug)) continue;
        if (entry.item.anchor !== 'WALL' || entry.item.wallIndex !== rail.wallIndex) continue;
        const along = alongOf(entry.item);
        if (along === null || railAt([rail], rail.wallIndex, along)?.id !== rail.id) continue;
        if (Math.abs(along - frontAlong) < (entry.dims.width + frontEntry.dims.width) / 2 - 1e-6)
          issues.push({
            code: 'CURTAIN_LAYER_UNASSIGNED',
            severity: 'WARNING',
            itemIds: [id],
            message: 'This curtain is not attached to a layer.',
            details: { railId: rail.id },
          });
      }
    }

    // Tight: neighbouring layers whose curtains are too deep for the pitch.
    const depths = rail.layers!.map((layer) => (layer.itemId !== undefined && slotted.has(layer.itemId) ? (curtains.get(layer.itemId)?.dims.depth ?? null) : null));
    if (layerFoldScale(rail, depths).tight) {
      const ids = rail.layers!.flatMap((layer, k) => (depths[k] !== null && layer.itemId !== undefined ? [layer.itemId] : []));
      issues.push({
        code: 'CURTAIN_LAYER_TIGHT',
        severity: 'WARNING',
        itemIds: ids,
        message: 'The curtains of these layers are too thick and may touch each other.',
        details: { railId: rail.id },
      });
    }
  }
  return issues;
}

/**
 * CV2-21c §3.4: shrinking a rail to `n` layers. Layers at or above `n` that hold a curtain are compacted into the free lower layers first
 * (lowest free layer first, keeping their order and open fraction); the curtains that still do not fit are returned in `removed` (the
 * caller asks before deleting them). The rest of the layers are kept as they are. `n` is clamped to 1..layers.length.
 */
export function shrinkCurtainLayers(
  layers: readonly CurtainRailLayer[],
  n: number,
): { layers: CurtainRailLayer[]; removed: string[] } {
  const keep = Math.max(1, Math.min(layers.length, Math.round(n)));
  const kept = layers.slice(0, keep).map((layer) => ({ ...layer }));
  const removed: string[] = [];
  for (const layer of layers.slice(keep)) {
    if (layer.itemId === undefined) continue;
    const free = kept.findIndex((l) => l.itemId === undefined);
    if (free < 0) removed.push(layer.itemId);
    else kept[free] = { ...layer };
  }
  return { layers: kept, removed };
}

/** `layers` with slots `a` and `b` exchanged (an empty slot included); the same array when nothing moves. */
export function swapCurtainLayerSlots(layers: readonly CurtainRailLayer[], a: number, b: number): CurtainRailLayer[] {
  const next = layers.map((layer) => ({ ...layer }));
  if (a === b || !next[a] || !next[b]) return next;
  [next[a], next[b]] = [next[b]!, next[a]!];
  return next;
}

/** Tolerance (metres) a curtain family member may be wider than the layer span and still count as fitting (§3.3 width). */
export const CURTAIN_WIDTH_FIT_TOLERANCE = 0.05;

/**
 * CV2-21c §3.3: the SIZE-family member to hang on a layer: the one with the largest hung width not above `span + 0.05`, or the
 * smallest member when none fits. Products are never scaled. `members` is the picked product FIRST and then its SIZE-axis family (same
 * colour and material); of several members of the best width the first one wins, so a tie keeps the picked product.
 */
export function pickCurtainFamilyMember<M extends { width: number }>(members: readonly M[], span: number): M | undefined {
  const fitting = members.filter((m) => m.width <= span + CURTAIN_WIDTH_FIT_TOLERANCE);
  const pool = fitting.length ? fitting : members;
  if (pool.length === 0) return undefined;
  const target = fitting.length ? Math.max(...pool.map((m) => m.width)) : Math.min(...pool.map((m) => m.width));
  // The first of the best width in the caller's order: callers put the picked product first, so a tie keeps what the user picked.
  return pool.find((m) => Math.abs(m.width - target) < 1e-9);
}
