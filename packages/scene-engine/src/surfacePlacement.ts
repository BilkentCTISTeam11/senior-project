import type { PlacedItem, PlacedItemShelf, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY } from './geometry';
import { shelfHostLocal, type ShelfCellWorld } from './storage/cells';
import { isRecessGuest, recessGeometry, RECESS_MARGIN } from './recessPlacement';
import { SURFACE_OVERHANG, surfaceSupport, type SurfaceSupport } from './surfaceSupport';
import type { ProductDims } from './validation';
import { footprintOf, supportFootprintOf } from './validation';
import { drapeDownOf, drapeOf, type DrapeMeta } from './drape';
import { foldedFits, headOffsetOf } from './beddingState';
import { itemDims } from './itemDims';
import { hostCarriesGuest, softSeatFraction, softSeatSupport } from './softHost';

/**
 * Base-height policy of every other guest (66-E E2): `topY - down` for a draped guest (its rest plane lands on the top), else
 * `topY`. `guestDims` is the item's own dims (`itemDims`, so a folded item has no drape) and `item.fold` is also honoured.
 */
export function guestBaseY(topY: number, guestDims: { drape?: DrapeMeta | null } | null | undefined, item: Pick<PlacedItem, 'fold'>): number {
  return topY - drapeDownOf(item, guestDims);
}

/** The y of a guest's rest plane: its position y plus `down` (0 for a folded or non-drape guest). */
export function restPlaneY(item: Pick<PlacedItem, 'fold' | 'position'>, dims: { drape?: DrapeMeta | null } | null | undefined): number {
  return item.position.y + drapeDownOf(item, dims);
}

/** The footprint a SURFACE guest occupies on its host (`supportFootprintOf`; the guest is a surface guest by construction here). */
export function surfaceGuestFootprintOf(guest: PlacedItem, dims: ProductDims, polygon: readonly Vec2[]) {
  return supportFootprintOf(guest.anchor === 'SURFACE' ? guest : { ...guest, anchor: 'SURFACE' }, dims, polygon);
}

export function itemSurfaceSupport(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
): SurfaceSupport {
  const drape = drapeOf(guestDims);
  if (drape) return drapedSurfaceSupport(host, hostDims, guest, guestDims, polygon, { down: drape.down, headOffset: headOffsetOf(guestDims) });
  if (guest.fold === true && guestDims.fold) {
    // 66-E E3: a folded guest (its dims are the folded bounds, no drape) needs a bed or cot too; the folded model not fitting is `fold-fit`.
    const seat = softSeatFraction(hostDims, host.anchor, guestDims, { down: 0 });
    if (seat === null) return { supported: false, reason: 'drape-host' };
    const result = softSeatSupport(footprintOf(host, hostDims, polygon), host.position.y, hostDims.height, seat, surfaceGuestFootprintOf(guest, guestDims, polygon));
    return !result.supported && result.reason === 'footprint' ? { supported: false, reason: 'fold-fit' } : result;
  }
  // Task 63: a host that carries only through the soft-host list (cushions on a sofa) offers the seat plane.
  const fraction = hostCarriesGuest(hostDims, guestDims) ? null : softSeatFraction(hostDims, host.anchor, guestDims);
  if (fraction !== null)
    return softSeatSupport(footprintOf(host, hostDims, polygon), host.position.y, hostDims.height, fraction, surfaceGuestFootprintOf(guest, guestDims, polygon));
  return surfaceSupport(
    footprintOf(host, hostDims, polygon),
    host.position.y,
    hostDims.height,
    hostDims.heightMap,
    surfaceGuestFootprintOf(guest, guestDims, polygon),
  );
}

/**
 * 66-E E3: the support of a draped guest (dims with `drape`): only a bed or cot listing its category carries it (`drape-host`
 * otherwise), at the seat plane. A footprint overflow, a hem that would touch the floor or a cover far smaller than the bed is
 * `fold-required` when the folded model fits the host and `fold-fit` (`drape-undersize` for the undersize case) when it does not.
 */
