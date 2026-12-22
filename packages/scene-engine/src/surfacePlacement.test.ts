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
  guestBaseY,
  surfaceRayHit,
  surfaceSpot,
} from './surfacePlacement';
import { placedItemRotationY } from './geometry';
import { recessGuestBase } from './recessPlacement';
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

describe('whole-host body hit (CV2-12c)', () => {
  // A TV unit: 2 m wide, 0.5 m deep, 0.6 m high, standing at (4, 0, 4) facing +z.
  const unit: PlacedItem = { ...host, id: 'unit', rotationY: 0, position: { x: 4, y: 0, z: 4 } };
  const ud: ProductDims = { ...hd, width: 2, depth: 0.5, height: 0.6 };
  const tv: ProductDims = { ...gd, width: 0.9, depth: 0.3, height: 0.55 };
  const spots = [surfaceSpot(unit, ud, guest, tv, room.floorPolygon)!];
  const dims = new Map([[ud.productId, ud]]);
  const hit = (origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number }, body = true) =>
    surfaceRayHit(origin, direction, spots, [unit], dims, room.floorPolygon, { body });

  it('a ray into the front of the unit selects it and previews at its spot', () => {
    const front = hit({ x: 4.3, y: 0.3, z: 7 }, { x: 0, y: 0, z: -1 });
    expect(front?.host.id).toBe('unit');
    expect(front?.body).toBe(true);
    expect(front?.position).toEqual(spots[0]!.position);
    expect(front?.distance).toBeCloseTo(7 - 4.25, 9);
  });

  it('a slanted ray through the side or the front face also hits; a miss above, beside or behind does not', () => {
    expect(hit({ x: 7, y: 0.4, z: 4 }, { x: -1, y: 0, z: 0 })?.host.id).toBe('unit');
    expect(hit({ x: 4, y: 1.5, z: 7 }, { x: 0, y: -0.4, z: -1 })?.host.id).toBe('unit');
    expect(hit({ x: 4, y: 0.9, z: 7 }, { x: 0, y: 0, z: -1 })).toBeNull(); // passes over the unit
    expect(hit({ x: 6.5, y: 0.3, z: 7 }, { x: 0, y: 0, z: -1 })).toBeNull(); // beside it
    expect(hit({ x: 4, y: 0.3, z: 7 }, { x: 0, y: 0, z: 1 })).toBeNull(); // pointing away
  });

  it('a hit on the top still gives the exact top point, and without body nothing changes', () => {
    const top = hit({ x: 4.5, y: 4, z: 4.1 }, { x: 0, y: -1, z: 0 });
    expect(top?.body).toBeUndefined();
    expect(top?.position.x).toBeCloseTo(4.5, 9);
    expect(top?.position.y).toBe(spots[0]!.position.y);
    expect(hit({ x: 4.3, y: 0.3, z: 7 }, { x: 0, y: 0, z: -1 }, false)).toBeNull();
  });

  it('the nearest host wins when a unit stands in front of another', () => {
    const behind: PlacedItem = { ...unit, id: 'behind', position: { x: 4, y: 0, z: 2 } };
    const both = [...spots, surfaceSpot(behind, ud, guest, tv, room.floorPolygon)!];
    const result = surfaceRayHit({ x: 4, y: 0.3, z: 7 }, { x: 0, y: 0, z: -1 }, both, [unit, behind], dims, room.floorPolygon, { body: true });
    expect(result?.host.id).toBe('unit');
  });
});

describe('recessed guests share the spot, clamp and base policy (CV2-09a2)', () => {
  const recessed: ProductDims = { ...gd, width: 0.6, depth: 0.4, height: 0.25, resolvedRecessDepth: 0.2, recessEligible: true };
  const root: ProductDims = { ...hd, width: 2, depth: 0.6, height: 0.9 };
  const flat = { ...host, rotationY: 0 };
  const sink = { ...guest, rotationY: 0, productId: 'guest-p' };
  it('a plain guest rests on the top (guestBaseY), a recessed one depth below it (recessGuestBase)', () => {
    expect(guestBaseY(0.9, gd, guest)).toBe(0.9);
    expect(recessGuestBase(0.9, 0.2)).toBeCloseTo(0.7, 12);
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
