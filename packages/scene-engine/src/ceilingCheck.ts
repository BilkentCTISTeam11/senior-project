/**
 * Task 61-H — what sticks out above a room's ceiling, for the room-save gate (web form and API).
 *
 * One model (architect review 1): the server's check is the validator's own vertical predicate (`verticalFit`) applied
 * to the scene as the editor's `load` would adapt it under that room (`adaptForLoad`: pin fixed items → lift poking
 * wall/ceiling items flush → settle floor items on their local floor → re-support surface guests). The editor's `load`
 * and `relevelForRoom` use `settleFloorItems` and `resupportGuests` from here too, so the three agree. Pure.
 */
import { type CapturedObject, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { beddingLayerItemOf, beddingLayerY, beddingStackCap, isLowerBeddingLayer } from './bedding';
import { effectiveCapturedObjects } from './capturedEdits';
import { isAboveCeiling, liftUnderCeiling, localCeilingOver, verticalFit, type FitProduct } from './ceilingFit';
import { itemDims } from './itemDims';
import { effectiveCeilingRecess, pinFixedItems } from './mountRules';
import { floorElevationAt } from './raisedAreas';
import { ceilingRecessGeometry, type CeilingClearanceDetails } from './recessCeiling';
import { isCeilingRecessGuest, isRecessGuest, recessPlacement, type RecessRootGeometryMap } from './recessPlacement';
import { surfaceHostOf, surfaceItemIndex } from './surfaceBindings';
import { beddingLayerOf } from './softHost';
import { guestBaseY, itemSurfaceSupport } from './surfacePlacement';
import { SURFACE_BASE_TOLERANCE } from './surfaceSupport';
import { deriveRuns } from './runs/layout';
import { runOwnedPredicate } from './runs/frame';
import { type TemplateCatalog } from './templateCatalog';
import { type ProductDims } from './validation';

type Dims = ReadonlyMap<string, ProductDims>;

/** The height-rule view of engine dims (the web's `EditorProduct` maps to the same values through `productDimsOf`). */
function fitProductsOf(dims: Dims): Record<string, FitProduct> {
  const out: Record<string, FitProduct> = {};
  for (const [id, d] of dims)
    out[id] = { width: d.width, depth: d.depth, height: d.height, fixtureType: d.fixtureType ?? '', categorySlug: d.categorySlug };
  return out;
}

/**
 * The load-time guest re-support (moved from the editor store's `load`): every SURFACE guest is put back on its host's
 * top (a recessed guest at its derived base) when that differs by more than `SURFACE_BASE_TOLERANCE`; a guest whose host
 * or support cannot be resolved keeps its pose (the validator reports it). Each guest is resolved against the input
 * items. Returns the same scene object when nothing moves.
 *
 * 66-D: an upper bedding layer (throw, pillow) is layer-aware: it rests on the lower layers it overlaps (a pillow on a
 * bedding layer lift (a pillow on a bedspread keeps its lift), not on the flat seat plane. Every other guest is re-seated exactly as before.
 *
 * 66-E E5 (`reseatSurfaceGuests`, same function): layer 0 included, lowest layer first. A draped layer-0 guest goes to `guestBaseY`
 * (seat minus its `down`, so a bed replaced by one with another seat height re-sinks the duvet), a folded one (`itemDims` gives the
 * folded bounds, no drape) to the seat; each upper layer to `beddingLayerY` over the lower ones it overlaps, capped by `beddingStackCap`.
 * A guest saved off its rest plane (a duvet at y = seat) is MOVED back like any flat guest: the rest plane is derived, and the
 * old seat height of a replaced bed is indistinguishable from a wrong one. First (R10-F9) a `fold` that the product cannot show is stripped.
 */
export function resupportGuests(
  room: Pick<RoomDocument, 'floorPolygon'>,
  input: SceneDocument,
  dims: Dims,
  rootGeometry?: RecessRootGeometryMap,
): SceneDocument {
  const scene = stripInvalidFold(input, dims);
  const index = surfaceItemIndex({ items: scene.items });
  // Merge with CV3: a run's slot guests move only with their run (`deriveRuns` carries them).
  const runOwned = runOwnedPredicate(scene);
  let changed = scene !== input;
  const items = scene.items.map((guest) => {
    if (guest.anchor !== 'SURFACE' || runOwned(guest)) return guest;
    if (scene.items.filter((i) => i.id === guest.id).length > 1) return guest;
    const host = surfaceHostOf(guest, index);
    const hd = host && itemDims(host, dims);
    const gd = itemDims(guest, dims);
    if (!host || !hd || !gd) return guest;
    if (upperBedding(gd)) return guest; // the layer pass below re-seats it on the lower layers
    let y: number | null = null;
    if (isRecessGuest(gd)) {
      const placement = recessPlacement(scene, dims, guest, host, room.floorPolygon, rootGeometry);
      if (placement.supported) y = placement.baseY;
    } else if (!gd.recessPlacementReason) {
      const support = itemSurfaceSupport(host, hd, guest, gd, room.floorPolygon);
      if (support.supported) y = guestBaseY(support.topY, gd, guest);
    }
    if (y === null || Math.abs(y - guest.position.y) <= SURFACE_BASE_TOLERANCE) return guest;
    changed = true;
    return { ...guest, position: { ...guest.position, y } };
  });
  // 66-D layer pass: the upper bedding layers, lowest first so a pillow over a throw over a duvet stacks.
  const upper = items
    .filter((guest) => guest.anchor === 'SURFACE' && !runOwned(guest) && scene.items.filter((i) => i.id === guest.id).length === 1)
    .map((guest) => ({ guest, gd: itemDims(guest, dims) }))
    .filter((entry): entry is { guest: PlacedItem; gd: ProductDims } => !!entry.gd && upperBedding(entry.gd))
    .sort((a, b) => beddingLayerOf(a.gd.categorySlug)! - beddingLayerOf(b.gd.categorySlug)!);
  let current = items;
  for (const { guest, gd } of upper) {
    const host = surfaceHostOf(guest, index);
    const hd = host && itemDims(host, dims);
    if (!host || !hd) continue;
    const support = itemSurfaceSupport(host, hd, guest, gd, room.floorPolygon);
    if (!support.supported) continue;
    const seat = guestBaseY(support.topY, gd, guest);
    const lowerSiblings = current
      .filter((sibling) => sibling.id !== guest.id && sibling.parentItemId === host.id && sibling.anchor === 'SURFACE')
      .flatMap((sibling) => {
        const sd = itemDims(sibling, dims);
        return sd && isLowerBeddingLayer(gd.categorySlug, sd.categorySlug) ? [{ item: sibling, dims: sd }] : [];
      });
    const lower = lowerSiblings.map((sibling) => beddingLayerItemOf(sibling.item, sibling.dims, room.floorPolygon));
    const y =
      lower.length === 0
        ? seat
        : beddingLayerY(seat, { footprint: beddingLayerItemOf(guest, gd, room.floorPolygon).footprint, categorySlug: gd.categorySlug }, lower, beddingStackCap(support, lowerSiblings));
    const now = current.find((item) => item.id === guest.id)!;
    if (Math.abs(y - now.position.y) <= SURFACE_BASE_TOLERANCE) continue;
    changed = true;
    current = current.map((item) => (item.id === guest.id ? { ...item, position: { ...item.position, y } } : item));
  }
  return changed ? { ...scene, items: current } : scene;
}

/** The entry point under its 66-E name (the contract's `reseatSurfaceGuests`). */
export const reseatSurfaceGuests = resupportGuests;

/**
 * 66-E E5 (R10-F9): `fold` is only meaningful on a layer-0 item whose strict-current product has fold metadata (and is not pinned to an
 * older asset version). Anywhere else (a product without fold metadata, a flag-off catalogue, a pillow or throw) it is dropped, so it never
 * persists invisibly. An item whose product is unknown keeps it (the validator reports the product). Same scene object when nothing is stripped.
 */
function stripInvalidFold(scene: SceneDocument, dims: Dims): SceneDocument {
  let changed = false;
  const items = scene.items.map((item) => {
    if (item.fold !== true) return item; // `fold: false` is the explicit draped state: kept
    const d = itemDims(item, dims);
    if (!d) return item;
    if (d.fold && (beddingLayerOf(d.categorySlug) ?? 0) === 0) return item;
    changed = true;
    const { fold: _fold, ...rest } = item;
    return rest as PlacedItem;
  });
  return changed ? { ...scene, items } : scene;
}

/** An upper bedding layer (throw, pillow) that is not a recess guest: the guests the layer pass seats. */
function upperBedding(gd: ProductDims): boolean {
  return (beddingLayerOf(gd.categorySlug) ?? 0) > 0 && !isRecessGuest(gd) && !gd.recessPlacementReason;
}

/**
 * Every FLOOR item stands on its local floor (`floorElevationAt` at its centre), as `relevelForRoom` does on a room edit
 * and the editor's `load` does since 61-H review 3 (a raised area removed in the same edit as a lower ceiling must not
 * be judged at the old podium height). Returns the same scene object when nothing moves.
 */
export function settleFloorItems(room: Pick<RoomDocument, 'raisedAreas'>, scene: SceneDocument): SceneDocument {
  // Merge with CV3: base-run modules stand where their run puts them (`deriveRuns`: on the local floor at their own
  // centre); they are not re-levelled here.
  const runOwned = runOwnedPredicate(scene);
  let changed = false;
  const items = scene.items.map((item) => {
    if (item.anchor !== 'FLOOR' || runOwned(item)) return item;
    const y = floorElevationAt(room, item.position.x, item.position.z);
    if (Math.abs(y - item.position.y) < 1e-9) return item;
    changed = true;
    return { ...item, position: { ...item.position, y } };
  });
  return changed ? { ...scene, items } : scene;
}

/** The vertical part of the editor's `load` under `room` (curtains: `hangCurtains` only moves x/z, y is the rod rule). */
export function adaptForLoad(
  room: RoomDocument,
  scene: SceneDocument,
  dims: Dims,
  rootGeometry?: RecessRootGeometryMap,
): SceneDocument {
  const fit = fitProductsOf(dims);
  return resupportGuests(
    room,
    settleFloorItems(room, liftUnderCeiling(room, pinFixedItems(room, scene, fit, dims), fit)),
    dims,
    rootGeometry,
  );
}

/**
 * Items above the ceiling after `adaptForLoad`, by how far (metres, positive only). Unknown products are skipped.
 * Merge with CV3: kitchen runs are derived under `room` first (`deriveRuns`, as the validator and the server's save do),
 * so a wall run is topped under the new ceiling by its own rule and a run module that still pokes through (a tall base
 * column, a wall unit taller than the room) is reported; configured items are measured at their configured size.
 */
export function ceilingOverflows(
  room: RoomDocument,
  scene: SceneDocument,
  dims: Dims,
  rootGeometry?: RecessRootGeometryMap,
  templates?: TemplateCatalog | null,
): Map<string, number> {
  const derived = scene.kitchenRuns?.length ? deriveRuns(room, scene, dims, templates).scene : scene;
  const adapted = adaptForLoad(room, derived, dims, rootGeometry);
  const runOwned = runOwnedPredicate(adapted);
  const out = new Map<string, number>();
  for (const item of adapted.items) {
    const d = itemDims(item, dims);
    if (!d) continue;
    const fit = verticalFit(room, adapted, item, d, effectiveCeilingRecess(adapted, item, d, room));
    // A wall run tops its units at the local ceiling (`deriveRuns`), so a unit taller than the room ends below the floor
    // and still pokes through: for run members the overflow counts either way.
    if (isAboveCeiling(fit) || (runOwned(item) && fit.overflow > 1e-6)) out.set(item.id, fit.overflow);
  }
  return out;
}

/** How far a captured object's top is above the lowest local ceiling over its footprint (negative when it fits). */
export function capturedOverflow(room: RoomDocument, object: CapturedObject): number {
  const ceiling = localCeilingOver(
    room,
    { position: object.position, rotationY: object.rotationY, anchor: 'FLOOR' },
    { width: object.width, depth: object.depth },
  );
  return object.position.y + object.height - ceiling;
}

/** Owner Q2: visible captured objects of this design (after its `capturedEdits`) above the ceiling, by how far. */
export function capturedOverflows(room: RoomDocument, scene: Pick<SceneDocument, 'capturedEdits' | 'items'>): Map<string, number> {
  const out = new Map<string, number>();
  for (const object of effectiveCapturedObjects(room, scene)) {
    if (!object.visible) continue;
    const overflow = capturedOverflow(room, object);
    if (overflow > 1e-6) out.set(object.id, overflow);
  }
  return out;
}

/** CV2-04g (S2b): why a placed recessed spot no longer holds under a ceiling: the drop under it got too shallow or moved away. */
export interface RecessDropFailure {
  reason: 'recess-clearance' | 'recess-margin' | 'recess-slab';
  details?: CeilingClearanceDetails;
}

/**
 * CV2-04g (S2b): the recessed ceiling spots of a design whose own ceiling check fails under `room` because of the ceiling
 * itself: `recess-clearance` (the drop shrank or vanished: the plane under the spot offers less than its depth) or `recess-margin`
 * (an area moved or narrowed so the ring is within 3 cm of an edge). Other reasons (overlap, depth, size) do not depend on the
 * ceiling and are not reported. Keyed by item id. The ONE predicate the room form's impact (`roomChangeImpact`) and the server's
 * room-save gate (`newCeilingOffenders`) share; nothing is clamped or moved.
 */
export function recessDropFailures(room: RoomDocument, scene: SceneDocument, dims: Dims): Map<string, RecessDropFailure> {
  const out = new Map<string, RecessDropFailure>();
  for (const item of scene.items) {
    if (item.anchor !== 'CEILING' || item.parentItemId !== undefined) continue;
    const d = itemDims(item, dims);
    if (!d || !isCeilingRecessGuest(d)) continue;
    const geometry = ceilingRecessGeometry(room, item, d);
    if (geometry.supported) continue;
    if (geometry.reason === 'recess-clearance')
      out.set(item.id, { reason: 'recess-clearance', ...(geometry.details ? { details: geometry.details } : {}) });
    else if (geometry.reason === 'recess-margin') out.set(item.id, { reason: 'recess-margin' });
    // LV-8d-3: a room edit that turns the plane under a spot into a thin slab leaves the spot without a host (no recess in a slab).
    else if (geometry.reason === 'recess-slab') out.set(item.id, { reason: 'recess-slab' });
  }
  return out;
}

/** The recessed spots that a room edit newly leaves without their drop ("new": a spot already failing under the old room is not blamed on the edit). */
export function newRecessDropOffenders(
  oldRoom: RoomDocument,
  newRoom: RoomDocument,
  scene: SceneDocument,
  dims: Dims,
): string[] {
  const before = recessDropFailures(oldRoom, scene, dims);
  return [...recessDropFailures(newRoom, scene, dims).keys()].filter((id) => !before.has(id));
}

/**
 * Items and captured objects of one design that a room edit puts above the ceiling, or further above it ("new or
 * worse": a legacy offender may be improved by raising the ceiling without being fixed in full).
 */
export function newCeilingOffenders(
  oldRoom: RoomDocument,
  newRoom: RoomDocument,
  scene: SceneDocument,
  dims: Dims,
  rootGeometry?: RecessRootGeometryMap,
  templates?: TemplateCatalog | null,
): { items: string[]; captured: string[]; recessSpots: string[] } {
  const worse = (before: Map<string, number>, after: Map<string, number>) =>
    [...after].filter(([id, overflow]) => overflow > Math.max(0, before.get(id) ?? 0) + 1e-6).map(([id]) => id);
  return {
    items: worse(
      ceilingOverflows(oldRoom, scene, dims, rootGeometry, templates),
      ceilingOverflows(newRoom, scene, dims, rootGeometry, templates),
    ),
    captured: worse(capturedOverflows(oldRoom, scene), capturedOverflows(newRoom, scene)),
    // CV2-04g (S2b): a recessed spot left without its drop is refused like an item above the ceiling.
    recessSpots: newRecessDropOffenders(oldRoom, newRoom, scene, dims),
  };
}

type Opening = RoomDocument['openings'][number];
const head = (o: Opening) => o.sillHeight + o.height;
const sameGeometry = (a: Opening, b: Opening) =>
  a.wallIndex === b.wallIndex && a.type === b.type && Math.abs(a.offset - b.offset) < 1e-6 && Math.abs(a.width - b.width) < 1e-6;

/**
 * Room-wall doors/windows that a room edit puts above the ceiling or further above it. Stated exception (61-H H1):
 * openings are checked against `room.ceilingHeight` only — ceiling frames and dropped areas are ignored, as in the
 * validator's OPENING_ABOVE_CEILING and `validateStructureOpenings`. The old opening is matched by id, falling back to
 * the same (wallIndex, offset, width, type) because the server re-ids an opening re-sent without a known id.
 */
export function openingsAboveCeiling(
  oldRoom: Pick<RoomDocument, 'openings' | 'ceilingHeight'>,
  newRoom: Pick<RoomDocument, 'openings' | 'ceilingHeight'>,
): Opening[] {
  return newRoom.openings.filter((o) => {
    const overflow = head(o) - newRoom.ceilingHeight;
    if (overflow <= 1e-6) return false;
    const was = oldRoom.openings.find((p) => p.id === o.id) ?? oldRoom.openings.find((p) => sameGeometry(p, o));
    const before = was ? head(was) - oldRoom.ceilingHeight : 0;
    return overflow > Math.max(0, before) + 1e-6;
  });
}
