import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY } from './geometry';
import { isRecessGuest, recessGeometry, RECESS_MARGIN } from './recessPlacement';
import { SURFACE_OVERHANG, surfaceSupport, type SurfaceSupport } from './surfaceSupport';
import type { ProductDims } from './validation';
import { footprintOf } from './validation';

/** Single base-height policy: the guest rests on the top, or `depth` below it for a recessed guest (CV2-09a2). */
export function surfaceGuestBase(topY: number, depth = 0): number {
  return topY - depth;
}

export function itemSurfaceSupport(
  host: PlacedItem,
  hostDims: ProductDims,
  guest: PlacedItem,
  guestDims: ProductDims,
  polygon: readonly Vec2[],
): SurfaceSupport {
  return surfaceSupport(
    footprintOf(host, hostDims, polygon),
    host.position.y,
    hostDims.height,
    hostDims.heightMap,
    footprintOf(guest, guestDims, polygon),
  );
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
      ? { hostId: host.id, position: { x, y: surfaceGuestBase(result.topY), z }, rotationY }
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
  const dx = guest.position.x - host.position.x,
    dz = guest.position.z - host.position.z;
  const local = footprintCorners({ ...footprintOf(guest, guestDims, polygon), cx: 0, cz: 0 }).map(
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
      x: host.position.x + x * c + z * s,
      z: host.position.z - x * s + z * c,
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

/** Ray vs cached top planes; point containment is cheap, support is checked only for nearest host. */
export function surfaceRayHit(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  spots: readonly SurfaceSpot[],
  items: readonly PlacedItem[],
  products: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
) {
  if (Math.abs(direction.y) < 1e-9) return null;
  let nearest: { host: PlacedItem; position: PlacedItem['position']; distance: number } | null =
    null;
  for (const spot of spots) {
    const host = items.find((i) => i.id === spot.hostId),
      dims = host && products.get(host.productId);
    if (!host || !dims) continue;
    const t = (spot.position.y - origin.y) / direction.y;
    if (t < 0 || (nearest && t >= nearest.distance)) continue;
    const x = origin.x + t * direction.x,
      z = origin.z + t * direction.z;
    if (!surfaceContainsPoint(host, dims, { x, z }, polygon)) continue;
    nearest = { host, position: { x, y: spot.position.y, z }, distance: t };
  }
  return nearest;
}
