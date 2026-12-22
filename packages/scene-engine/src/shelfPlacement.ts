/**
 * CV3-09s §3.5/§3.7 — placing SURFACE guests on the shelf cells of storage modules: `shelfSpot` (a free spot on one cell) and
 * `reseatShelfGuests` (after any change to a storage host, every guest of it is put back on a level that still holds it).
 * Pure: no store, no view. Which cells the editor offers while a door is closed is `shelfCellOffered` (storage/shelfHost.ts).
 */
import type { PlacedItem, PlacedItemShelf, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap, footprintCorners, footprintInsidePolygon, placedItemRotationY, type Footprint } from './geometry';
import { itemDims } from './itemDims';
import { isRecessGuest } from './recessPlacement';
import { floorElevationAt } from './raisedAreas';
import { hostCarriesGuest } from './softHost';
import { SURFACE_BASE_TOLERANCE, SURFACE_OVERHANG } from './surfaceSupport';
import { clampSurfaceGuest, guestBaseY, itemSurfaceSupport, surfaceSpot } from './surfacePlacement';
import { SHELF_SIDE_GAP, shelfCellKey, shelfFit, shelfHostLocal, type ShelfCellWorld, type ShelfHost } from './storage/cells';
import { SHELF_HOSTING_POLICY, storageShelfHost, type ShelfHostingPolicy } from './storage/shelfHost';
import type { TemplateCatalog } from './templateCatalog';
import { footprintOf, type ProductDims } from './validation';

/** The grid a free spot is searched on (metres), as `onTopSpot`. */
export const SHELF_SPOT_STEP = 0.05;
/** Air between a host's front and a guest put on the floor in front of it (§3.5 step 4). */
export const SHELF_FLOOR_GAP = 0.05;
/**
 * PROVISIONAL (owner Q2): how far beyond `SHELF_FLOOR_GAP` the floor spot in front of a host is searched (metres). A guest whose
 * floor spot is outside the room within this reach (a module at a room corner) or whose product may not stand on the floor is
 * removed instead (the policy's alternative), so a guest never makes the user's storage edit invalid.
 */
export const SHELF_FLOOR_REACH = 0.6;
const EPS = 1e-9;

export interface ShelfSpot {
  hostId: string;
  shelf: PlacedItemShelf;
  position: PlacedItem['position'];
  rotationY: number;
}

/** World point of a host-local point (the inverse of `shelfHostLocal`). */
function hostWorld(cell: ShelfCellWorld, [x, z]: readonly [number, number]): [number, number] {
  const c = Math.cos(cell.pose.rotationY);
  const s = Math.sin(cell.pose.rotationY);
  return [cell.pose.position.x + x * c + z * s, cell.pose.position.z - x * s + z * c];
}

/** Half extents of a guest footprint along the host's local axes. */
function localHalfExtents(cell: ShelfCellWorld, guest: Footprint): [number, number] {
  const local = footprintCorners({ ...guest, cx: cell.pose.position.x, cz: cell.pose.position.z }).map((p) => shelfHostLocal(cell.pose, p));
  return [Math.max(...local.map(([x]) => Math.abs(x))), Math.max(...local.map(([, z]) => Math.abs(z)))];
}

/** The host-local range a guest centre may take in `cell` (empty when the guest is wider or deeper than the cell). */
function centreRange(cell: ShelfCellWorld, guest: Footprint): { x: [number, number]; z: [number, number] } {
  const [rx, rz] = localHalfExtents(cell, guest);
  const overhang = cell.closedFront ? 0 : SURFACE_OVERHANG;
  return { x: [cell.x[0] + SHELF_SIDE_GAP + rx, cell.x[1] - SHELF_SIDE_GAP - rx], z: [cell.z[0] + rz, cell.z[1] + overhang - rz] };
}

const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(Math.max(v, lo), hi);

/**
 * The guest at its world centre clamped into `cell` and standing on the cell floor, or null when it does not fit there (too wide,
 * deep or tall). A guest already inside keeps its x/z exactly. The editor clamps a tapped or dragged guest with it (09s-5).
 */