function drapedSurfaceSupport(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
  drape: { down: number; headOffset: number },
): SurfaceSupport {
  const fraction = softSeatFraction(hostDims, host.anchor, guestDims, drape);
  if (fraction === null) return { supported: false, reason: 'drape-host' };
  const result = softSeatSupport(footprintOf(host, hostDims, polygon), host.position.y, hostDims.height, fraction, surfaceGuestFootprintOf(guest, guestDims, polygon), drape);
  if (result.supported || !(result.reason === 'footprint' || result.reason === 'fold-required' || result.reason === 'drape-undersize')) return result;
  if (foldedFits(hostDims, guestDims)) return { supported: false, reason: 'fold-required' };
  return { supported: false, reason: result.reason === 'drape-undersize' ? 'drape-undersize' : 'fold-fit' };
}

/** Rigid world-space carry. Does not mutate either scene or derive a second history entry. */
export function carryGuests(
  before: SceneDocument,
  after: SceneDocument,
  room: RoomDocument,
): SceneDocument {
  const previous = new Map(before.items.map((item) => [item.id, item]));
  const current = new Map(after.items.map((item) => [item.id, item]));
  const items = after.items.map((guest) => {
    if (guest.anchor !== 'SURFACE' || !guest.parentItemId) return guest;
    const oldHost = previous.get(guest.parentItemId),
      host = current.get(guest.parentItemId);
    if (!oldHost || !host || oldHost === host) return guest;
    const delta =
      placedItemRotationY(host, room.floorPolygon) -
      placedItemRotationY(oldHost, room.floorPolygon);
    const c = Math.cos(delta),
      s = Math.sin(delta);
    const dx = guest.position.x - oldHost.position.x,
      dz = guest.position.z - oldHost.position.z;
    return {
      ...guest,
      rotationY: guest.rotationY + delta,
      position: {
        x: host.position.x + dx * c + dz * s,
        z: host.position.z - dx * s + dz * c,
        y: guest.position.y + host.position.y - oldHost.position.y,
      },
    };
  });
  return { ...after, items };
}

export interface SurfaceSpot {
  hostId: string;
  position: PlacedItem['position'];
  rotationY: number;
  /** CV3-09s §3.7: the spot stands on this shelf cell of a storage host (absent: the host top). */
  shelf?: PlacedItemShelf;
  /** CV3-09s §3.7: that cell's geometry; `surfaceRayHit` tests its box instead of a top plane. */
  cell?: ShelfCellWorld;
}

/** Centre first, then row-major cell centres. A listed host always has a keyboard-placeable spot. */
export function surfaceSpot(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
  rotationY = placedItemRotationY(host, polygon),
): SurfaceSpot | null {
  const check = (x: number, z: number): SurfaceSpot | null => {
    const probe = { ...guest, rotationY, position: { x, y: 0, z } };
    if (isRecessGuest(guestDims)) {
      // Recessed guest: the margin/clearance geometry decides, and the spot sits at the derived base.
      // `hostDims` carries the root's strict-current geometry as the caller's per-query override.
      const placement = recessGeometry(host, hostDims, probe, guestDims, polygon);
      return placement.supported
        ? { hostId: host.id, position: { x, y: placement.baseY, z }, rotationY }
        : null;
    }
    const result = itemSurfaceSupport(host, hostDims, probe, guestDims, polygon);
    return result.supported
      ? { hostId: host.id, position: { x, y: guestBaseY(result.topY, guestDims, guest), z }, rotationY }
      : null;
  };
  const centre = check(host.position.x, host.position.z);
  if (centre) return centre;
  const n = hostDims.heightMap?.n;
  const cells = Number.isInteger(n) && n! >= 1 && n! <= 64 ? n! : 16;
  const c = Math.cos(rotationY),
    s = Math.sin(rotationY);
  for (let row = 0; row < cells; row++)
    for (let col = 0; col < cells; col++) {
      const lx = ((col + 0.5) / cells - 0.5) * hostDims.width;
      const lz = ((row + 0.5) / cells - 0.5) * hostDims.depth;
      const spot = check(host.position.x + lx * c + lz * s, host.position.z - lx * s + lz * c);
      if (spot) return spot;
    }
  return null;
}

