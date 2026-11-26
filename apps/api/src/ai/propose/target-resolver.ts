import { openingFrameFootprint, wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { MOVE_ITEM_IDS_MAX } from './targeted-move';

/**
 * AI-29 targeted move, step 0: which existing item does the user mean? The chat model used to pick an itemId out of a list; two identical
 * armchairs made that a coin flip ("the one near the door" went to the far one). Now the model only describes the item (category slug
 * the model sees in get_my_design plus a selector) and THIS pure code measures the room and decides, or says it cannot (ITEM_AMBIGUOUS)
 * so the assistant asks. The door and window geometry is the same helper get_my_design uses, so the two can never disagree.
 */

/** Two candidates whose metric differs by less than this are the same answer to "nearest/farthest": ask, do not guess. */
export const AMBIGUITY_M = 0.3;

export const TARGET_SELECTORS = ['only', 'all', 'nearest_door', 'farthest_door', 'nearest_window', 'farthest_window', 'nearest_tv', 'farthest_tv'] as const;
export type TargetSelector = (typeof TARGET_SELECTORS)[number];
/** A reference ("next to the other armchair") can also be "the other one of the category": every item of it that is not itself moving. */
export const REFERENCE_SELECTORS = [...TARGET_SELECTORS, 'other'] as const;
export type ReferenceSelector = (typeof REFERENCE_SELECTORS)[number];

export interface TargetDescriptor { category: string; selector: TargetSelector }
export interface ReferenceDescriptor { category: string; selector: ReferenceSelector }

export interface Point { x: number; z: number }
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** Centres (room metres) of the room's outer-wall openings of one kind. The single source for get_my_design and the resolver. */
export function openingCentres(room: RoomDocument, type: 'DOOR' | 'WINDOW'): Point[] {
  const walls = wallsOf([...room.floorPolygon]);
  return (room.openings ?? []).flatMap((opening) => {
    const wall = walls[opening.wallIndex];
    if (opening.type !== type || !wall) return [];
    const corners = openingFrameFootprint(wall, opening).corners;
    return [{ x: corners.reduce((n, c) => n + c[0], 0) / corners.length, z: corners.reduce((n, c) => n + c[1], 0) / corners.length }];
  });
}
export const doorCentres = (room: RoomDocument) => openingCentres(room, 'DOOR');
export const nearestDistance = (from: Point, points: readonly Point[]): number | null => (points.length ? Math.min(...points.map((p) => Math.hypot(p.x - from.x, p.z - from.z))) : null);
export const nearestDoorM = (item: Pick<PlacedItem, 'position'>, doors: readonly Point[]): number | null => {
  const d = nearestDistance({ x: item.position.x, z: item.position.z }, doors);
  return d === null ? null : round(d);
};

export interface ResolveContext {
  room: RoomDocument;
  items: readonly PlacedItem[];
  /** Catalogue category slug of an item (the value get_my_design shows as `category`). */
  categoryOf: (item: PlacedItem) => string | undefined;
}

export interface CandidateView { itemId: string; atM: Point; nearestDoorM?: number }
export type ResolveFailure =
  | { error: 'ITEM_AMBIGUOUS'; reason: 'SEVERAL' | 'TOO_CLOSE'; category: string; selector: string; candidates: CandidateView[] }
  | { error: 'TARGET_NOT_FOUND'; category: string; selector: string; categories: string[] }
  | { error: 'SELECTOR_UNAVAILABLE'; category: string; selector: string; missing: 'DOOR' | 'WINDOW' | 'TV' }
  | { error: 'TOO_MANY_TARGETS' }
  | { error: 'REFERENCE_IS_TARGET' };
export type Resolved = { ok: true; itemIds: string[] } | ({ ok: false } & ResolveFailure);

function view(ctx: ResolveContext, item: PlacedItem): CandidateView {
  const door = nearestDoorM(item, doorCentres(ctx.room));
  return { itemId: item.id, atM: { x: round(item.position.x, 2), z: round(item.position.z, 2) }, ...(door !== null ? { nearestDoorM: door } : {}) };
}

/** The anchors a selector measures against, or the reason it cannot be measured in this room. */
function anchorsFor(ctx: ResolveContext, selector: TargetSelector | 'other', exclude: ReadonlySet<string>): { points: Point[] } | { missing: 'DOOR' | 'WINDOW' | 'TV' } {
  if (selector.endsWith('door')) { const points = doorCentres(ctx.room); return points.length ? { points } : { missing: 'DOOR' }; }
  if (selector.endsWith('window')) { const points = openingCentres(ctx.room, 'WINDOW'); return points.length ? { points } : { missing: 'WINDOW' }; }
  const tvs = (slug: string) => ctx.items.filter((i) => ctx.categoryOf(i) === slug && !exclude.has(i.id)).map((i) => ({ x: i.position.x, z: i.position.z }));
  const points = tvs('televizyon').length ? tvs('televizyon') : tvs('tv-unitesi');
  return points.length ? { points } : { missing: 'TV' };
}

/**
 * Resolve one descriptor to item ids. `exclude` = ids that must not be picked (a reference is never one of the items being moved).
 * Nearest/farthest compares the best against the runner-up: closer than AMBIGUITY_M means the room does not tell them apart.
 */
export function resolveDescriptor(ctx: ResolveContext, descriptor: { category: string; selector: TargetSelector | 'other' }, exclude: ReadonlySet<string> = new Set(), within?: (item: PlacedItem) => boolean): Resolved {
  const category = descriptor.category.trim().toLowerCase();
  const { selector } = descriptor;
  // `within` narrows the candidates (an item removal on one wall); the anchors (doors, windows, TV) are still measured over the whole room.
  const pool = ctx.items.filter((i) => ctx.categoryOf(i) === category && !exclude.has(i.id) && (!within || within(i)));
  if (!pool.length) return { ok: false, error: 'TARGET_NOT_FOUND', category, selector, categories: [...new Set(ctx.items.map((i) => ctx.categoryOf(i)).filter((c): c is string => !!c))].sort() };
  if (selector === 'all') return { ok: true, itemIds: pool.map((i) => i.id) };
  if (selector === 'only' || selector === 'other') {
    return pool.length === 1 ? { ok: true, itemIds: [pool[0]!.id] }
      : { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category, selector, candidates: pool.map((i) => view(ctx, i)) };
  }
  // One candidate needs no measuring (nearest and farthest are the same item).
  if (pool.length === 1) return { ok: true, itemIds: [pool[0]!.id] };
  const anchors = anchorsFor(ctx, selector, new Set(pool.map((i) => i.id)));
  if ('missing' in anchors) return { ok: false, error: 'SELECTOR_UNAVAILABLE', category, selector, missing: anchors.missing };
  const ranked = pool.map((item) => ({ item, metric: nearestDistance({ x: item.position.x, z: item.position.z }, anchors.points)! }))
    .sort((a, b) => (selector.startsWith('nearest') ? a.metric - b.metric : b.metric - a.metric) || (a.item.id < b.item.id ? -1 : 1));
  if (Math.abs(ranked[0]!.metric - ranked[1]!.metric) < AMBIGUITY_M) {
    return { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'TOO_CLOSE', category, selector, candidates: ranked.slice(0, 4).map((r) => view(ctx, r.item)) };
  }
  return { ok: true, itemIds: [ranked[0]!.item.id] };
}

/** All targets, deduplicated and bounded; the first failure wins (the assistant asks about that one). */
export function resolveTargets(ctx: ResolveContext, targets: readonly TargetDescriptor[]): Resolved {
  const ids: string[] = [];
  for (const target of targets) {
    const one = resolveDescriptor(ctx, target);
    if (!one.ok) return one;
    for (const id of one.itemIds) if (!ids.includes(id)) ids.push(id);
  }
  return ids.length > MOVE_ITEM_IDS_MAX ? { ok: false, error: 'TOO_MANY_TARGETS' } : { ok: true, itemIds: ids };
}

/** The reference item ("next to the other armchair"): exactly one item that is not itself moving. */
export function resolveReference(ctx: ResolveContext, reference: ReferenceDescriptor, moving: readonly string[]): Resolved {
  const exclude = new Set(moving);
  const found = resolveDescriptor(ctx, reference, exclude);
  if (!found.ok) return found;
  if (found.itemIds.length !== 1) return { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category: reference.category, selector: reference.selector, candidates: found.itemIds.map((id) => view(ctx, ctx.items.find((i) => i.id === id)!)) };
  return exclude.has(found.itemIds[0]!) ? { ok: false, error: 'REFERENCE_IS_TARGET' } : found;
}
