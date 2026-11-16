import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { capturedPermissions, itemDims, itemSurfaceSupport, MATCH_GUESTS_PER_HOST, MATCH_PLACEMENT_CAP, normaliseAngle, placedItemRotationY, surfaceSpot, type ProductDims } from '@keyif/scene-engine';
import type { EditorProduct } from '../editor.api';

/**
 * M9-1f B1 (docs/tasks/mobile/M9-1f-B1-carriers-spec.md section 3): a tray chip of a lane item that rested on a scanned carrier is placed on
 * the product that replaced that carrier. The pure core: no store access, nothing is committed here. The editor store passes its own
 * `hostEligible` and `supportGuestDetailed` in `deps` (they live in the store, which imports this module).
 */

/** The carrier of one lane item, from the match proposal's `surface[]` entry: the captured object, its RoomPlan category, the item in the carrier's own frame. */
export interface CarrierRef {
  carrierId: string;
  carrierCategory: string;
  /** Metres: the item's offset from the carrier centre in the carrier's own frame (`lx = dx c - dz s, lz = dx s + dz c`, c/s of the carrier's `rotationY`). */
  local: readonly [number, number];
  /**
   * The product ids that entry of `surface[]` offered (its `candidates`). A guest placed on the carrier is a matcher placement (origin MATCH, owner
   * decision 2026-11-15) only when its product is one of them; absent or empty: always MANUAL.
   */
  candidateProductIds?: readonly string[];
}
/** `pending`: a proposal is still being prepared (a tap then says so and falls back to the host pick); undefined: no proposal, item or carrier (today's host pick). */
export type CarrierLookupResult = CarrierRef | 'pending' | undefined;
export type CarrierLookup = (key: string) => CarrierLookupResult;

/** Mirrors the store's `Supported`: a refusal's `reason` is a copy key for a recess refusal and null otherwise. */
export type CarrierSupport = { ok: true; item: PlacedItem } | { ok: false; reason: string | null };
export interface CarrierDeps {
  /** The store's catalogue dims (`dimsOf(products)`). */
  dims: ReadonlyMap<string, ProductDims>;
  /** The store's `hostEligible`: not nested, FLOOR/WALL, not the guest itself, and `hostAcceptsGuest`. */
  hostEligible: (host: PlacedItem, hostDims: ProductDims, guest: PlacedItem, guestDims: ProductDims) => boolean;
  /** The store's `supportGuestDetailed(room, items, products, guest, true)` for the given scene items: clamp, support, soft seat plane, recess. */
  support: (items: readonly PlacedItem[], guest: PlacedItem) => CarrierSupport;
}
export interface CarrierPlanInput {
  room: Pick<RoomDocument, 'floorPolygon' | 'capturedObjects'>;
  scene: Pick<SceneDocument, 'items' | 'capturedEdits'>;
  guestProduct: Pick<EditorProduct, 'id' | 'asset'>;
  carrier: CarrierRef;
  guestId: string;
}
/**
 * `ok`: the supported guest, ready for one `commit`. `notReplaced`: the carrier has no replacement product in this design yet (the chip waits;
 * a second tap opens the host pick). `cannotCarry`: the replacement cannot carry this guest (`reason` is a copy key when the engine named one).
 * `noCarrier`: the carrier's data is unusable here (box or dims missing): behave as a chip without a carrier.
 */
export type CarrierPlan =
  | { ok: true; guest: PlacedItem }
  | { ok: false; kind: 'notReplaced' | 'noCarrier' }
  | { ok: false; kind: 'cannotCarry'; reason: string | null };

const finite = (n: number) => Number.isFinite(n);
const MIN_RATIO = 0.5;
const MAX_RATIO = 2;

/**
 * The host of a carrier: the item that replaced the captured box (`capturedEdits` is an array, searched by `capturedId`).
 * FLOOR hosts only at the planner (a WALL host's yaw comes from its wall normal, so a carrier-local offset would not carry over).
 */
export function carrierHostOf(scene: Pick<SceneDocument, 'items' | 'capturedEdits'>, carrierId: string): PlacedItem | undefined {
  const replacedBy = scene.capturedEdits?.find((edit) => edit.capturedId === carrierId)?.replacedByItemId;
  return replacedBy ? scene.items.find((item) => item.id === replacedBy) : undefined;
}

/**
 * The origin of a guest placed on a carrier's replacement (owner decision 2026-11-15, the server's `assertMatchBacking`): MATCH only when the product
 * is a candidate of THAT `surface[]` entry, the host is a MATCH item replacing the carrier (`carrierHostOf`), the design is below the 64-item
 * matcher cap and the host holds fewer than `MATCH_GUESTS_PER_HOST` MATCH guests (the server's bounds, P3 review S2: the guest past the bound is a
 * MANUAL one); MANUAL otherwise (counted in the plan quota, as before). A host-pick placement (no carrier) never asks: it is MANUAL.
 * `scene` is the scene WITHOUT the guest being judged (a guest that already exists is not counted against the bounds).
 */