/** Host-local clamp uses the same corner/rotation convention as validation. */
export function clampSurfaceGuest(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
): PlacedItem {
  const theta = placedItemRotationY(host, polygon),
    c = Math.cos(theta),
    s = Math.sin(theta);
  // 66-E E2: a draped guest is clamped by its support footprint; (ox, oz) is the support centre's offset from the item position
  // (0 for every other guest), so the result converts back with +foot/2 along the item's +Z.
  const support = surfaceGuestFootprintOf(guest, guestDims, polygon);
  const ox = support.cx - guest.position.x,
    oz = support.cz - guest.position.z;
  const dx = support.cx - host.position.x,
    dz = support.cz - host.position.z;
  const local = footprintCorners({ ...support, cx: 0, cz: 0 }).map(
    ([x, z]) => [x * c - z * s, x * s + z * c],
  );
  const rx = Math.max(...local.map(([x]) => Math.abs(x!))),
    rz = Math.max(...local.map(([, z]) => Math.abs(z!)));
  // A recessed guest keeps RECESS_MARGIN inside every edge instead of overhanging by SURFACE_OVERHANG.
  const reach = isRecessGuest(guestDims) ? -RECESS_MARGIN : SURFACE_OVERHANG;
  const bx = Math.max(0, hostDims.width / 2 + reach - rx),
    bz = Math.max(0, hostDims.depth / 2 + reach - rz);
  const x = Math.max(-bx, Math.min(bx, dx * c - dz * s));
  const z = Math.max(-bz, Math.min(bz, dx * s + dz * c));
  return {
    ...guest,
    position: {
      ...guest.position,
      x: host.position.x + x * c + z * s - ox,
      z: host.position.z - x * s + z * c - oz,
    },
  };
}

export function surfaceContainsPoint(
  host: PlacedItem,
  dims: ProductDims,
  point: { x: number; z: number },
  polygon: readonly Vec2[],
): boolean {
  const theta = placedItemRotationY(host, polygon),
    c = Math.cos(theta),
    s = Math.sin(theta);
  const dx = point.x - host.position.x,
    dz = point.z - host.position.z;
  return Math.abs(dx * c - dz * s) <= dims.width / 2 && Math.abs(dx * s + dz * c) <= dims.depth / 2;
}

/**
 * Entry distance of a ray into the host's whole body (its oriented width x height x depth box, from the host's
 * base to its top), or null. `topFace` tells whether the ray enters through the top face (then the top-plane hit
 * is the precise answer) or through a side.
 */
function bodyEntry(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  host: PlacedItem,
  dims: ProductDims,
  polygon: readonly Vec2[],
): { distance: number; topFace: boolean } | null {
  const theta = placedItemRotationY(host, polygon),
    c = Math.cos(theta),
    s = Math.sin(theta);
  // Host-local frame, the same rotation convention as `surfaceContainsPoint`.
  const ox = origin.x - host.position.x,
    oz = origin.z - host.position.z;
  const o = [ox * c - oz * s, origin.y - host.position.y, ox * s + oz * c];
  const d = [direction.x * c - direction.z * s, direction.y, direction.x * s + direction.z * c];
  const lo = [-dims.width / 2, 0, -dims.depth / 2],
    hi = [dims.width / 2, dims.height, dims.depth / 2];
  let near = 0,
    far = Infinity,
    axis = -1;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]!) < 1e-12) {
      if (o[k]! < lo[k]! || o[k]! > hi[k]!) return null;
      continue;
    }
    const t1 = (lo[k]! - o[k]!) / d[k]!,
      t2 = (hi[k]! - o[k]!) / d[k]!;
    const enter = Math.min(t1, t2),
      leave = Math.max(t1, t2);
    if (enter > near) {
      near = enter;
      axis = k;
    }
    far = Math.min(far, leave);
    if (near > far) return null;
  }
  return { distance: near, topFace: axis === 1 && d[1]! < 0 };
}

