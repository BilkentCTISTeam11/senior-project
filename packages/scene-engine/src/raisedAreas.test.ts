import { describe, expect, it } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import { floorElevationAt, footprintTouchesBothLevels, validateRaisedAreas } from './raisedAreas';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [10, 20],
    [14, 20],
    [14, 23],
    [10, 23],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [{ id: 'step', x: 11, z: 21, width: 1, depth: 1, elevation: 0.4 }],
  ceilingAreas: [],
};

describe('raised floor areas', () => {
  it('accepts a non-origin rectangle and counts its boundary as raised', () => {
    expect(validateRaisedAreas(room)).toEqual([]);
    expect(floorElevationAt(room, 11, 21.5)).toBe(0.4);
    expect(floorElevationAt(room, 12, 22)).toBe(0.4);
    expect(floorElevationAt(room, 10.99, 21.5)).toBe(0);
    expect(floorElevationAt({ raisedAreas: [] }, 11, 21.5)).toBe(0);
  });

  it('rejects areas partly outside the room, a second area, low or high steps, and insufficient headroom', () => {
    expect(
      validateRaisedAreas({ ...room, raisedAreas: [{ ...room.raisedAreas[0]!, x: 13.5 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'RAISED_AREA_OUTSIDE' }));
    expect(
      validateRaisedAreas({
        ...room,
        raisedAreas: [room.raisedAreas[0]!, { ...room.raisedAreas[0]!, id: 'second' }],
      }, { raisedMax: 1 }),
    ).toContainEqual(expect.objectContaining({ code: 'TOO_MANY_RAISED_AREAS' }));
    expect(
      validateRaisedAreas({ ...room, raisedAreas: [{ ...room.raisedAreas[0]!, elevation: 0.01 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'RAISED_ELEVATION_RANGE' }));
    expect(
      validateRaisedAreas({ ...room, raisedAreas: [{ ...room.raisedAreas[0]!, elevation: 1.01 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'RAISED_ELEVATION_RANGE' }));
    expect(
      validateRaisedAreas({ ...room, raisedAreas: [{ ...room.raisedAreas[0]!, elevation: 1 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'RAISED_HEADROOM' }));
    expect(
      validateRaisedAreas({ ...room, raisedAreas: [{ ...room.raisedAreas[0]!, elevation: 0.9 }] }),
    ).toEqual([]);
  });

  it('accepts the exact 1.8 m headroom limit despite decimal subtraction, but rejects 1.7 m', () => {
    const raisedAreas = [{ ...room.raisedAreas[0]!, elevation: 1 }];
    expect(validateRaisedAreas({ ...room, ceilingHeight: 2.8, raisedAreas })).toEqual([]);
    expect(validateRaisedAreas({ ...room, ceilingHeight: 2.7, raisedAreas })).toContainEqual(expect.objectContaining({ code: 'RAISED_HEADROOM' }));
    expect(validateRaisedAreas({ ...room, ceilingHeight: 2.5, raisedAreas: [{ ...raisedAreas[0]!, elevation: 0.8 }] })).toContainEqual(expect.objectContaining({ code: 'RAISED_HEADROOM' }));
  });

  it('detects footprints on both levels but lets furniture sit flush against the step', () => {
    const fp = (cx: number, cz = 21.5, width = 0.4) => ({
      cx,
      cz,
      width,
      depth: 0.4,
      rotationY: 0,
    });
    expect(footprintTouchesBothLevels(room, fp(11))).toBe(true); // centred on the edge
    expect(footprintTouchesBothLevels(room, fp(10.81))).toBe(true); // 1 cm over the edge
    expect(footprintTouchesBothLevels(room, fp(10.8))).toBe(false); // flush from the base side
    expect(footprintTouchesBothLevels(room, fp(11.2))).toBe(false); // flush from the raised side
    expect(footprintTouchesBothLevels(room, fp(11.5))).toBe(false); // wholly raised
    expect(footprintTouchesBothLevels(room, fp(10.5))).toBe(false); // wholly on the base
    // Rotated 45°: a diagonal corner poking over the edge is still a straddle.
    expect(
      footprintTouchesBothLevels(room, {
        cx: 10.8,
        cz: 21.5,
        width: 0.4,
        depth: 0.4,
        rotationY: Math.PI / 4,
      }),
    ).toBe(true);
  });

  it('emits a raised top and only exposed risers when the rectangle meets room walls', () => {
    const interior = extrudeRoom(room);
    expect(interior.raisedTops).toHaveLength(1);
    expect(interior.raisedRisers).toHaveLength(4);
    for (const y of [...interior.raisedTops[0]!.positions].filter((_, i) => i % 3 === 1)) {
      expect(y).toBeCloseTo(0.4);
    }
    const flush: RoomDocument = {
      ...room,
      raisedAreas: [{ ...room.raisedAreas[0]!, x: 10, z: 20 }],
    };
    const geometry = extrudeRoom(flush);
    expect(geometry.raisedTops).toHaveLength(1);
    expect(geometry.raisedRisers).toHaveLength(2); // wall 0 and wall 3 need no riser
    const partlyFlush: RoomDocument = {
      ...flush,
      floorPolygon: [
        [10, 20],
        [11, 20],
        [11, 19],
        [14, 19],
        [14, 23],
        [10, 23],
      ],
      raisedAreas: [{ ...flush.raisedAreas[0]!, width: 2 }],
    };
    expect(validateRaisedAreas(partlyFlush)).toEqual([]);
    expect(extrudeRoom(partlyFlush).raisedRisers).toHaveLength(3);
    const riser = interior.raisedRisers[0]!;
    const [x0, y0, z0, x1, y1, z1, x2, y2, z2] = riser.positions;
    const edgeA = [x2! - x0!, y2! - y0!, z2! - z0!];
    const edgeB = [x1! - x0!, y1! - y0!, z1! - z0!];
    const cross = [
      edgeA[1]! * edgeB[2]! - edgeA[2]! * edgeB[1]!,
      edgeA[2]! * edgeB[0]! - edgeA[0]! * edgeB[2]!,
      edgeA[0]! * edgeB[1]! - edgeA[1]! * edgeB[0]!,
    ];
    expect(
      cross[0]! * riser.normals[0]! + cross[1]! * riser.normals[1]! + cross[2]! * riser.normals[2]!,
    ).toBeGreaterThan(0);
    expect(extrudeRoom({ ...room, raisedAreas: [] }).raisedRisers).toEqual([]);
  });

  it('maps every riser to (metres along its edge, metres of height), so floor textures keep their scale', () => {
    const partlyFlush: RoomDocument = {
      ...room,
      floorPolygon: [
        [10, 20],
        [11, 20],
        [11, 19],
        [14, 19],
        [14, 23],
        [10, 23],
      ],
      raisedAreas: [{ ...room.raisedAreas[0]!, x: 10, z: 20, width: 2 }],
    };
    for (const scene of [room, partlyFlush]) {
      const risers = extrudeRoom(scene).raisedRisers;
      expect(risers.length).toBeGreaterThan(0);
      for (const riser of risers) {
        const u = [...riser.uvs].filter((_, i) => i % 2 === 0);
        const v = [...riser.uvs].filter((_, i) => i % 2 === 1);
        const [x0, , z0, x1, , z1] = riser.positions;
        expect(Math.min(...u)).toBeGreaterThanOrEqual(0);
        expect(Math.max(...u) - Math.min(...u)).toBeCloseTo(Math.hypot(x1! - x0!, z1! - z0!));
        expect(Math.min(...v)).toBe(0);
        expect(Math.max(...v)).toBeCloseTo(scene.raisedAreas[0]!.elevation);
      }
    }
  });
});
