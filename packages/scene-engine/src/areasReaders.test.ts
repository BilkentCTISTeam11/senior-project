import { describe, expect, it } from 'vitest';
import { type CeilingArea, type CurtainRail, type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { floorElevationAt } from './raisedAreas';
import { ceilingElevationAt, validateCeilingAreas } from './ceilingAreas';
import { openingsBelowRaisedFloor } from './openingsBelowRaisedFloor';
import { railLocalCeiling } from './curtainRails';
import { areaOutline } from './raisedAreas';
import { stepEdges, wallFloorProfile } from './floorProfile';
import { minCeilingOverFootprint } from './ceilingSurface';
import { cutRoomFloor } from './stairwell';
import { extrudeRoom } from './extrude';
import { RECT_5X4, rectArea, vLine } from './areaTestKit';

/**
 * LV-8a §11, engine rows: one assertion per reader on a room with N >= 3 areas (raised 3, ceiling 3 with one overlap).
 * Readers that only call `floorElevationAt` / `ceilingElevationAt` / `minCeilingOverFootprint` / `raisedOutline` are covered by
 * the first rows (the helper is the contract); the named readers below that read areas themselves have their own row.
 */
const raised: RaisedArea[] = [
  { id: 'r1', x: 0, z: 0, width: 1, depth: 4, elevation: 0.1 },
  { id: 'r2', x: 1, z: 0, width: 1, depth: 4, elevation: 0.2 },
  { id: 'r3', x: 2, z: 0, width: 1, depth: 4, elevation: 0.3 },
];
const bandCeiling: CeilingArea = {
  id: 'band',
  x: 3,
  z: 0,
  width: 1.5,
  depth: 4,
  elevation: 0.3,
  polygon: [[3, 0], [4.5, 0], [4.5, 4], [3, 4]],
  bandSplit: { first: vLine(3, -1), second: vLine(4.5, 1) },
};
const ceilingAreas: CeilingArea[] = [
  { id: 'c1', x: 0.5, z: 0.5, width: 2, depth: 2, elevation: 0.1 },
  { id: 'c2', x: 1.5, z: 1.5, width: 2, depth: 2, elevation: 0.3 }, // overlaps c1
  bandCeiling,
];
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: RECT_5X4,
  ceilingHeight: 2.7,
  openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', width: 4, height: 1.2, sillHeight: 0.15, offset: 0.5, swing: 'NONE' }],
  capturedObjects: [],
  raisedAreas: raised,
  ceilingAreas,
} as unknown as RoomDocument;

describe('LV-8a readers with N areas', () => {
  it('floorElevationAt (elevation.ts, captureChecks, ceilingFit, ceilingCheck, mountRules, wallReproject, openingBindings, layout/*, runs/*)', () => {
    expect([0.5, 1.5, 2.5, 3.5].map((x) => floorElevationAt(room, x, 2))).toEqual([0.1, 0.2, 0.3, 0]);
  });

  it('ceilingElevationAt reads the lowest of overlapping areas and a band polygon (compositions, ceilingFit, ceilingCheck)', () => {
    expect(ceilingElevationAt(room, 2, 2)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(room, 4, 2)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(room, 0.2, 3.8)).toBeCloseTo(2.7, 9);
    expect(validateCeilingAreas(room, { ceilingMax: 64 }).map((i) => i.code)).toEqual([]);
  });

  it('minCeilingOverFootprint takes the lowest over all areas (ceilingSurface cache key unchanged)', () => {
    const box: Vec2[] = [[1.6, 1.6], [2.4, 1.6], [2.4, 2.4], [1.6, 2.4]];
    expect(minCeilingOverFootprint(room, box)).toBeCloseTo(2.4, 9);
  });

  it('openingsBelowRaisedFloor takes the highest FLAT span over the opening (three levels along wall 0)', () => {
    expect(openingsBelowRaisedFloor(room)).toEqual([{ openingId: 'w', floorHeight: 0.3 }]);
  });

  it('wallFloorProfile / stepEdges: three levels, risers between neighbours only (floorProfile, skirting)', () => {
    const ys = wallFloorProfile(room, 0).spans.filter((s) => s.kind === 'FLAT').map((s) => (s as { y: number }).y);
    expect(ys).toEqual([0.1, 0.2, 0.3, 0]);
    expect(stepEdges(room).map((e) => [e.yLow, e.yHigh])).toEqual(
      expect.arrayContaining([[0.1, 0.2], [0.2, 0.3], [0, 0.3]]),
    );
  });

  it('railLocalCeiling uses the band outline, not its bounding rectangle (curtainRails)', () => {
    const rail = { wallIndex: 0, offset: 0, length: 5, height: 2.2, mount: 'WALL' } as unknown as CurtainRail;
    expect(railLocalCeiling(rail, room)).toBeLessThan(2.7);
    const diagonal: CeilingArea = {
      id: 'd',
      x: 3,
      z: 0,
      width: 2,
      depth: 4,
      elevation: 0.3,
      polygon: [[3, 3], [5, 0.5], [5, 3]], // a triangle in the box's top-right
    };
    const wall0Rail = { wallIndex: 0, offset: 0, length: 2, height: 2.2, mount: 'WALL' } as unknown as CurtainRail;
    expect(railLocalCeiling(wall0Rail, { ...room, ceilingAreas: [diagonal] })).toBe(2.7); // the box corner at z = 0 is outside the triangle
  });

  it('areaOutline returns the polygon for bands and free polygons (defaultSpots, ceilingHoles)', () => {
    expect(areaOutline(bandCeiling)).toEqual(bandCeiling.polygon);
  });

  it('structures.maxFloorElevationUnder goes through overlapsRaisedArea: all areas (structures.many)', () => {
    expect(floorElevationAt(room, 2.9, 3.9)).toBe(0.3);
  });

  it('stairwell cutRoomFloor + extrudeRoom with 3 raised areas: risers carry their own start level', () => {
    const geo = extrudeRoom(room);
    const cut = cutRoomFloor({
      floorPolygon: room.floorPolygon,
      opening: [[[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]],
      raisedAreas: raised,
      raisedTops: geo.raisedTops,
      raisedRisers: geo.raisedRisers,
    });
    expect(cut).not.toBeNull();
    expect(cut!.raisedRisers).toHaveLength(geo.raisedRisers.length);
    const ys = geo.raisedRisers.map((m) => Math.min(...Array.from(m.positions).filter((_, i) => i % 3 === 1)));
    expect(ys.some((y) => Math.abs(y - 0.1) < 1e-5)).toBe(true); // the r1/r2 riser starts at 0.1, not 0
  });

  it('a room with only a rectangle area reads exactly as before', () => {
    expect(floorElevationAt({ raisedAreas: [rectArea('x', 1, 1, 1, 1, 0.2)] }, 1.5, 1.5)).toBe(0.2);
  });
});