export function seatShelfGuest(cell: ShelfCellWorld, guest: Footprint, height: number): { x: number; y: number; z: number } | null {
  const range = centreRange(cell, guest);
  if (range.x[0] > range.x[1] + EPS || range.z[0] > range.z[1] + EPS) return null;
  const [lx, lz] = shelfHostLocal(cell.pose, [guest.cx, guest.cz]);
  const inside = lx >= range.x[0] - EPS && lx <= range.x[1] + EPS && lz >= range.z[0] - EPS && lz <= range.z[1] + EPS;
  const [x, z] = inside ? [guest.cx, guest.cz] : hostWorld(cell, [clamp(lx, range.x), clamp(lz, range.z)]);
  if (!shelfFit(cell, { ...guest, cx: x, cz: z }, height).fits) return null;
  return { x, y: cell.floorY, z };
}

/**
 * §3.7: a spot for `guest` on `shelf` of `host`: the cell centre first, then the `SHELF_SPOT_STEP` grid (front row first, left to
 * right), avoiding the footprints in `avoid` (the siblings on that cell). Null when the cell is missing or nothing fits.
 */
export function shelfSpot(
  hostId: string,
  host: ShelfHost,
  shelf: PlacedItemShelf,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
  options: { rotationY?: number; avoid?: readonly Vec2[][] } = {},
): ShelfSpot | null {
  const cell = host.cells.find((c) => c.zone === shelf.zone && c.cell === shelf.cell);
  if (!cell || isRecessGuest(guestDims)) return null;
  const rotationY = options.rotationY ?? cell.pose.rotationY;
  const fp = (x: number, z: number): Footprint => ({ ...footprintOf({ ...guest, rotationY, position: { x, y: 0, z } }, guestDims, polygon), rotationY });
  const range = centreRange(cell, fp(0, 0));
  if (range.x[0] > range.x[1] + EPS || range.z[0] > range.z[1] + EPS) return null;
  const try_ = (lx: number, lz: number): ShelfSpot | null => {
    const [x, z] = hostWorld(cell, [lx, lz]);
    const f = fp(x, z);
    if (!shelfFit(cell, f, guestDims.height).fits) return null;
    const corners = footprintCorners(f);
    if (options.avoid?.some((other) => convexPolygonsOverlap(corners, other))) return null;
    return { hostId, shelf: { zone: cell.zone, cell: cell.cell }, position: { x, y: cell.floorY, z }, rotationY };
  };
  const centre = try_(clamp((cell.x[0] + cell.x[1]) / 2, range.x), clamp((cell.z[0] + cell.z[1]) / 2, range.z));
  if (centre) return centre;
  const steps = (r: [number, number]) => {
    const out: number[] = [];
    for (let v = r[0]; v <= r[1] + EPS; v += SHELF_SPOT_STEP) out.push(Math.min(v, r[1]));
    return out;
  };
  for (const lz of steps(range.z).reverse()) for (const lx of steps(range.x)) {
    const spot = try_(lx, lz);
    if (spot) return spot;
  }
  return null;
}

export interface ReseatContext {
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'raisedAreas'>>;
  products: ReadonlyMap<string, ProductDims>;
  templates: TemplateCatalog | null | undefined;
  /** Defaults to `SHELF_HOSTING_POLICY` (provisional, owner Q1/Q2/Q5). */
  policy?: ShelfHostingPolicy;
}

export interface ReseatResult {
  scene: SceneDocument;
  /** Guests put on another position or level of their host (`shelf` kept, changed, added or dropped). */
  moved: string[];
  /** The part of `moved` whose level changed (another shelf cell, or between a cell and the top): the ones worth a notice. */
  relevelled: string[];
  /** Guests that fit nowhere on their host and now stand on the floor in front of it (policy `noFit: 'floor'`). */
  toFloor: string[];
  /**
   * Guests that fit nowhere and were removed: policy `noFit: 'delete'`, or (provisional, owner Q2) `'floor'` when no floor spot in
   * front of the host within `SHELF_FLOOR_REACH` lies inside the room or the product may not stand on the floor.
   */
  removed: string[];
}

const samePlace = (a: PlacedItem, b: Pick<PlacedItem, 'position' | 'rotationY' | 'shelf'>) =>
  Math.abs(a.position.x - b.position.x) < EPS &&
  Math.abs(a.position.y - b.position.y) < EPS &&
  Math.abs(a.position.z - b.position.z) < EPS &&
  (a.shelf ? shelfCellKey(a.shelf) : '') === (b.shelf ? shelfCellKey(b.shelf) : '');