/** A front tap this close (metres, front plane) to an offered cell picks it (a divider, a shelf edge, the side panels). */
export const SHELF_FRONT_REACH = 0.04;
/** A cell entry within this distance of a body entry wins over the body (§3.7). */
const CELL_BEATS_BODY = 0.001;

const sameShelf = (a: PlacedItemShelf | undefined, b: PlacedItemShelf | undefined) =>
  a === b || (!!a && !!b && a.zone === b.zone && a.cell === b.cell);

/** Host-local ray (origin, direction) for a host at `pose` (the `shelfHostLocal` frame). */
function localRay(
  cell: ShelfCellWorld,
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
): { o: [number, number, number]; d: [number, number, number] } {
  const c = Math.cos(cell.pose.rotationY),
    s = Math.sin(cell.pose.rotationY);
  const [ox, oz] = shelfHostLocal(cell.pose, [origin.x, origin.z]);
  return { o: [ox, origin.y, oz], d: [direction.x * c - direction.z * s, direction.y, direction.x * s + direction.z * c] };
}

/** World x/z of a host-local point of `cell`'s host. */
function cellWorld(cell: ShelfCellWorld, lx: number, lz: number): { x: number; z: number } {
  const c = Math.cos(cell.pose.rotationY),
    s = Math.sin(cell.pose.rotationY);
  return { x: cell.pose.position.x + lx * c + lz * s, z: cell.pose.position.z - lx * s + lz * c };
}

/**
 * CV3-09s §3.7: where a ray enters a cell through its front face (the shelf front, host-local +Z), projected onto the cell floor;
 * null when it passes beside, above or below the cell's air or comes from behind.
 */
export function shelfCellRayEntry(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  cell: ShelfCellWorld,
): { distance: number; position: PlacedItem['position'] } | null {
  const { o, d } = localRay(cell, origin, direction);
  const front = cell.z[1];
  if (d[2] >= -1e-12 || o[2] < front) return null;
  const t = (front - o[2]) / d[2];
  const x = o[0] + t * d[0],
    y = o[1] + t * d[1];
  if (t < 0 || x < cell.x[0] || x > cell.x[1] || y < cell.floorY || y > cell.ceilingY) return null;
  const world = cellWorld(cell, x, front);
  return { distance: t, position: { x: world.x, y: cell.floorY, z: world.z } };
}

/**
 * CV3-09s §3.7: the offered cell nearest a point on the host's front (a body entry), measured in the front plane (x along the
 * shelf, world y), and that point projected onto the cell floor at the shelf front. `reach` bounds the distance (Infinity: any).
 */
function nearestCellOnFront(
  cells: readonly SurfaceSpot[],
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  distance: number,
  reach: number,
): { spot: SurfaceSpot; position: PlacedItem['position'] } | null {
  let best: { spot: SurfaceSpot; position: PlacedItem['position']; gap: number } | null = null;
  for (const spot of cells) {
    const cell = spot.cell!;
    const { o, d } = localRay(cell, origin, direction);
    const x = o[0] + distance * d[0],
      y = o[1] + distance * d[1];
    const gx = Math.max(cell.x[0] - x, 0, x - cell.x[1]),
      gy = Math.max(cell.floorY - y, 0, y - cell.ceilingY);
    const gap = Math.hypot(gx, gy);
    if (gap > reach || (best && gap >= best.gap)) continue;
    const world = cellWorld(cell, Math.min(Math.max(x, cell.x[0]), cell.x[1]), cell.z[1]);
    best = { spot, position: { x: world.x, y: cell.floorY, z: world.z }, gap };
  }
  return best && { spot: best.spot, position: best.position };
}

