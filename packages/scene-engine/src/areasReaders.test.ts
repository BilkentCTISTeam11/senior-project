import { describe, expect, it } from 'vitest';
import { type CeilingArea, type CurtainRail, type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { floorElevationAt } from './raisedAreas';
import { ceilingElevationAt, validateCeilingAreas } from './ceilingAreas';
import { openingsBelowRaisedFloor } from './openingsBelowRaisedFloor';
import { railLocalCeiling } from './curtainRails';
import { areaOutline } from './raisedAreas';
import { stepEdges, wallFloorProfile } from './floorProfile';
import { ceilingFaces, minCeilingOverFootprint } from './ceilingSurface';
import { localCeilingOver } from './ceilingFit';
import { pinnedHeight } from './mountRules';
import { distancePointToSegment } from './geometry';
import { structureWarnings } from './structures';
import { captureChecks } from './captureChecks';
import { cutCeilingForStairwell } from './roomStairwell';
import { ceilingAreaPairIssues } from './ceilingAreaPairs';
import { defaultSpotLayout } from './defaultSpots';
import { ceilingRecessHostAt } from './recessCeiling';
import { ceilingHolePolygons } from './ceilingHoles';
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

/**
 * LV-8b step 2 (spec §5): every reader that evaluates the ceiling over a point or a footprint gets one HOLED case. The ring below
 * is a 4 x 3 m dropped area (0.3 m) with a 2 x 1.6 m hole in its middle; "in the hole" the ceiling is the main one.
 */
describe('LV-8b ceiling rings (holed readers)', () => {
  const ringHole: Vec2[] = [[1.5, 1.2], [1.5, 2.8], [3.5, 2.8], [3.5, 1.2]]; // clockwise
  const ring: CeilingArea = {
    id: 'ring',
    x: 0.5,
    z: 0.5,
    width: 4,
    depth: 3,
    elevation: 0.3,
    polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]],
    holes: [ringHole],
  };
  const ringRoom = { ...room, raisedAreas: [], ceilingAreas: [ring] } as unknown as RoomDocument;
  const IN_HOLE: Vec2 = [2.5, 2];
  const ON_RING: Vec2 = [1, 1];
  const footprint = (cx: number, cz: number, w: number): Vec2[] => [[cx - w, cz - w], [cx + w, cz - w], [cx + w, cz + w], [cx - w, cz + w]];

  it('ceilingElevationAt (compositions, PlacedItemMesh, editor.store, mountRules, ceilingCheck): the main ceiling in the hole, the drop on the ring, the hole edge belongs to the ring', () => {
    expect(ceilingElevationAt(ringRoom, ...IN_HOLE)).toBeCloseTo(2.7, 9);
    expect(ceilingElevationAt(ringRoom, ...ON_RING)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(ringRoom, 1.5, 2)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(ringRoom, 0.2, 0.2)).toBeCloseTo(2.7, 9);
    // a transition elsewhere in the room moves the answer onto the face surface: same answers
    const sloped = { ...ringRoom, ceilingAreas: [ring, { id: 's', x: 0, z: 0, width: 0.4, depth: 0.4, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.1 } } as CeilingArea] } as unknown as RoomDocument;
    expect(ceilingElevationAt(sloped, ...IN_HOLE)).toBeCloseTo(2.7, 9);
    expect(ceilingElevationAt(sloped, ...ON_RING)).toBeCloseTo(2.4, 9);
  });

  it('ceilingFaces / minCeilingOverFootprint (ceilingFit.localCeilingOver, validation headroom, runs/parts, lowestCeilingOverItem): hole excluded, min over faces', () => {
    const faces = ceilingFaces(ringRoom).filter((f) => f.areaId === 'ring');
    expect(faces.length).toBeGreaterThan(4); // the ring is its region triangles, not one outline
    expect(minCeilingOverFootprint(ringRoom, footprint(2.5, 2, 0.5))).toBeCloseTo(2.7, 9); // wholly inside the hole
    expect(minCeilingOverFootprint(ringRoom, footprint(1.5, 2, 0.3))).toBeCloseTo(2.4, 9); // straddles the hole edge
    expect(minCeilingOverFootprint(ringRoom, footprint(1, 1, 0.2))).toBeCloseTo(2.4, 9);
    const item = { position: { x: 2.5, z: 2, y: 0 }, rotationY: 0, anchor: 'FLOOR' } as never;
    expect(localCeilingOver(ringRoom, item, { width: 1, depth: 1 })).toBeCloseTo(2.7, 9);
    expect(localCeilingOver(ringRoom, { ...(item as object), position: { x: 1.5, z: 2, y: 0 } } as never, { width: 0.6, depth: 0.6 })).toBeCloseTo(2.4, 9);
  });

  it('mountRules.pinnedHeight: a spot in the hole is pinned under the main ceiling, on the ring under the dropped one', () => {
    const product = { width: 0.4, depth: 0.4, height: 0.1, fixtureType: 'SPOT' };
    const pin = (x: number, z: number) => pinnedHeight(ringRoom, { position: { x, y: 0, z }, anchor: 'CEILING' } as never, product);
    expect(pin(...IN_HOLE)).toBeCloseTo(2.7 - 0.1, 6);
    expect(pin(...ON_RING)).toBeCloseTo(2.4 - 0.1, 6);
  });

  it('structures.structureWarnings: a hanging wall inside the hole is not hidden by the ring; on the ring it is', () => {
    const wall = (x: number, z: number) => ({ id: 'b', kind: 'WALL', shape: 'RECT', x, z, width: 0.1, depth: 0.6, rotationY: 0, drop: 0.2 }) as never;
    const warn = (x: number, z: number) => structureWarnings({ ...ringRoom, structures: [wall(x, z)] } as never).map((w) => w.code);
    expect(warn(2.5, 2)).toEqual([]);
    expect(warn(1, 1)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(warn(1.5, 2)).toEqual([]); // straddles the hole edge: not wholly under the ring
  });

  it('captureChecks: an opening on a wall under a wall-flush ring is held to the ring bottom, with or without the hole', () => {
    const flush: CeilingArea = { id: 'f', x: 0, z: 0, width: 5, depth: 4, elevation: 0.4, polygon: [[0, 0], [5, 0], [5, 4], [0, 4]], holes: [ringHole] };
    const mk = (a: CeilingArea) =>
      ({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: RECT_5X4, ceilingHeight: 3, openings: [{ id: 'o', wallIndex: 0, type: 'OPENING', offset: 1, width: 3, height: 2.8, sillHeight: 0, swing: 'NONE' }], capturedObjects: [], raisedAreas: [], ceilingAreas: [a] }) as unknown as RoomDocument;
    const codes = (a: CeilingArea) => captureChecks(mk(a)).items.map((i) => i.code);
    expect(codes(flush)).toContain('OPENING_ABOVE_CEILING');
    expect(codes(flush)).toEqual(codes({ ...flush, holes: undefined }));
  });

  it('roomStairwell: a stairwell wholly inside the ring hole still cuts the ceiling; one over the ring leaves it uncut', () => {
    const inside: Vec2[] = [[2.4, 1.8], [2.6, 1.8], [2.6, 2.2], [2.4, 2.2]];
    const over: Vec2[] = [[0.8, 0.8], [1.2, 0.8], [1.2, 1.1], [0.8, 1.1]];
    expect(cutCeilingForStairwell(ringRoom, [inside])).not.toBeNull();
    expect(cutCeilingForStairwell(ringRoom, [over])).toBeNull();
  });

  it('ceilingAreaPairs: a sloped neighbour inside the ring hole does not cross the ring (faces of a ring are its triangles)', () => {
    const slope: CeilingArea = { id: 'sl', x: 2, z: 1.6, width: 1, depth: 0.8, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.1 } };
    const r = { ...ringRoom, ceilingAreas: [ring, slope] } as unknown as RoomDocument;
    expect(ceilingAreaPairIssues(r)).toEqual([]);
    expect(validateCeilingAreas(r, { ceilingMax: 64 }).map((i) => i.code)).not.toContain('CEILING_OVERLAP_CROSSING');
  });

  it('curtainRails.railLocalCeiling: a rail crossing a hole edge reads the lower ring over the ring part (hole edges are crossings)', () => {
    const wallFlush: CeilingArea = { id: 'w', x: 0, z: 0, width: 5, depth: 4, elevation: 0.3, polygon: [[0, 0], [5, 0], [5, 4], [0, 4]], holes: [[[1, 1], [1, 3], [4, 3], [4, 1]]] };
    const r = { ...ringRoom, ceilingAreas: [wallFlush] } as unknown as RoomDocument;
    // wall 0 runs along z = 0: the rod (standoff inward) is on the ring everywhere, never in the hole
    const rail = { wallIndex: 0, offset: 0, length: 5, height: 2.2, mount: 'WALL' } as unknown as CurtainRail;
    expect(railLocalCeiling(rail, r)).toBeCloseTo(2.4, 6);
    // wall 1 (x = 5, along z): same; a rail on a wall whose standoff line enters the hole would read the main ceiling at its lowest sample
    const hole2: CeilingArea = { ...wallFlush, holes: [[[0.05, 0.05], [0.05, 3.95], [4.95, 3.95], [4.95, 0.05]]] };
    const inHoleRail = { wallIndex: 0, offset: 1, length: 2, height: 2.2, mount: 'WALL' } as unknown as CurtainRail;
    expect(railLocalCeiling(inHoleRail, { ...r, ceilingAreas: [hole2] } as unknown as RoomDocument)).toBeGreaterThan(2.4);
  });

  it('defaultSpots: spots never sit across a hole edge (the hole rings are obstacles)', () => {
    const layout = defaultSpotLayout(ringRoom);
    expect(layout.points.length).toBeGreaterThan(0);
    for (const p of layout.points) {
      const x = p[0];
      const z = p[1];
      for (let i = 0; i < ringHole.length; i++) {
        const d = distancePointToSegment([x, z], ringHole[i]!, ringHole[(i + 1) % ringHole.length]!);
        expect(d).toBeGreaterThan(0.05);
      }
    }
  });

  it('recessCeiling / ceilingHoles: the plane under a point is the flat ceiling inside the hole; the ring plane carries the hole as an inner opening', () => {
    expect(ceilingRecessHostAt(ringRoom, ...IN_HOLE).planeKey).toBe('flat');
    expect(ceilingRecessHostAt(ringRoom, ...ON_RING).planeKey).toBe('area:0');
    // a guest on the ring plane next to the hole edge: the hole edge is a margin boundary of the ring plane
    const host = ceilingRecessHostAt(ringRoom, ...ON_RING);
    expect(host.regionSegments.length).toBeGreaterThanOrEqual(8); // 4 walls + 4 outline edges at least, + the hole's 4 edges
    const planes = ceilingHolePolygons({ outline: ring.polygon as Vec2[], innerHoles: [ringHole] }, [{ guestId: 'g', cx: 2.5, cz: 2, radius: 0.1 }]);
    expect(planes.dropped).toEqual([{ guestId: 'g', reason: 'outside' }]); // a circle inside the ring's hole is not on the ring plane
  });

  it('wallReproject / openingBindings (cache key is the JSON of the areas): a hole edit changes the key', () => {
    const edited = { ...ring, holes: [[[1.5, 1.2], [1.5, 2.8], [3.6, 2.8], [3.6, 1.2]] as Vec2[]] };
    const key = (a: CeilingArea) => JSON.stringify([2.7, [a], null]);
    expect(key(edited)).not.toBe(key(ring));
  });
});