/**
 * CV3-09s §3.5: after a change to storage hosts (`before` → `after`, run poses already applied), every SURFACE guest of a storage
 * host that changed (a new object, or new in `after`) is re-seated:
 * 1. its `shelf` still exists and holds it → the cell floor, x/z clamped into the cell;
 * 2. else the hostable cell of the same host whose plan span contains the guest centre (else the nearest by x), floor nearest the
 *    guest's world y, that holds it;
 * 3. else the host top, when the host carries and its top holds it (drop `shelf`);
 * 4. else (policy `noFit`) the floor in front of the host (anchor FLOOR, no parent) or removed.
 * A top guest (no `shelf`) is re-levelled on the top first (step 3), then steps 2 and 4. Guests already in place are returned as the
 * same object, so the pass is idempotent and a no-op for unchanged hosts.
 */
export function reseatShelfGuests(before: SceneDocument, after: SceneDocument, ctx: ReseatContext): ReseatResult {
  const policy = ctx.policy ?? SHELF_HOSTING_POLICY;
  const polygon = ctx.room.floorPolygon;
  const previous = new Map(before.items.map((item) => [item.id, item]));
  const current = new Map(after.items.map((item) => [item.id, item]));
  const hosts = new Map<string, ShelfHost | null>();
  const shelfHostOf = (host: PlacedItem) => {
    if (!hosts.has(host.id)) hosts.set(host.id, storageShelfHost(host, ctx.templates, polygon, policy));
    return hosts.get(host.id)!;
  };
  const moved: string[] = [];
  const relevelled: string[] = [];
  const toFloor: string[] = [];
  const removed: string[] = [];
  const items: PlacedItem[] = [];
  for (const guest of after.items) {
    const host = guest.anchor === 'SURFACE' && guest.parentItemId ? current.get(guest.parentItemId) : undefined;
    const shelfHost = host && previous.get(host.id) !== host ? shelfHostOf(host) : null;
    const guestDims = shelfHost ? itemDims(guest, ctx.products) : undefined;
    const hostDims = host ? itemDims(host, ctx.products) : undefined;
    if (!host || !shelfHost || !guestDims || !hostDims) {
      items.push(guest);
      continue;
    }
    const fp = footprintOf(guest, guestDims, polygon);
    const recessed = isRecessGuest(guestDims);

    // Step 1: the same cell.
    if (guest.shelf && !recessed) {
      const cell = shelfHost.cells.find((c) => c.zone === guest.shelf!.zone && c.cell === guest.shelf!.cell);
      const seat = cell && seatShelfGuest(cell, fp, guestDims.height);
      if (seat) {
        push(guest, { position: seat, shelf: guest.shelf });
        continue;
      }
    }
    // A top guest: re-level on the top first (step 3 before step 2).
    const top = () => {
      if (guest.shelf && recessed) return null;
      if (!hostCarriesGuest(hostDims, guestDims)) return null;
      const probe = { ...guest, shelf: undefined };
      const atTop = itemSurfaceSupport(host, hostDims, probe, guestDims, polygon).supported ? probe : clampSurfaceGuest(host, hostDims, probe, guestDims, polygon);
      const support = itemSurfaceSupport(host, hostDims, atTop, guestDims, polygon);
      if (support.supported) return { ...atTop.position, y: guestBaseY(support.topY, guestDims, probe) };
      const spot = surfaceSpot(host, hostDims, probe, guestDims, polygon, guest.rotationY);
      return spot ? spot.position : null;
    };
    const cells = () => {
      if (recessed) return null;
      const [lx] = shelfHostLocal(shelfHost.cells[0]?.pose ?? { position: host.position, rotationY: 0 }, [fp.cx, fp.cz]);
      const dist = (c: ShelfCellWorld) => (lx < c.x[0] ? c.x[0] - lx : lx > c.x[1] ? lx - c.x[1] : 0);
      const nearest = Math.min(...shelfHost.cells.map(dist));
      const pool = shelfHost.cells.filter((c) => dist(c) <= nearest + EPS).sort((a, b) => Math.abs(a.floorY - guest.position.y) - Math.abs(b.floorY - guest.position.y));
      for (const cell of pool) {
        const seat = seatShelfGuest(cell, fp, guestDims.height);
        if (seat) return { position: seat, shelf: { zone: cell.zone, cell: cell.cell } };
      }
      return null;
    };
    if (!guest.shelf) {
      // A top guest that still stands within tolerance is left alone.
      const support = itemSurfaceSupport(host, hostDims, guest, guestDims, polygon);
      if (support.supported && Math.abs(guest.position.y - guestBaseY(support.topY, guestDims, guest)) <= SURFACE_BASE_TOLERANCE && !recessed) {
        items.push(guest);
        continue;
      }
      if (recessed) {
        items.push(guest); // A recessed guest's depth is the recess rules' business (CV2-09), never moved here.
        continue;
      }
      const t = top();
      if (t) push(guest, { position: t });
      else {
        const c = cells();
        if (c) push(guest, c);
        else noFit(guest, host, hostDims, guestDims);
      }
      continue;
    }
    const c = cells();
    if (c) {
      push(guest, c);
      continue;
    }
    const t = top();
    if (t) push(guest, { position: t });
    else noFit(guest, host, hostDims, guestDims);
  }
  return { scene: { ...after, items }, moved, relevelled, toFloor, removed };

  function push(guest: PlacedItem, to: { position: PlacedItem['position']; shelf?: PlacedItemShelf | undefined }) {
    if (samePlace(guest, { position: to.position, rotationY: guest.rotationY, shelf: to.shelf })) {
      items.push(guest);
      return;
    }
    const { shelf: _drop, ...rest } = guest;
    items.push({ ...rest, position: to.position, ...(to.shelf ? { shelf: to.shelf } : {}) });
    moved.push(guest.id);
    if ((guest.shelf ? shelfCellKey(guest.shelf) : '') !== (to.shelf ? shelfCellKey(to.shelf) : '')) relevelled.push(guest.id);
  }

  function noFit(guest: PlacedItem, host: PlacedItem, hostDims: ProductDims, guestDims: ProductDims) {
    if (policy.noFit === 'delete') {
      removed.push(guest.id);
      return;
    }
    const spot = floorSpot(guest, host, hostDims, guestDims);
    if (!spot) {
      removed.push(guest.id);
      return;
    }
    const { shelf: _shelf, parentItemId: _parent, ...rest } = guest;
    const { x, z } = spot;
    items.push({ ...rest, anchor: 'FLOOR', position: { x, y: ctx.room.raisedAreas ? floorElevationAt({ raisedAreas: ctx.room.raisedAreas }, x, z) : 0, z } });
    toFloor.push(guest.id);
  }

  /**
   * The floor in front of the host: the guest's x along the host first, just clear of the host's front; else (provisional, owner
   * Q2) the nearest spot of the `SHELF_SPOT_STEP` grid in front of the host (along its width, then further out up to
   * `SHELF_FLOOR_REACH`) whose footprint lies inside the room. Null when the product may not stand on the floor or none fits.
   */
  function floorSpot(guest: PlacedItem, host: PlacedItem, hostDims: ProductDims, guestDims: ProductDims): { x: number; z: number } | null {
    if (!(guestDims.allowedAnchors ?? [guestDims.anchorType]).includes('FLOOR')) return null;
    const theta = placedItemRotationY(host, polygon);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const dx = guest.position.x - host.position.x;
    const dz = guest.position.z - host.position.z;
    const w = hostDims.width / 2;
    const lx0 = clamp(dx * c - dz * s, [-w, w]);
    const fp = footprintOf(guest, guestDims, polygon);
    const half = Math.max(...footprintCorners({ ...fp, cx: 0, cz: 0 }).map(([x, z]) => Math.abs(x * s + z * c)));
    const front = hostDims.depth / 2 + SHELF_FLOOR_GAP + half;
    const along: number[] = [lx0];
    for (let k = 1; k * SHELF_SPOT_STEP <= 2 * w + EPS; k++)
      for (const v of [lx0 - k * SHELF_SPOT_STEP, lx0 + k * SHELF_SPOT_STEP]) if (v >= -w - EPS && v <= w + EPS) along.push(v);
    for (let k = 0; k * SHELF_SPOT_STEP <= SHELF_FLOOR_REACH + EPS; k++) {
      const lz = front + k * SHELF_SPOT_STEP;
      for (const lx of along) {
        const x = host.position.x + lx * c + lz * s;
        const z = host.position.z - lx * s + lz * c;
        if (footprintInsidePolygon(footprintCorners({ ...fp, cx: x, cz: z }), polygon)) return { x, z };
      }
    }
    return null;
  }
}
