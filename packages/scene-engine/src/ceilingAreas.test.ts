import { describe, expect, it } from 'vitest';
import { type CeilingFrame, type RoomDocument } from '@keyif/scene-schema';
import { ceilingElevationAt, ceilingFrameOpenPolygon, validateCeilingAreas } from './ceilingAreas';
import { MIN_HEADROOM, HEADROOM_EPSILON } from './index';
import { extrudeRoom } from './extrude';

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
  raisedAreas: [],
  ceilingAreas: [{ id: 'soffit', x: 11, z: 21, width: 1, depth: 1, elevation: 0.4 }],
};

describe('dropped ceiling areas (§15)', () => {
  it('accepts a non-origin rectangle and counts its footprint as dropped', () => {
    expect(validateCeilingAreas(room)).toEqual([]);
    expect(ceilingElevationAt(room, 11, 21.5)).toBeCloseTo(2.3, 6);
    expect(ceilingElevationAt(room, 12, 22)).toBeCloseTo(2.3, 6);
    expect(ceilingElevationAt(room, 10.99, 21.5)).toBe(2.7);
    expect(
      ceilingElevationAt(
        { ceilingHeight: 2.7, ceilingAreas: [], floorPolygon: room.floorPolygon },
        11,
        21.5,
      ),
    ).toBe(2.7);
  });

  it('rejects areas partly outside the room, a second area, low or high drops, and insufficient headroom', () => {
    expect(
      validateCeilingAreas({ ...room, ceilingAreas: [{ ...room.ceilingAreas[0]!, x: 13.5 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_AREA_OUTSIDE' }));
    expect(
      validateCeilingAreas({
        ...room,
        ceilingAreas: [room.ceilingAreas[0]!, { ...room.ceilingAreas[0]!, id: 'second' }],
      }, { ceilingMax: 1 }),
    ).toContainEqual(expect.objectContaining({ code: 'TOO_MANY_CEILING_AREAS' }));
    expect(
      validateCeilingAreas({
        ...room,
        ceilingAreas: [{ ...room.ceilingAreas[0]!, elevation: 0.01 }],
      }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_ELEVATION_RANGE' }));
    expect(
      validateCeilingAreas({
        ...room,
        ceilingAreas: [{ ...room.ceilingAreas[0]!, elevation: 1.01 }],
      }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_ELEVATION_RANGE' }));
    expect(
      validateCeilingAreas({ ...room, ceilingAreas: [{ ...room.ceilingAreas[0]!, elevation: 1 }] }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_HEADROOM' }));
    expect(
      validateCeilingAreas({
        ...room,
        ceilingAreas: [{ ...room.ceilingAreas[0]!, elevation: 0.9 }],
      }),
    ).toEqual([]);
  });

  it('uses the shared exact headroom boundary for a drop, overlapping platform and frame', () => {
    expect(MIN_HEADROOM).toBe(1.8);
    expect(HEADROOM_EPSILON).toBe(1e-9);
    const ceilingAreas = [{ ...room.ceilingAreas[0]!, elevation: 1 }];
    expect(validateCeilingAreas({ ...room, ceilingHeight: 2.8, ceilingAreas })).toEqual([]);
    expect(validateCeilingAreas({ ...room, ceilingHeight: 2.799, ceilingAreas })).toContainEqual(expect.objectContaining({ code: 'CEILING_HEADROOM' }));
    const overlapping = { ...room, ceilingHeight: 2.6,
      ceilingAreas: [{ ...room.ceilingAreas[0]!, elevation: 0.2 }],
      raisedAreas: [{ ...room.ceilingAreas[0]!, id: 'floor', elevation: 0.6 }] };
    expect(validateCeilingAreas(overlapping)).toEqual([]);
    expect(validateCeilingAreas({ ...overlapping, ceilingHeight: 2.599 })).toContainEqual(expect.objectContaining({ code: 'CEILING_FLOOR_HEADROOM_CONFLICT' }));
    const framed = { ...room, ceilingHeight: 2.8, ceilingAreas: [], ceilingFrame: { width: 0.3, elevation: 1 } };
    expect(validateCeilingAreas(framed)).toEqual([]);
    expect(validateCeilingAreas({ ...framed, ceilingHeight: 2.799 })).toContainEqual(expect.objectContaining({ code: 'CEILING_FRAME_HEADROOM' }));
  });

  it('is independent of any raised floor area that does not overlap it', () => {
    const withFloor: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'platform', x: 12, z: 21, width: 1, depth: 1, elevation: 0.15 }],
    };
    // The soffit (x 11-12, z 21-22) and the platform (x 12-13, z 21-22) touch only at the edge —
    // not an overlap, so no combined check fires.
    expect(validateCeilingAreas(withFloor)).toEqual([]);
  });

  it('flags a raised floor and dropped ceiling that overlap with too little combined headroom', () => {
    const overlapping: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'platform', x: 10.5, z: 20.5, width: 1, depth: 1, elevation: 0.5 }],
      ceilingAreas: [{ id: 'soffit', x: 10.5, z: 20.5, width: 1, depth: 1, elevation: 0.5 }],
    };
    // 2.7 - 0.5 - 0.5 = 1.7 m < 1.8 m required.
    expect(validateCeilingAreas(overlapping)).toContainEqual(
      expect.objectContaining({ code: 'CEILING_FLOOR_HEADROOM_CONFLICT' }),
    );
  });

  it('accepts an overlapping raised floor and dropped ceiling when the combined headroom is enough', () => {
    const overlapping: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'platform', x: 10.5, z: 20.5, width: 1, depth: 1, elevation: 0.2 }],
      ceilingAreas: [{ id: 'soffit', x: 10.5, z: 20.5, width: 1, depth: 1, elevation: 0.2 }],
    };
    // 2.7 - 0.2 - 0.2 = 2.3 m ≥ 1.8 m required.
    expect(validateCeilingAreas(overlapping)).toEqual([]);
  });
});

describe('whole-room ceiling frame (§15 follow-up, redesign)', () => {
  const frame: CeilingFrame = { width: 0.3, elevation: 0.4 };
  const framedRoom: RoomDocument = { ...room, ceilingAreas: [], ceilingFrame: frame };

  it('insets the room polygon by the frame width, following its own shape', () => {
    expect(ceilingFrameOpenPolygon(room.floorPolygon, frame)).toEqual([
      [10.3, 20.3],
      [13.7, 20.3],
      [13.7, 22.7],
      [10.3, 22.7],
    ]);
  });

  it('rejects a frame whose border leaves no positive opening', () => {
    const tooWide: CeilingFrame = { width: 3, elevation: 0.4 }; // room is only 4 x 3 m
    expect(ceilingFrameOpenPolygon(room.floorPolygon, tooWide)).toBeNull();
    expect(validateCeilingAreas({ ...room, ceilingFrame: tooWide })).toContainEqual(
      expect.objectContaining({ code: 'CEILING_FRAME_TOO_WIDE' }),
    );
  });

  it('rejects an out-of-range elevation or insufficient headroom for the frame', () => {
    expect(
      validateCeilingAreas({ ...room, ceilingFrame: { width: 0.3, elevation: 0.01 } }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_FRAME_ELEVATION_RANGE' }));
    expect(
      validateCeilingAreas({ ...room, ceilingFrame: { width: 0.3, elevation: 1 } }),
    ).toContainEqual(expect.objectContaining({ code: 'CEILING_FRAME_HEADROOM' }));
    expect(validateCeilingAreas(framedRoom)).toEqual([]);
  });

  it("keeps the frame's open centre at the full ceiling height and only the border dropped", () => {
    expect(ceilingElevationAt(framedRoom, 12, 21.5)).toBe(2.7); // dead centre: open
    expect(ceilingElevationAt(framedRoom, 10.1, 21.5)).toBeCloseTo(2.3, 6); // against a wall
    expect(ceilingElevationAt(framedRoom, 13.9, 21.5)).toBeCloseTo(2.3, 6); // against a wall
    expect(ceilingElevationAt({ ...room, ceilingFrame: undefined }, 10.1, 21.5)).toBe(2.7); // no frame at all
  });

  it('follows an L-shaped room, not just a rectangle', () => {
    const lRoom: RoomDocument = {
      ...room,
      floorPolygon: [
        [0, 0],
        [6, 0],
        [6, 3],
        [3, 3],
        [3, 5],
        [0, 5],
      ],
      ceilingAreas: [],
      ceilingFrame: { width: 0.5, elevation: 0.3 },
    };
    expect(ceilingElevationAt(lRoom, 4.5, 1)).toBe(2.7); // deep inside the lower arm: open
    expect(ceilingElevationAt(lRoom, 0.1, 1)).toBeCloseTo(2.4, 6); // against the left wall: dropped
    expect(ceilingElevationAt(lRoom, 5.9, 1)).toBeCloseTo(2.4, 6); // against the right wall: dropped
  });

  it('emits one top quad per wall, the open centre’s own risers, and an outer lip riser per wall', () => {
    const geometry = extrudeRoom(framedRoom);
    expect(geometry.ceilingFrameTops).toHaveLength(4); // one per wall of the rectangle room
    // 4 inner (the open centre's own rim) + 4 outer (a thin decorative lip just inside each wall,
    // per the second redesign: the border must read as clearly solid, not a bare suspended strip).
    expect(geometry.ceilingFrameRisers).toHaveLength(8);
    expect(geometry.droppedCeilingTops).toEqual([]); // no positioned ceilingAreas here
    expect(extrudeRoom(room).ceilingFrameTops).toEqual([]); // no frame at all
  });

  it('winds both the inner and outer lip risers to face inward, toward the room', () => {
    const geometry = extrudeRoom(framedRoom);
    const open = ceilingFrameOpenPolygon(room.floorPolygon, frame)!;
    const cx = open.reduce((sum, [x]) => sum + x, 0) / open.length;
    const cz = open.reduce((sum, [, z]) => sum + z, 0) / open.length;
    for (const riser of geometry.ceilingFrameRisers) {
      const [x0, , z0] = riser.positions;
      const toCentre = [cx - x0!, cz - z0!];
      const dot = toCentre[0]! * riser.normals[0]! + toCentre[1]! * riser.normals[2]!;
      expect(dot).toBeGreaterThan(0);
    }
  });

  it("insets the outer lip riser from the wall line, so it never coincides with the wall's own face", () => {
    const geometry = extrudeRoom(framedRoom);
    // Distinguish the 4 lip risers (hugging the wall, near x/z 10/14/20/23) from the 4 inner risers
    // (hugging the open centre, near x/z 10.3/13.7/20.3/22.7 for this room's frame).
    const nearWall = (n: number) =>
      [10, 14, 20, 23].some((wall) => Math.abs(n - wall) < 0.05);
    const lipRisers = geometry.ceilingFrameRisers.filter((riser) => {
      const coords = [...riser.positions].filter((_, i) => i % 3 !== 1); // drop the y component
      return coords.some(nearWall);
    });
    expect(lipRisers).toHaveLength(4);
    for (const riser of lipRisers) {
      const xs = [...riser.positions].filter((_, i) => i % 3 === 0);
      const zs = [...riser.positions].filter((_, i) => i % 3 === 2);
      for (const x of xs) expect(Math.abs(x - 10) < 1e-6 || Math.abs(x - 14) < 1e-6).toBe(false);
      for (const z of zs) expect(Math.abs(z - 20) < 1e-6 || Math.abs(z - 23) < 1e-6).toBe(false);
    }
  });

  it('drops the frame band flat, from the dropped height up to the full ceiling height', () => {
    const geometry = extrudeRoom(framedRoom);
    for (const top of geometry.ceilingFrameTops) {
      for (const y of [...top.positions].filter((_, i) => i % 3 === 1)) {
        expect(y).toBeCloseTo(2.3, 6); // 2.7 - 0.4
      }
    }
    for (const riser of geometry.ceilingFrameRisers) {
      const ys = [...riser.positions].filter((_, i) => i % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(2.3, 6);
      expect(Math.max(...ys)).toBeCloseTo(2.7, 6);
    }
  });
});

describe('dropped ceiling geometry (extrudeRoom, §15)', () => {
  it('emits a dropped top and only exposed risers when the rectangle meets room walls', () => {
    const interior = extrudeRoom(room);
    expect(interior.droppedCeilingTops).toHaveLength(1);
    expect(interior.droppedCeilingRisers).toHaveLength(4);
    // 2.7 - 0.4 = 2.3 m local ceiling height, flat across the whole dropped top.
    for (const y of [...interior.droppedCeilingTops[0]!.positions].filter((_, i) => i % 3 === 1)) {
      expect(y).toBeCloseTo(2.3);
    }
    const flush: RoomDocument = {
      ...room,
      ceilingAreas: [{ ...room.ceilingAreas[0]!, x: 10, z: 20 }],
    };
    const geometry = extrudeRoom(flush);
    expect(geometry.droppedCeilingTops).toHaveLength(1);
    expect(geometry.droppedCeilingRisers).toHaveLength(2); // wall 0 and wall 3 need no riser
    expect(extrudeRoom({ ...room, ceilingAreas: [] }).droppedCeilingRisers).toEqual([]);
  });

  it("winds every riser's triangle to face its own declared (outward) normal", () => {
    const riser = extrudeRoom(room).droppedCeilingRisers[0]!;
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
  });

  it('spans each riser from the dropped height up to the full ceiling height, not from the floor', () => {
    for (const riser of extrudeRoom(room).droppedCeilingRisers) {
      const ys = [...riser.positions].filter((_, i) => i % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(2.3, 6); // ceilingHeight − elevation
      expect(Math.max(...ys)).toBeCloseTo(2.7, 6); // ceilingHeight
    }
  });
});
