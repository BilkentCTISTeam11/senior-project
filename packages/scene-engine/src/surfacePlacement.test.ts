import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type PlacedItem,
} from '@keyif/scene-schema';
import {
  carryGuests,
  clampSurfaceGuest,
  itemSurfaceSupport,
  surfaceGuestBase,
  surfaceRayHit,
  surfaceSpot,
} from './surfacePlacement';
import { placedItemRotationY } from './geometry';
import type { ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 4,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const host: PlacedItem = {
  id: 'host',
  productId: 'host-p',
  anchor: 'FLOOR',
  variantId: null,
  assetVersion: 1,
  rotationY: 0.6,
  position: { x: 3, y: 0.3, z: 3 },
  origin: 'MANUAL',
};
const guest: PlacedItem = {
  ...host,
  id: 'guest',
  productId: 'guest-p',
  anchor: 'SURFACE',
  parentItemId: 'host',
  rotationY: 0.6,
  position: { x: 3, y: 1.3, z: 3 },
};
const hd: ProductDims = {
  productId: 'host-p',
  width: 2,
  depth: 2,
  height: 1,
  anchorType: 'FLOOR',
  carriesItems: true,
};
const gd: ProductDims = {
  productId: 'guest-p',
  width: 0.2,
  depth: 0.2,
  height: 0.4,
  anchorType: 'SURFACE',
};
describe('surface editor geometry', () => {
  it('wraps support with actual wall orientation on all four normals and bounds fallback', () => {
    for (let wallIndex = 0; wallIndex < 4; wallIndex++) {
      const shelf: PlacedItem = { ...host, anchor: 'WALL', wallIndex, rotationY: 17 };
      const spot = surfaceSpot(shelf, hd, guest, gd, room.floorPolygon)!;
      expect(spot.rotationY).toBe(placedItemRotationY(shelf, room.floorPolygon));
      expect(spot.position.y).toBe(1.3);
      expect(
        itemSurfaceSupport(shelf, hd, { ...guest, position: spot.position }, gd, room.floorPolygon),
      ).toMatchObject({ supported: true, source: 'bounds' });
    }
  });
  it('chooses the first supported cell when centre covers a hole; empty maps have no spots', () => {
    const dims = {
      ...hd,
      heightMap: {
        n: 3,
        min: [0.8, 0.8, 0.8, 0.8, null, 0.8, 0.8, 0.8, 0.8],
        max: [0.9, 0.9, 0.9, 0.9, null, 0.9, 0.9, 0.9, 0.9],
      },
    };
    const spot = surfaceSpot({ ...host, rotationY: 0 }, dims, guest, gd, room.floorPolygon)!;
    expect(spot.position.x).toBeCloseTo(3 - 2 / 3);
    expect(spot.position.z).toBeCloseTo(3 - 2 / 3);
    expect(spot.position.y).toBeCloseTo(1.2);
    expect(
      surfaceSpot(
        host,
        { ...hd, heightMap: { n: 1, min: [null], max: [null] } },
        guest,
        gd,
        room.floorPolygon,
      ),
    ).toBeNull();
  });
  it('clamps a rotated guest using shared footprint axes then queries support', () => {
    const clamped = clampSurfaceGuest(
      host,
      hd,
      { ...guest, position: { x: 5, y: 0, z: 5 } },
      gd,
      room.floorPolygon,
    );
    expect(itemSurfaceSupport(host, hd, clamped, gd, room.floorPolygon).supported).toBe(true);
  });
  it('carries rigid positions, height and angle without mutating input', () => {
    const before = { ...host, rotationY: 0 };
    const child = { ...guest, position: { x: 3.4, y: 1.3, z: 3 }, rotationY: 0.2 };
    const after = { ...before, rotationY: Math.PI / 2, position: { x: 4, y: 0.5, z: 4 } };
    const unrelated = { ...child, id: 'other', parentItemId: 'other-host' };
    const result = carryGuests(
      { ...emptyScene('room'), items: [before, child, unrelated] },
      { ...emptyScene('room'), items: [after, child, unrelated] },
      room,
    ).items;
    expect(result[1]!.position.x).toBeCloseTo(4);
    expect(result[1]!.position.z).toBeCloseTo(3.6);
    expect(result[1]!.position.y).toBeCloseTo(1.5);
    expect(result[1]!.rotationY).toBeCloseTo(0.2 + Math.PI / 2);
    expect(result[2]).toBe(unrelated);
    expect(child.position.x).toBe(3.4);
  });
  it('selects the nearest cached top-plane hit inside a host, rejects parallel/backward/outside rays', () => {
    const high = { ...host, id: 'high', position: { ...host.position, y: 2 } };
    const spots = [
      surfaceSpot(host, hd, guest, gd, room.floorPolygon)!,
      surfaceSpot(high, hd, guest, gd, room.floorPolygon)!,
    ];
    const dims = new Map([[hd.productId, hd]]);
    const hit = (x: number, dy: number) =>
      surfaceRayHit(
        { x, y: 4, z: 3 },
        { x: 0, y: dy, z: 0 },
        spots,
        [host, high],
        dims,
        room.floorPolygon,
      );
    expect(hit(3, -1)?.host.id).toBe('high');
    expect(hit(7, -1)).toBeNull();
    expect(hit(3, 0)).toBeNull();
    expect(hit(3, 1)).toBeNull();
  });
});

describe('recessed guests share the spot, clamp and base policy (CV2-09a2)', () => {
  const recessed: ProductDims = { ...gd, width: 0.6, depth: 0.4, height: 0.25, resolvedRecessDepth: 0.2, recessEligible: true };
  const root: ProductDims = { ...hd, width: 2, depth: 0.6, height: 0.9 };
  const flat = { ...host, rotationY: 0 };
  const sink = { ...guest, rotationY: 0, productId: 'guest-p' };
  it('surfaceGuestBase rests on the top, or depth below it', () => {
    expect(surfaceGuestBase(0.9)).toBe(0.9);
    expect(surfaceGuestBase(0.9, 0.2)).toBeCloseTo(0.7, 12);
  });
  it('a spot for a recessed guest sits at the derived base, never on the top', () => {
    const spot = surfaceSpot(flat, root, sink, recessed, room.floorPolygon);
    expect(spot).toMatchObject({ hostId: 'host', position: { x: 3, z: 3 } });
    expect(spot!.position.y).toBeCloseTo(0.3 + 0.9 - 0.2, 12);
    // The same guest as an ordinary one still rests on the top.
    expect(surfaceSpot(flat, root, sink, { ...recessed, resolvedRecessDepth: 0, recessEligible: false }, room.floorPolygon)!.position.y).toBeCloseTo(1.2, 12);
  });
  it('finds no spot when the 3 cm margin cannot be kept on any cell', () => {
    // A 0.6 m deep root cannot hold a 0.4 m deep guest turned 90 degrees (0.6 m reach, 3 cm margin each side).
    expect(surfaceSpot(flat, root, sink, recessed, room.floorPolygon, Math.PI / 2)).toBeNull();
    expect(surfaceSpot(flat, root, sink, recessed, room.floorPolygon)).not.toBeNull();
  });
  it('clamps to a 3 cm margin (no overhang) instead of the ordinary 2 cm overhang', () => {
    const far = { ...sink, position: { x: 9, y: 0, z: 3 } };
    const recessedClamp = clampSurfaceGuest(flat, root, far, recessed, room.floorPolygon);
    expect(recessedClamp.position.x).toBeCloseTo(3 + 1 - 0.03 - 0.3, 12);
    const ordinaryClamp = clampSurfaceGuest(flat, root, far, { ...recessed, resolvedRecessDepth: 0, recessEligible: false }, room.floorPolygon);
    expect(ordinaryClamp.position.x).toBeCloseTo(3 + 1 + 0.02 - 0.3, 12);
    const spot = surfaceSpot(flat, root, recessedClamp, recessed, room.floorPolygon);
    expect(spot).not.toBeNull();
  });
});
