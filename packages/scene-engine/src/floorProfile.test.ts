import { describe, expect, it } from 'vitest';
import { type RaisedArea, type RoomDocument, type RoomStructure, rectangularRoomPolygon } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import {
  type FloorProfile,
  floorProfileAlong,
  raisedRiserSegments,
  stepEdges,
  structureFaceFloorProfile,
  wallFloorProfile,
} from './floorProfile';

// x: 0..4, z: 0..3. Wall 0 along z = 0 (+x), wall 1 along x = 4, wall 2 along z = 3, wall 3 along x = 0.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const area = (patch: Partial<RaisedArea>): RaisedArea => ({
  id: 'p',
  x: 0,
  z: 0,
  width: 1,
  depth: 1,
  elevation: 0.3,
  ...patch,
});
const withAreas = (...raisedAreas: RaisedArea[]): RoomDocument => ({ ...room, raisedAreas });

/** Compact form: FLAT 'F s0 s1 y', STEP 'S s y0 y1', UNKNOWN 'U s0 s1'. */
const shape = (p: FloorProfile) =>
  p.spans.map((s) =>
    s.kind === 'FLAT'
      ? ['F', s.s0, s.s1, s.y]
      : s.kind === 'STEP'
        ? ['S', s.s, s.y0, s.y1]
        : s.kind === 'UNKNOWN'
          ? ['U', s.s0, s.s1]
          : [s.kind],
  );