export function carrierGuestOrigin(scene: Pick<SceneDocument, 'items' | 'capturedEdits'>, carrier: CarrierRef, productId: string): 'MATCH' | 'MANUAL' {
  if (!carrier.candidateProductIds?.includes(productId)) return 'MANUAL';
  const host = carrierHostOf(scene, carrier.carrierId);
  if (host?.origin !== 'MATCH') return 'MANUAL';
  if (scene.items.filter((item) => item.origin === 'MATCH' && item.anchor === 'SURFACE' && item.parentItemId === host.id).length >= MATCH_GUESTS_PER_HOST) return 'MANUAL';
  return scene.items.filter((item) => item.origin === 'MATCH').length >= MATCH_PLACEMENT_CAP ? 'MANUAL' : 'MATCH';
}

/**
 * The origin of an EXISTING guest moved onto another host (P3 review S4: the server only keeps MATCH on the same parent, so a re-parented guest would be
 * refused on the first save): MATCH is kept only when the new host is a MATCH host whose carrier's `surface[]` entries list the product
 * (`carrierGuestOrigin`, which also applies the bounds, the guest itself not counted); anything else is MANUAL. A MANUAL guest stays MANUAL.
 */
export function reparentedGuestOrigin(scene: Pick<SceneDocument, 'items' | 'capturedEdits'>, guest: PlacedItem, hostId: string): 'MATCH' | 'MANUAL' {
  if (guest.origin !== 'MATCH') return 'MANUAL';
  const carrierId = scene.capturedEdits?.find((edit) => edit.replacedByItemId === hostId)?.capturedId;
  const candidateProductIds = carrierId === undefined ? undefined : carrierProducts(carrierId);
  if (carrierId === undefined || !candidateProductIds) return 'MANUAL';
  const others = { ...scene, items: scene.items.filter((item) => item.id !== guest.id) };
  return carrierGuestOrigin(others, { carrierId, carrierCategory: '', local: [0, 0], candidateProductIds }, guest.productId);
}

/**
 * The scanned box's pose as the design has it: the raw box plus the per-design `move` (`effectiveCapturedObjects` returns nothing for a
 * replaced box, so the edit is applied here; a box that may not move ignores it).
 */
function boxPose(room: Pick<RoomDocument, 'capturedObjects'>, scene: Pick<SceneDocument, 'capturedEdits'>, carrierId: string) {
  const box = room.capturedObjects.find((object) => object.id === carrierId);
  if (!box) return undefined;
  const move = scene.capturedEdits?.find((edit) => edit.capturedId === carrierId)?.move;
  const moves = move !== undefined && capturedPermissions(box).move;
  return {
    x: box.position.x + (moves ? move.dx : 0),
    z: box.position.z + (moves ? move.dz : 0),
    rotationY: box.rotationY + (moves ? move.dRotationY : 0),
    width: box.width,
    depth: box.depth,
  };
}

