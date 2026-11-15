import { describe, expect, it } from 'vitest';
import { createLevelIndex, resolveFloorPlacement } from '@keyif/scene-engine';
import type { RaisedArea, RoomDocument } from '@keyif/scene-schema';
import { room as flatRoom } from './recessTestKit';
import { placementHintSegment } from './placementHintSegment';

const podium = (extra: Partial<RaisedArea> = {}): RaisedArea => ({ id: 'P', x: 3, z: 0, width: 3, depth: 6, elevation: 0.15, ...extra });
const withAreas = (...raisedAreas: RaisedArea[]): RoomDocument => ({ ...flatRoom, raisedAreas });

describe('placementHintSegment (LV-8h §10)', () => {
  it('is null for non-magnet kinds, for a magnet without an edge and for an edge the room does not have', () => {
    const room = withAreas(podium());
    const edge = { areaId: 'P', ring: 0, index: 0 };
    expect(placementHintSegment(room, { kind: 'stepped', edge })).toBeNull();
    expect(placementHintSegment(room, { kind: 'blocked', edge })).toBeNull();
    expect(placementHintSegment(room, { kind: 'joinery', edge })).toBeNull();
    expect(placementHintSegment(room, { kind: 'magnet' })).toBeNull();
    expect(placementHintSegment(room, { kind: 'magnet', edge: { areaId: 'gone', ring: 0, index: 0 } })).toBeNull();
    expect(placementHintSegment(room, { kind: 'magnet', edge: { areaId: 'P', ring: 0, index: 99 } })).toBeNull();
    expect(placementHintSegment(room, { kind: 'magnet', edge: { areaId: 'P', ring: 5, index: 0 } })).toBeNull();
  });

  it('resolves the edge the engine reports when it magnets an item to a podium: the riser line at the podium height', () => {
    const room = withAreas(podium());
    const result = resolveFloorPlacement({
      room,
      footprint: { cx: 2.72, cz: 3, width: 0.5, depth: 0.5, rotationY: 0 },
      attract: true,
    });
    expect(result.reason).toBe('SNAPPED_TO_EDGE');
    const segment = placementHintSegment(room, { kind: 'magnet', edge: result.edge });
    expect(segment).not.toBeNull();
    // The podium's west riser: the line x = 3 over the whole 6 m side, at the podium's top edge.
    expect(segment!.a[0]).toBeCloseTo(3, 9);
    expect(segment!.b[0]).toBeCloseTo(3, 9);
    expect(Math.abs(segment!.b[1] - segment!.a[1])).toBeCloseTo(6, 9);
    expect(segment!.y).toBeCloseTo(0.15, 9);
    // The whole edge is a free riser: one drawn piece covering it.
    expect(segment!.pieces).toHaveLength(1);
    expect(Math.abs(segment!.pieces[0]![1][1] - segment!.pieces[0]![0][1])).toBeCloseTo(6, 9);
  });

  it('puts the line at the higher level when the edge belongs to the lower of two touching areas', () => {
    const room = withAreas(podium({ id: 'low', x: 0, width: 3, elevation: 0.1 }), podium({ id: 'high', x: 3, elevation: 0.3 }));
    const result = resolveFloorPlacement({
      room,
      footprint: { cx: 2.72, cz: 3, width: 0.5, depth: 0.5, rotationY: 0 },
      attract: true,
    });
    expect(result.reason).toBe('SNAPPED_TO_EDGE');
    const segment = placementHintSegment(room, { kind: 'magnet', edge: result.edge });
    expect(segment!.a[0]).toBeCloseTo(3, 9);
    expect(segment!.y).toBeCloseTo(0.3, 9);
  });

  it('reads a ring hole edge (ring >= 1) from the same index', () => {
    const room = withAreas(
      podium({ id: 'ring', x: 1, z: 1, width: 4, depth: 4, holes: [[[2, 2], [4, 2], [4, 4], [2, 4]]] } as Partial<RaisedArea>),
    );
    const segment = placementHintSegment(room, { kind: 'magnet', edge: { areaId: 'ring', ring: 1, index: 0 } });
    expect(segment).not.toBeNull();
    expect(segment!.y).toBeCloseTo(0.15, 9);
    const xs = [segment!.a[0], segment!.b[0]];
    const zs = [segment!.a[1], segment!.b[1]];
    // An edge of the 2 x 2 hole, not of the 4 x 4 outline.
    expect(Math.hypot(xs[1]! - xs[0]!, zs[1]! - zs[0]!)).toBeCloseTo(2, 9);
  });

  /** The index edge of `areaId`, ring 0, that runs along the vertical line x = `x` (so the tests do not depend on a vertex order). */
  const verticalEdge = (room: RoomDocument, areaId: string, x: number) => {
    const e = createLevelIndex(room).levels.find((l) => l.id === areaId)!.edges.find((d) => d.ring === 0 && Math.abs(d.a[0] - x) < 1e-9 && Math.abs(d.b[0] - x) < 1e-9)!;
    return { areaId, ring: e.ring, index: e.index };
  };
  const zExtent = (pieces: [[number, number], [number, number]][]) => pieces.map(([a, b]) => Math.abs(b[1] - a[1]));

  it('draws only the stretch of the edge that is not against a wall', () => {
    // L-shaped room: the wall x = 3 runs from z = 3 to z = 6 (the notch); the podium's east edge x = 3 runs from z = 1 to z = 6.
    const room: RoomDocument = {
      ...flatRoom,
      floorPolygon: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]],
      raisedAreas: [{ id: 'W', x: 1.5, z: 1, width: 1.5, depth: 5, elevation: 0.15 }],
    };
    const segment = placementHintSegment(room, { kind: 'magnet', edge: verticalEdge(room, 'W', 3) });
    expect(segment).not.toBeNull();
    expect(Math.abs(segment!.b[1] - segment!.a[1])).toBeCloseTo(5, 9); // the whole ring edge
    expect(segment!.pieces).toHaveLength(1);
    expect(zExtent(segment!.pieces)[0]).toBeCloseTo(2, 6); // z 1..3 only
    const zs = segment!.pieces[0]!.map((p) => p[1]).sort((p, q) => p - q);
    expect(zs[0]).toBeCloseTo(1, 6);
    expect(zs[1]).toBeCloseTo(3, 6);
  });

  it('is null for an edge that lies wholly against a wall (no step edge to draw)', () => {
    const room = withAreas(podium());
    const east = verticalEdge(room, 'P', 6);
    expect(placementHintSegment(room, { kind: 'magnet', edge: east })).toBeNull();
  });

  it('reads a band-split area (its stored polygon) and a clockwise outline the same as a rectangle', () => {
    const polygon: [number, number][] = [[2, 0], [4, 0], [4, 6], [2, 6]];
    const band = { id: 'B', x: 2, z: 0, width: 2, depth: 6, elevation: 0.15, polygon, bandSplit: { first: { a: [2, 0], b: [2, 6], side: -1 }, second: { a: [4, 0], b: [4, 6], side: 1 } } } as unknown as RaisedArea;
    const cw = { id: 'C', x: 2, z: 0, width: 2, depth: 6, elevation: 0.15, polygon: [...polygon].reverse() } as unknown as RaisedArea;
    for (const area of [band, cw]) {
      const room = withAreas(area);
      const segment = placementHintSegment(room, { kind: 'magnet', edge: verticalEdge(room, area.id, 2) });
      expect(segment).not.toBeNull();
      expect(segment!.y).toBeCloseTo(0.15, 9);
      expect(segment!.pieces).toHaveLength(1);
      expect(zExtent(segment!.pieces)[0]).toBeCloseTo(6, 9);
    }
  });
});