describe('floor profile', () => {
  it('has no false UNKNOWN slivers at acute corners', () => {
    const tri: RoomDocument = { ...room, floorPolygon: [[0, 0], [4, 0], [0, 3]] };
    for (let i = 0; i < 3; i++) {
      const p = wallFloorProfile(tri, i);
      expect(p.spans).toEqual([{ kind: 'FLAT', s0: 0, s1: p.length, y: 0 }]);
    }
    // Acute 37-degree corner at the origin with a platform on the hypotenuse side.
    const withPlatform = { ...tri, raisedAreas: [area({ x: 0.2, z: 0.2, width: 1, depth: 0.5 })] };
    for (let i = 0; i < 3; i++) {
      const p = wallFloorProfile(withPlatform, i);
      expect(p.spans.some((s) => s.kind === 'UNKNOWN')).toBe(false);
    }
  });

  it('reads a structure face beside a platform edge as FLAT/STEP/FLAT', () => {
    const wall: RoomStructure = { id: 'w', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    const r = { ...withAreas(area({ x: 0, z: 1.5, width: 2, depth: 1.5 })), structures: [wall] };
    // The platform (x < 2, z > 1.5) covers one long side's outer sample only up to x = 2.
    const faces = [0, 1, 2, 3].map((f) => structureFaceFloorProfile(r, 'w', f).spans.map((x) => x.kind).join());
    expect(faces).toContain('FLAT,STEP,FLAT');
  });

  it('rejects a zero inward vector', () => {
    expect(() => floorProfileAlong(room, [0, 0], [1, 0], [0, 0])).toThrow(RangeError);
    expect(floorProfileAlong(room, [1, 1], [1, 1], [0, 1])).toEqual({ length: 0, spans: [] });
  });

  it('raisedRiserSegments omits the part of a riser lying on a wall', () => {
    const segs = raisedRiserSegments(room.floorPolygon, [area({ x: 1, z: 0, width: 2, depth: 1 })]);
    // Edge along z = 0 lies on wall 0 entirely: only the 3 other edges remain.
    expect(segs).toHaveLength(3);
    const partly = raisedRiserSegments(room.floorPolygon, [area({ x: 0, z: 0, width: 5, depth: 1 })]);
    // Bottom edge (z = 0, x 0..5) is covered on 0..4 of its length; 4..5 stays.
    const bottom = partly.filter((s) => s.start[1] === 0 && s.dir[0] === 1);
    expect(bottom).toEqual([expect.objectContaining({ from: 4, to: 5 })]);
  });

  it('is a single FLAT 0 span per wall without raised areas', () => {
    for (let i = 0; i < 4; i++) {
      const p = wallFloorProfile(room, i);
      expect(p.spans).toEqual([{ kind: 'FLAT', s0: 0, s1: p.length, y: 0 }]);
    }
  });

  it('steps up and down at exact offsets for a platform against a wall', () => {
    const p = wallFloorProfile(withAreas(area({ x: 1, width: 2 })), 0);
    expect(p.length).toBe(4);
    expect(shape(p)).toEqual([['F', 0, 1, 0], ['S', 1, 0, 0.3], ['F', 1, 3, 0.3], ['S', 3, 0.3, 0], ['F', 3, 4, 0]]);
    expect(p.spans[1]).toMatchObject({ sourceId: 'p' });
  });

  it('handles a platform covering a wall end and a corner', () => {
    const r = withAreas(area({ width: 1.5, depth: 1 }));
    expect(shape(wallFloorProfile(r, 0))).toEqual([['F', 0, 1.5, 0.3], ['S', 1.5, 0.3, 0], ['F', 1.5, 4, 0]]);
    // Wall 3 runs (0,3) -> (0,0): the platform covers its far end.
    expect(shape(wallFloorProfile(r, 3))).toEqual([['F', 0, 2, 0], ['S', 2, 0, 0.3], ['F', 2, 3, 0.3]]);
    // A platform covering the whole wall is one FLAT span.
    expect(shape(wallFloorProfile(withAreas(area({ width: 4, depth: 3 })), 2))).toEqual([['F', 0, 4, 0.3]]);
  });

  it('stays flat along walls a platform does not touch and reports its 4 edges', () => {
    const r = withAreas(area({ x: 1, z: 1 }));
    for (let i = 0; i < 4; i++) expect(wallFloorProfile(r, i).spans).toHaveLength(1);
    const edges = stepEdges(r);
    expect(edges).toHaveLength(4);
    expect(edges.every((e) => e.yLow === 0 && e.yHigh === 0.3 && e.sourceId === 'p')).toBe(true);
  });

  it('takes the highest y where platforms overlap', () => {
    const r = withAreas(area({ id: 'lo', x: 0, width: 2 }), area({ id: 'hi', x: 1, width: 2, elevation: 0.5 }));
    expect(shape(wallFloorProfile(r, 0))).toEqual([
      ['F', 0, 1, 0.3],
      ['S', 1, 0.3, 0.5],
      ['F', 1, 3, 0.5],
      ['S', 3, 0.5, 0],
      ['F', 3, 4, 0],
    ]);
  });

  it('gives FLAT e on all faces of a column standing on a platform, 0 beside it', () => {
    const column: RoomStructure = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 };
    const on = { ...withAreas(area({ x: 1, z: 0.5, width: 2, depth: 2 })), structures: [column] };
    for (let i = 0; i < 4; i++) {
      expect(structureFaceFloorProfile(on, 'col', i).spans).toEqual([
        expect.objectContaining({ kind: 'FLAT', y: 0.3 }),
      ]);
    }
    const off = { ...room, structures: [column] };
    expect(structureFaceFloorProfile(off, 'col', 0).spans).toEqual([expect.objectContaining({ kind: 'FLAT', y: 0 })]);
    expect(() => structureFaceFloorProfile(off, 'nope', 0)).toThrow(RangeError);
  });

  it('works in a rotated room (wall at 45 degrees)', () => {
    const diamond: RoomDocument = {
      ...withAreas(area({ x: 1, z: -2, width: 1, depth: 1 })),
      floorPolygon: [[0, -3], [3, 0], [0, 3], [-3, 0]],
    };
    const p = wallFloorProfile(diamond, 0);
    expect(p.length).toBeCloseTo(3 * Math.SQRT2, 9);
    expect(p.spans.map((s) => s.kind)).toEqual(['FLAT', 'STEP', 'FLAT', 'STEP', 'FLAT']);
    expect((p.spans[1] as { s: number }).s).toBeCloseTo(Math.SQRT2, 9);
    expect((p.spans[3] as { s: number }).s).toBeCloseTo(2 * Math.SQRT2, 9);
    expect(p.spans[2]).toMatchObject({ y: 0.3 });
  });

  it('works in a non-convex room', () => {
    const l: RoomDocument = {
      ...withAreas(area({ x: 0, z: 1, width: 3, depth: 2 })),
      floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
    };
    // Wall 2 runs (4,2) -> (2,2); the platform reaches x = 3 and leaves the room above z = 2.
    expect(shape(wallFloorProfile(l, 2))).toEqual([['F', 0, 1, 0], ['S', 1, 0, 0.3], ['F', 1, 2, 0.3]]);
    // Wall 5 runs (0,4) -> (0,0): the platform covers z 1..3.
    expect(shape(wallFloorProfile(l, 5))).toEqual([['F', 0, 1, 0], ['S', 1, 0, 0.3], ['F', 1, 3, 0.3], ['S', 3, 0.3, 0], ['F', 3, 4, 0]]);
  });

  it('is UNKNOWN where the segment leaves the floor polygon', () => {
    const p = floorProfileAlong(room, [-1, 1.5], [2, 1.5], [0, 1]);
    expect(shape(p)).toEqual([['U', 0, 1], ['F', 1, 3, 0]]);
  });

  it('stepEdges equals the riser segments extrudeRoom emits', () => {
    const rooms = [
      withAreas(area({ x: 1, z: 1 })),
      withAreas(area({ x: 1, width: 2 })),
      withAreas(area({ width: 1.5, depth: 1 })),
      withAreas(area({ width: 4, depth: 1 }), area({ id: 'q', x: 2, z: 2 })),
    ];
    for (const r of rooms) {
      const pos = extrudeRoom(r).raisedRisers.map((m) => Array.from(m.positions));
      const edges = stepEdges(r);
      expect(edges).toHaveLength(pos.length);
      edges.forEach((e, i) => {
        const p = pos[i]!;
        expect([p[0], p[2]]).toEqual([e.a[0], e.a[1]]);
        expect([p[3], p[5]]).toEqual([e.b[0], e.b[1]]);
        expect(p[10]).toBeCloseTo(e.yHigh, 6);
        expect(p[1]).toBe(e.yLow);
      });
    }
  });
});