/** Pure: where the chip's guest goes on the carrier's replacement, or why not. */
export function planCarrierGuest(input: CarrierPlanInput, deps: CarrierDeps): CarrierPlan {
  const { room, scene, guestProduct, carrier, guestId } = input;
  const host = carrierHostOf(scene, carrier.carrierId);
  if (!host) return { ok: false, kind: 'notReplaced' };
  const box = boxPose(room, scene, carrier.carrierId);
  const hostDims = itemDims(host, deps.dims);
  if (!box || !hostDims || !guestProduct.asset || !carrier.local.every(finite)) return { ok: false, kind: 'noCarrier' };
  const base: PlacedItem = {
    id: guestId,
    productId: guestProduct.id,
    variantId: null,
    assetVersion: guestProduct.asset.version,
    anchor: 'SURFACE',
    parentItemId: host.id,
    rotationY: 0,
    position: { x: host.position.x, y: host.position.y, z: host.position.z },
    origin: 'MANUAL',
  };
  const guestDims = itemDims(base, deps.dims);
  if (!guestDims) return { ok: false, kind: 'noCarrier' };
  // A WALL host (a wall cabinet that replaced the box) takes its yaw from the wall: the offset does not carry over, so the host pick decides.
  if (host.anchor !== 'FLOOR' || !deps.hostEligible(host, hostDims, base, guestDims)) return { ok: false, kind: 'cannotCarry', reason: null };

  // 1. The item in the world, from the scanned box: its offset rotated by the box's yaw (the inverse of the phone's `local`, `x = lx c + lz s`,
  //    `z = -lx s + lz c`), after scaling the offset per axis by hostDims / boxDims so a cushion at the end of a long scanned sofa lands at the end
  //    of a shorter product. 2. Carried rigidly from the box pose to the host pose (the `carryGuests` delta: rotate by hostRot - boxRot, translate
  //    to the host centre). Together this is `host + R(hostRot) * scaled`, whatever the replacement slid or clamped.
  //    The ratios are clamped to [0.5, 2]: a degenerate scanned box (0.1 m wide) must not fling the offset 20x before the support clamp.
  const ratio = (host: number, scanned: number) => (scanned > 0 && finite(host / scanned) ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, host / scanned)) : 1);
  const hostRotation = placedItemRotationY(host, room.floorPolygon);
  // M9-7a (H5): a host turned by a quarter turn of the scanned box (the footprint swap of a front-less product, or a user's 90 / 180 flip) is the same object seen
  // in another orientation, so the scanned offset stays where it was seen: a quarter turn crosses the width and depth ratios and only the rest of the turn
  // (`res`) is carried rigidly. Any other host yaw (a free user rotation) keeps the rigid carry of the whole turn.
  const turn = normaliseAngle(hostRotation - box.rotationY);
  let quarter = Math.round(turn / (Math.PI / 2));
  let res = normaliseAngle(turn - quarter * (Math.PI / 2));
  if (Math.abs(res) > 1e-6) {
    quarter = 0;
    res = turn;
  }
  const crossed = Math.abs(quarter) % 2 === 1; // k can be -1: use the absolute value
  const sx = crossed ? ratio(hostDims.depth, box.width) : ratio(hostDims.width, box.width);
  const sz = crossed ? ratio(hostDims.width, box.depth) : ratio(hostDims.depth, box.depth);
  const lx = carrier.local[0] * sx, lz = carrier.local[1] * sz;
  const bc = Math.cos(box.rotationY), bs = Math.sin(box.rotationY);
  const worldX = box.x + lx * bc + lz * bs, worldZ = box.z - lx * bs + lz * bc;
  const delta = res;
  const dc = Math.cos(delta), ds = Math.sin(delta);
  const dx = worldX - box.x, dz = worldZ - box.z;
  const guest: PlacedItem = {
    ...base,
    rotationY: hostRotation,
    position: { x: host.position.x + dx * dc + dz * ds, y: host.position.y, z: host.position.z - dx * ds + dz * dc },
  };

  // 3. One supported call (clamp to the top, support, the soft seat plane, recess); a refusal falls back to the host's first placeable spot.
  const placed = deps.support(scene.items, guest);
  if (placed.ok) return { ok: true, guest: placed.item };
  const spot = surfaceSpot(host, hostDims, guest, guestDims, room.floorPolygon, hostRotation);
  if (spot) {
    const spotted = deps.support(scene.items, { ...guest, position: spot.position, rotationY: spot.rotationY });
    if (spotted.ok) return { ok: true, guest: spotted.item };
  }
  if (placed.reason) return { ok: false, kind: 'cannotCarry', reason: placed.reason };
  const support = itemSurfaceSupport(host, hostDims, guest, guestDims, room.floorPolygon);
  return { ok: false, kind: 'cannotCarry', reason: support.supported ? null : `editor.surface.${support.reason}` };
}

// ---- Settable hooks (the store reads them; the match sheet wires them, so the store never imports the match store) ----

let lookup: CarrierLookup = () => undefined;
/** Wires the proposal's `surface[]` lookup. Default: no carrier for any key (today's host pick). Returns the previous lookup. */
export function setCarrierLookup(next: CarrierLookup | null): void {
  lookup = next ?? (() => undefined);
  bumpCarrierLookup();
}
/** A counter the tray subscribes to: the lookup was replaced or its source (the proposal on show) changed, so the carrier word of a chip may differ. */
let lookupVersion = 0;
const lookupListeners = new Set<() => void>();
export function bumpCarrierLookup(): void {
  lookupVersion++;
  for (const listener of [...lookupListeners]) listener();
}
export function subscribeCarrierLookup(listener: () => void): () => void {
  lookupListeners.add(listener);
  return () => void lookupListeners.delete(listener);
}
export const carrierLookupVersion = (): number => lookupVersion;
export function getCarrierLookup(): CarrierLookup {
  return lookup;
}

let carrierProducts: (carrierId: string) => readonly string[] | undefined = () => undefined;
/** Wires the product ids the proposal's `surface[]` entries offer for a carrier (by captured id), for `reparentedGuestOrigin`. Default: none (a re-parented guest is MANUAL). */
export function setCarrierProducts(next: ((carrierId: string) => readonly string[] | undefined) | null): void {
  carrierProducts = next ?? (() => undefined);
}

let placedKeyHook: (key: string) => void = () => {};
/**
 * Called once when a keyed chip's guest was placed (by the carrier or the host pick), after its key was recorded. The decision `accepted`
 * PATCH (P3 section 4) is wired here. Default: nothing.
 */
export function setOnKeyPlaced(next: ((key: string) => void) | null): void {
  placedKeyHook = next ?? (() => {});
}
export function notifyKeyPlaced(key: string): void {
  try {
    placedKeyHook(key);
  } catch {
    // A failing decision hook never undoes a placement.
  }
}