/**
 * Ray vs cached top planes; point containment is cheap, support is checked only for nearest host.
 * With `body` (host picking, CV2-12c) the ray is also tested against each host's whole body: a tap on the front
 * or side of a unit selects that host, previewed at its spot (the same spot a tap on its top would use for the
 * centre). `body` is never set while dragging a placed guest, which only ever follows tops and cell fronts.
 *
 * CV3-09s §3.7: a spot with a `cell` is a shelf cell of a storage host: the ray hits it where it enters the cell's front face,
 * projected onto the cell floor (the hit carries the spot's `shelf`). Nearest wins among top planes, cells and bodies; a cell
 * beats a body entry within 1 mm. A body entry of a host with offered cells picks the cell nearest the entry point in the front
 * plane (within `SHELF_FRONT_REACH`, so the dividers and shelf edges between cells are tap targets too), else the host's top spot,
 * else its nearest cell at any distance.
 */
export function surfaceRayHit(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  spots: readonly SurfaceSpot[],
  items: readonly PlacedItem[],
  products: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
  options: { body?: boolean } = {},
) {
  let nearest: {
    host: PlacedItem;
    position: PlacedItem['position'];
    distance: number;
    body?: boolean;
    shelf?: PlacedItemShelf;
  } | null = null;
  const hosts = new Map<string, { host: PlacedItem; dims: ProductDims; top: SurfaceSpot | null; cells: SurfaceSpot[] }>();
  for (const spot of spots) {
    let entry = hosts.get(spot.hostId);
    if (!entry) {
      const host = items.find((i) => i.id === spot.hostId),
        dims = host && itemDims(host, products);
      if (!host || !dims) continue;
      entry = { host, dims, top: null, cells: [] };
      hosts.set(spot.hostId, entry);
    }
    const { host, dims } = entry;
    if (spot.cell) {
      entry.cells.push(spot);
      const hit = shelfCellRayEntry(origin, direction, spot.cell);
      if (hit && (!nearest || hit.distance < nearest.distance))
        nearest = { host, position: hit.position, distance: hit.distance, shelf: spot.shelf };
      continue;
    }
    entry.top ??= spot;
    if (Math.abs(direction.y) >= 1e-9) {
      const t = (spot.position.y - origin.y) / direction.y;
      if (t >= 0 && (!nearest || t < nearest.distance)) {
        const x = origin.x + t * direction.x,
          z = origin.z + t * direction.z;
        if (surfaceContainsPoint(host, dims, { x, z }, polygon))
          nearest = { host, position: { x, y: spot.position.y, z }, distance: t };
      }
    }
  }
  if (!options.body) return nearest;
  for (const { host, dims, top, cells } of hosts.values()) {
    const entry = bodyEntry(origin, direction, host, dims, polygon);
    // A top-face entry is the top-plane hit above (or lies on the box top, which that plane test covers).
    if (!entry || entry.topFace || (nearest && entry.distance >= nearest.distance)) continue;
    if (nearest?.shelf && nearest.distance - entry.distance <= CELL_BEATS_BODY) continue;
    const front = cells.length ? nearestCellOnFront(cells, origin, direction, entry.distance, top ? SHELF_FRONT_REACH : Infinity) : null;
    if (front) nearest = { host, position: front.position, distance: entry.distance, body: true, shelf: front.spot.shelf };
    else if (top) nearest = { host, position: top.position, distance: entry.distance, body: true };
  }
  return nearest;
}

/** CV3-09s: the spot of `spots` for `hostId` on `shelf` (absent: the top). */
export function surfaceSpotIndex(spots: readonly SurfaceSpot[], hostId: string, shelf?: PlacedItemShelf): number {
  return spots.findIndex((spot) => spot.hostId === hostId && sameShelf(spot.shelf, shelf));
}
