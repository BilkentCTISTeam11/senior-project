import { describe, expect, it } from 'vitest';
import type { CeilingArea, CeilingFrame, FrameStep, Vec2 } from '@keyif/scene-schema';
import {
  areaSlabReason,
  areaSlabThickness,
  ceilingElevationAt,
  droppedCeilingWallCaps,
  validateCeilingAreas,
  type CeilingAreaIssue,
} from './ceilingAreas';
import { ceilingFaces, minCeilingOverFootprint } from './ceilingSurface';
import { deriveSplitRegion } from './ceilingSplit';
import { extrudeRoom, type MeshData } from './extrude';
import { frameBands, frameProfileGeometry, frameRisers, frameSlabOf, frameSlabReason, SLAB_MAX_THICKNESS, SLAB_MIN_AIR, SLAB_MIN_THICKNESS, SLAB_MIN_WALL_GAP } from './frameProfile';
import { ceilingRecessCutouts, ceilingRecessGeometry, ceilingRecessHostAt, ceilingRecessIssues } from './recessCeiling';
import { pointInPolygon, polygonArea } from './polygon';
import { recessDropFailures } from './ceilingCheck';
import { generatePreset } from './areaPresets';
import { RECT_5X4, room as testRoom } from './areaTestKit';
import type { ProductDims } from './validation';

// LV-8d-3 (slab primitive): meshes, heights, reasons, recess refusal, fallbacks. The legacy byte identity is `slab.legacy.test.ts`.

const H = 2.7;
const RECT = RECT_5X4;
const L: Vec2[] = [[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 5], [0, 5]];
const T = 0.05;

type R = ReturnType<typeof testRoom>;
const roomOf = (floor: Vec2[], extra: { ceilingAreas?: CeilingArea[]; ceilingFrame?: CeilingFrame }): R => testRoom(floor, extra);
const issues = (r: R): CeilingAreaIssue[] => validateCeilingAreas(r, { ceilingMax: 64 });
const slabIssues = (r: R) => issues(r).filter((i) => i.code === 'CEILING_SLAB_INVALID').map((i) => i.reason);

const ys = (m: MeshData) => Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 1]!);
const yRange = (m: MeshData): [number, number] => [Math.min(...ys(m)), Math.max(...ys(m))];
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const normalOf = (m: MeshData): [number, number, number] => [m.normals[0]!, m.normals[1]!, m.normals[2]!];
/** The geometric normal of the first triangle (winding), to check it agrees with the stored vertex normal. */
function windingNormal(m: MeshData): [number, number, number] {
  const p = (i: number): [number, number, number] => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  const [a, b, c] = [p(m.indices[0]!), p(m.indices[1]!), p(m.indices[2]!)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
}
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const centre = (m: MeshData): [number, number, number] => {
  const n = m.positions.length / 3;
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < n; i++) { x += m.positions[i * 3]!; y += m.positions[i * 3 + 1]!; z += m.positions[i * 3 + 2]!; }
  return [x / n, y / n, z / n];
};
/** Horizontal (plan) area of a mesh: the sum over its triangles. */
function planArea(m: MeshData): number {
  let total = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const p = (k: number): Vec2 => [m.positions[m.indices[t + k]! * 3]!, m.positions[m.indices[t + k]! * 3 + 2]!];
    const [a, b, c] = [p(0), p(1), p(2)];
    total += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return total;
}
/** A mesh agrees with itself: the winding normal points where the stored normal points. */
const windingAgrees = (m: MeshData) => dot(windingNormal(m), normalOf(m)) > 0;
const meshJson = (ms: MeshData[]) => JSON.stringify(ms.map((m) => [Array.from(m.positions), Array.from(m.normals), Array.from(m.uvs), Array.from(m.indices)]));

const POINTS: Vec2[] = [[0.1, 0.1], [0.3, 2], [0.45, 2], [0.6, 2], [1.5, 1.5], [2.5, 2], [4.9, 3.9], [3.5, 3], [1.5, 4.5], [4, 2.2], [2.2, 0.62], [2.2, 0.55]];
const sameHeights = (a: R, b: R) => {
  for (const [x, z] of POINTS) expect(ceilingElevationAt(a, x, z)).toBeCloseTo(ceilingElevationAt(b, x, z), 9);
  const fp: Vec2[] = [[1.1, 1.1], [1.9, 1.1], [1.9, 1.9], [1.1, 1.9]];
  expect(minCeilingOverFootprint(a, fp)).toBeCloseTo(minCeilingOverFootprint(b, fp), 9);
  expect(ceilingFaces(a).map((f) => [f.y, f.outline, f.kind, f.source])).toEqual(ceilingFaces(b).map((f) => [f.y, f.outline, f.kind, f.source]));
};

const rectArea: CeilingArea = { id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 };
const polyArea: CeilingArea = { id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.25, polygon: [[1, 1], [3, 1], [3, 2], [2, 3], [1, 3]] };
const slab = (a: CeilingArea, thickness = T): CeilingArea => ({ ...a, thickness });

describe('LV-8d-3 area slab: mesh', () => {
  for (const [name, base] of [['rectangle', rectArea], ['polygon', polyArea]] as const) {
    it(`${name} area: soffit as the solid twin, fascia of height T on every free edge, top at soffit + T facing up, no riser to the ceiling`, () => {
      const twin = roomOf(RECT, { ceilingAreas: [base] });
      const r = roomOf(RECT, { ceilingAreas: [slab(base)] });
      expect(issues(r)).toEqual([]);
      const geo = extrudeRoom(r);
      const twinGeo = extrudeRoom(twin);
      const soffitY = H - base.elevation;
      // soffit: identical to the twin's, faces down
      expect(meshJson(geo.droppedCeilingTops)).toBe(meshJson(twinGeo.droppedCeilingTops));
      expect(normalOf(geo.droppedCeilingTops[0]!)[1]).toBe(-1);
      // fascia: one per free edge (the polygon has 5, the rectangle 4), height T, never above soffit + T
      const edges = base.polygon ? base.polygon.length : 4;
      expect(geo.droppedCeilingRisers).toHaveLength(edges);
      expect(twinGeo.droppedCeilingRisers).toHaveLength(edges);
      const c = [base.x + base.width / 2, base.z + base.depth / 2];
      for (const m of geo.droppedCeilingRisers) {
        const [lo, hi] = yRange(m);
        expect(near(lo, soffitY)).toBe(true);
        expect(near(hi, soffitY + T)).toBe(true);
        // outward normal (away from the area) and winding agreeing with it
        const mid = centre(m);
        expect(normalOf(m)[0]! * (mid[0] - c[0]!) + normalOf(m)[2]! * (mid[2] - c[1]!)).toBeGreaterThan(0);
        expect(windingAgrees(m)).toBe(true);
      }
      for (const m of twinGeo.droppedCeilingRisers) expect(near(yRange(m)[1], H)).toBe(true);
      // top: one face at soffit + T, facing up, the area's own plan area; in no other array
      expect(geo.slabTops).toHaveLength(1);
      const top = geo.slabTops[0]!;
      expect(ys(top).every((y) => near(y, soffitY + T))).toBe(true);
      expect(normalOf(top)[1]).toBe(1);
      expect(windingAgrees(top)).toBe(true);
      expect(planArea(top)).toBeCloseTo(polygonArea(base.polygon ?? [[1, 1], [3, 1], [3, 2.5], [1, 2.5]]), 6);
      for (const m of [...geo.droppedCeilingTops, ...geo.ceilingFrameTops]) expect(ys(m).some((y) => near(y, soffitY + T))).toBe(false);
      // heights: the slab top is NOT a ceiling face; every height equals the solid twin
      expect(ceilingFaces(r)).toHaveLength(1);
      expect(ceilingFaces(r)[0]!.y.every((y) => near(y, soffitY))).toBe(true);
      sameHeights(r, twin);
      expect(twinGeo.slabTops).toEqual([]);
    });
  }

  it('a slab beside a chamfer area keeps the soffit list (hole indexing) of its solid twin; its top is only in slabTops', () => {
    const chamfer: CeilingArea = { id: 'c', x: 3.2, z: 1.2, width: 1.4, depth: 1.4, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.2 } };
    for (const order of [[0, 1], [1, 0]] as const) {
      const solid = [rectArea, chamfer];
      const withSlab = [slab(rectArea), chamfer];
      const a = extrudeRoom(roomOf(RECT, { ceilingAreas: order.map((i) => withSlab[i]!) }));
      const b = extrudeRoom(roomOf(RECT, { ceilingAreas: order.map((i) => solid[i]!) }));
      expect(issues(roomOf(RECT, { ceilingAreas: withSlab }))).toEqual([]);
      expect(meshJson(a.droppedCeilingTops)).toBe(meshJson(b.droppedCeilingTops));
      expect(a.droppedCeilingTops.length).toBe(b.droppedCeilingTops.length);
      expect(a.slabTops).toHaveLength(1);
      expect(meshJson(a.ceilingFrameTops)).toBe(meshJson(b.ceilingFrameTops));
    }
  });

  it('a slab at a wall (refused by the validator, still drawn) closes against the wall with a cap of height T and has no fascia there', () => {
    const flush: CeilingArea = { id: 'w', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3, thickness: T };
    const r = roomOf(RECT, { ceilingAreas: [flush] });
    expect(slabIssues(r)).toEqual(['SLAB_AT_WALL']);
    const caps = droppedCeilingWallCaps(RECT, flush, H);
    expect(caps.length).toBeGreaterThan(0);
    for (const cap of caps) {
      const cy = cap.points.map((p) => p[1]);
      expect(Math.min(...cy)).toBeCloseTo(H - 0.3, 9);
      expect(Math.max(...cy)).toBeCloseTo(H - 0.3 + T, 9);
    }
    const solidCaps = droppedCeilingWallCaps(RECT, { ...flush, thickness: undefined }, H);
    expect(Math.max(...solidCaps.flatMap((c) => c.points.map((p) => p[1])))).toBeCloseTo(H, 9);
    const geo = extrudeRoom(r);
    expect(geo.slabTops).toHaveLength(1);
    // the one free edge (the far side x = 2) is a fascia of height T; the three wall edges draw no riser
    expect(geo.droppedCeilingRisers).toHaveLength(1);
    expect(near(yRange(geo.droppedCeilingRisers[0]!)[1], H - 0.3 + T)).toBe(true);
  });
});

const PROFILE_COVE: FrameStep[] = [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }];
const solidTwin = (profile: FrameStep[]): CeilingFrame => ({ width: 0.57, elevation: 0.2, profile: profile.map(({ thickness: _t, ...step }) => step) });
const COVE: CeilingFrame = { width: 0.57, elevation: 0.2, profile: PROFILE_COVE };
const key = (p: Vec2) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
/** The xz end points of a riser mesh (its first two vertices). */
const endpoints = (m: MeshData): [string, string] => [`${m.positions[0]!.toFixed(5)},${m.positions[2]!.toFixed(5)}`, `${m.positions[3]!.toFixed(5)},${m.positions[5]!.toFixed(5)}`];
const risersAt = (ms: MeshData[], lo: number, hi: number) => ms.filter((m) => near(yRange(m)[0], lo) && near(yRange(m)[1], hi));

describe('LV-8d-3 cove lip (frame profile slab)', () => {
  for (const [name, floor, walls] of [['rectangle', RECT, 4], ['L room', L, 6]] as const) {
    it(`${name}: faces and heights equal the solid twin; closing riser on the ledge ring down to D - T; fascia T high on the open ring; lip top at D - T facing up`, () => {
      const r = roomOf(floor, { ceilingFrame: COVE });
      const twin = roomOf(floor, { ceilingFrame: solidTwin(PROFILE_COVE) });
      expect(issues(r)).toEqual([]);
      expect(frameSlabOf(COVE)).toEqual({ k: 2, thickness: 0.03 });
      sameHeights(r, twin);
      const geo = extrudeRoom(r);
      const twinGeo = extrudeRoom(twin);
      // tops (soffit of ledge and lip): byte-identical to the twin's; rings 1 and 2
      expect(meshJson(geo.ceilingFrameTops)).toBe(meshJson(twinGeo.ceilingFrameTops));
      expect(geo.ceilingFrameTops.map((t) => t.ring)).toEqual([...Array(walls).fill(1), ...Array(walls).fill(2)]);
      const pg = frameProfileGeometry(floor, COVE);
      if (!pg.ok) throw new Error('profile geometry');
      const ledgeRing = new Set(pg.rings[1]!.map(key));
      const openRing = new Set(pg.rings[2]!.map(key));
      // closing riser: the ledge ring (not the open ring), from the main ceiling down to D - T = 0.17 below it
      const closing = risersAt(geo.ceilingFrameRisers, H - 0.17, H);
      expect(closing).toHaveLength(walls);
      for (const m of closing) {
        for (const e of endpoints(m)) expect(ledgeRing.has(e)).toBe(true);
        expect(near(yRange(m)[1], H)).toBe(true);
      }
      // fascia: the open ring, height T, between D - T and D
      const fascia = risersAt(geo.ceilingFrameRisers, H - 0.2, H - 0.17);
      expect(fascia).toHaveLength(walls);
      for (const m of fascia) for (const e of endpoints(m)) expect(openRing.has(e)).toBe(true);
      // every riser looks into the room (inward), its winding agreeing with the normal; nothing above the slab on the open ring
      for (const m of [...closing, ...fascia]) {
        expect(windingAgrees(m)).toBe(true);
        expect(normalOf(m)[1]).toBe(0);
      }
      // inward: a step along the normal lands inside the ring the riser stands on (the ledge ring for the closing riser, the open ring for the fascia)
      for (const [list, ring] of [[closing, pg.rings[1]!], [fascia, pg.rings[2]!]] as const)
        for (const m of list) {
          const mid = centre(m);
          expect(pointInPolygon([mid[0] + normalOf(m)[0]! * 0.01, mid[2] + normalOf(m)[2]! * 0.01], ring)).toBe(true);
          expect(pointInPolygon([mid[0] - normalOf(m)[0]! * 0.01, mid[2] - normalOf(m)[2]! * 0.01], ring)).toBe(false);
        }
      expect(geo.ceilingFrameRisers.filter((m) => endpoints(m).every((e) => openRing.has(e)) && near(yRange(m)[1], H))).toHaveLength(0);
      // the wall-side lip (the profile starts with a vertical step) is unchanged
      expect(risersAt(geo.ceilingFrameRisers, H - 0.2, H)).toHaveLength(walls);
      expect(geo.ceilingFrameRisers).toHaveLength(walls * 3);
      expect(twinGeo.ceilingFrameRisers).toHaveLength(walls * 2);
      // lip top: one quad per wall between the ledge ring and the open ring, at D - T = H - 0.17, facing up, in slabTops only
      expect(geo.slabTops).toHaveLength(walls);
      let area = 0;
      for (const m of geo.slabTops) {
        expect(ys(m).every((y) => near(y, H - 0.17))).toBe(true);
        expect(normalOf(m)[1]).toBe(1);
        expect(windingAgrees(m)).toBe(true);
        area += planArea(m);
      }
      expect(area).toBeCloseTo(polygonArea(pg.rings[1]!) - polygonArea(pg.rings[2]!), 6);
      for (const m of geo.ceilingFrameTops) expect(ys(m).some((y) => near(y, H - 0.17))).toBe(false);
      expect(twinGeo.slabTops).toEqual([]);
      // frameRisers / frameBands: the closing riser and the lip band
      expect(frameRisers(pg).map((x) => [x.topDrop, x.bottomDrop, x.facing])).toEqual([[0, 0.17, 'INWARD'], [0.17, 0.2, 'INWARD']]);
      expect(frameBands(pg).map((b) => b.thickness)).toEqual([undefined, 0.03]);
    });
  }

  it('a profile that starts with a slope has the same cove rules (the ledge is the flat entry after the slope)', () => {
    const profile: FrameStep[] = [{ run: 0.3, drop: 0.2 }, { run: 0.3, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }];
    const r = roomOf(RECT, { ceilingFrame: { width: 0.67, elevation: 0.2, profile } });
    expect(issues(r)).toEqual([]);
    const geo = extrudeRoom(r);
    expect(geo.slabTops).toHaveLength(4);
    expect(risersAt(geo.ceilingFrameRisers, H - 0.17, H)).toHaveLength(4);
    expect(risersAt(geo.ceilingFrameRisers, H - 0.2, H - 0.17)).toHaveLength(4);
    sameHeights(r, roomOf(RECT, { ceilingFrame: solidTwin(profile) }));
  });

  it('a cove whose rings no longer fit falls back through legacyFrameOf to a solid band of the total run: faces equal meshes, no slab', () => {
    const narrow: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const r = roomOf(narrow, { ceilingFrame: COVE });
    expect(frameProfileGeometry(narrow, COVE).ok).toBe(false);
    expect(issues(r).map((i) => i.code)).toContain('CEILING_FRAME_TOO_WIDE');
    const faces = ceilingFaces(r);
    const geo = extrudeRoom(r);
    expect(geo.slabTops).toEqual([]);
    // the legacy flat band of the total run 0.57 at the max drop 0.2 (the room has no open centre: one whole-room face, no ring meshes)
    expect(faces.every((f) => f.y.every((y) => near(y, H - 0.2)))).toBe(true);
    expect(geo.ceilingFrameTops).toHaveLength(faces.filter((f) => f.source === 'FRAME' && !f.wholeRoom).length);
    // a room that is wide enough for the legacy band but not for the profile rings: same rule
    const mid: Vec2[] = [[0, 0], [1.3, 0], [1.3, 1.3], [0, 1.3]];
    const rm = roomOf(mid, { ceilingFrame: { width: 0.57, elevation: 0.2, profile: [{ run: 0, drop: 0.2 }, { run: 0.6, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }] } });
    const fm = ceilingFaces(rm);
    const gm = extrudeRoom(rm);
    expect(gm.slabTops).toEqual([]);
    expect(gm.ceilingFrameTops).toHaveLength(fm.filter((f) => f.source === 'FRAME' && !f.wholeRoom).length);
    expect(gm.ceilingFrameRisers.every((m) => near(yRange(m)[1], H))).toBe(true);
  });

  it('heights equal the solid twin at sample points across the ledge and the lip', () => {
    const r = roomOf(RECT, { ceilingFrame: COVE });
    for (const [x, z] of [[2.5, 0.1], [2.5, 0.4], [2.5, 0.52], [2.5, 0.55], [2.5, 0.6], [2.5, 2]] as Vec2[]) {
      expect(ceilingElevationAt(r, x, z)).toBeCloseTo(ceilingElevationAt(roomOf(RECT, { ceilingFrame: solidTwin(PROFILE_COVE) }), x, z), 9);
    }
    expect(ceilingElevationAt(r, 2.5, 0.52)).toBeCloseTo(H - 0.2, 9);
    expect(ceilingElevationAt(r, 2.5, 2)).toBeCloseTo(H, 9);
  });
});

describe('LV-8d-3 CEILING_SLAB_INVALID: every reason (and a refused slab draws its solid twin)', () => {
  const area = (extra: Partial<CeilingArea>): CeilingArea => ({ ...rectArea, thickness: T, ...extra });
  const cases: [string, R, string[]][] = [
    ['range: too thin', roomOf(RECT, { ceilingAreas: [area({ thickness: 0.005 })] }), ['THICKNESS_RANGE']],
    ['range: too thick', roomOf(RECT, { ceilingAreas: [area({ thickness: 0.31, elevation: 0.5 })] }), ['THICKNESS_RANGE']],
    ['range: less than 2 cm of air', roomOf(RECT, { ceilingAreas: [area({ thickness: 0.29 })] }), ['THICKNESS_RANGE']],
    ['range: zero', roomOf(RECT, { ceilingAreas: [area({ thickness: 0 })] }), ['THICKNESS_RANGE']],
    ['slope: an area with a transition', roomOf(RECT, { ceilingAreas: [area({ transition: { kind: 'CHAMFER', run: 0.2 } })] }), ['SLAB_ON_SLOPE']],
    [
      'ring: an area with holes',
      roomOf(RECT, { ceilingAreas: [{ id: 'r', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.3, thickness: T, polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]], holes: [[[1.5, 1.2], [3.5, 1.2], [3.5, 2.8], [1.5, 2.8]]] }] }),
      ['SLAB_ON_RING'],
    ],
    ['wall: closer than 10 cm', roomOf(RECT, { ceilingAreas: [area({ x: 0.09, z: 1 })] }), ['SLAB_AT_WALL']],
    ['wall: touching', roomOf(RECT, { ceilingAreas: [area({ x: 0, z: 1 })] }), ['SLAB_AT_WALL']],
    ['wall: the reflex corner of an L room (a wall vertex near the area, 8.5 cm)', roomOf(L, { ceilingAreas: [area({ x: 0.5, z: 0.5, width: 2.44, depth: 1.94 })] }), ['SLAB_AT_WALL']],
    ['overlap: another area', roomOf(RECT, { ceilingAreas: [area({}), { id: 'b', x: 2.5, z: 1.5, width: 1, depth: 1, elevation: 0.2 }] }), ['SLAB_OVERLAP']],
    ['overlap: the frame band', roomOf(RECT, { ceilingAreas: [area({ x: 0.3, z: 1, width: 1.5 })], ceilingFrame: { width: 0.5, elevation: 0.15 } }), ['SLAB_OVERLAP']],
    ['overlap: a frame with no open centre', roomOf(RECT, { ceilingAreas: [area({})], ceilingFrame: { width: 3, elevation: 0.15 } }), ['SLAB_OVERLAP']],
  ];
  for (const [name, r, reasons] of cases) {
    it(name, () => {
      expect(slabIssues(r)).toEqual(reasons);
      for (const i of issues(r).filter((x) => x.code === 'CEILING_SLAB_INVALID')) expect(i.areaId).toBeDefined();
    });
  }

  it('a slab that fits beside a frame, inside its open centre, or beside another area is fine; touching another area is not an overlap', () => {
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [area({})], ceilingFrame: { width: 0.4, elevation: 0.15 } }))).toEqual([]);
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [area({}), { id: 'b', x: 3, z: 1, width: 1, depth: 1, elevation: 0.2 }] }))).toEqual([]);
    // a ring around it with the slab in its hole is no overlap
    const ring: CeilingArea = { id: 'r', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.2, polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]], holes: [[[0.8, 0.8], [4.2, 0.8], [4.2, 3.2], [0.8, 3.2]]] };
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [ring, area({ x: 1.2, z: 1.2 })] }))).toEqual([]);
  });

  it('exactly 10 cm from the wall and the range limits are accepted', () => {
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [area({ x: SLAB_MIN_WALL_GAP, z: 1 })] }))).toEqual([]);
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [area({ thickness: SLAB_MIN_THICKNESS })] }))).toEqual([]);
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [area({ thickness: SLAB_MAX_THICKNESS, elevation: SLAB_MAX_THICKNESS + SLAB_MIN_AIR })] }))).toEqual([]);
  });

  it('a split area (and a band) refuses a thickness', () => {
    const split = { a: [2.5, 0] as Vec2, b: [2.5, 4] as Vec2, side: -1 as const };
    const derived = deriveSplitRegion(RECT, split);
    if (!derived.ok) throw new Error('split');
    const xs = derived.polygon.map((p) => p[0]);
    const zs = derived.polygon.map((p) => p[1]);
    const a: CeilingArea = { id: 's', x: Math.min(...xs), z: Math.min(...zs), width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs), elevation: 0.3, polygon: derived.polygon, split, thickness: T };
    expect(slabIssues(roomOf(RECT, { ceilingAreas: [a] }))).toEqual(['SLAB_ON_SPLIT']);
    expect(areaSlabReason({ elevation: 0.3, thickness: T, bandSplit: { first: split, second: split } })).toBe('SLAB_ON_SPLIT');
    expect(areaSlabThickness({ elevation: 0.3, thickness: T, split })).toBeUndefined();
  });

  const frameCases: [string, FrameStep[], string][] = [
    ['range', [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.195 }], 'THICKNESS_RANGE'],
    ['riser: a run 0 entry', [{ run: 0, drop: 0.2, thickness: 0.03 }, { run: 0.5, drop: 0.2 }], 'SLAB_ON_RISER'],
    ['not last: an entry follows', [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2, thickness: 0.03 }, { run: 0.1, drop: 0.2 }], 'SLAB_NOT_LAST'],
    ['not last: two slab entries', [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2, thickness: 0.03 }, { run: 0.1, drop: 0.2, thickness: 0.03 }], 'SLAB_NOT_LAST'],
    ['slope: the lip drop differs from the ledge', [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.1, drop: 0.3, thickness: 0.03 }], 'SLAB_ON_SLOPE'],
    ['slope: the first entry', [{ run: 0.5, drop: 0.2, thickness: 0.03 }], 'SLAB_ON_SLOPE'],
    ['needs a ledge: a vertical step before it', [{ run: 0, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }], 'SLAB_NEEDS_LEDGE'],
    ['needs a ledge: the entry before is a slope', [{ run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }], 'SLAB_NEEDS_LEDGE'],
  ];
  for (const [name, profile, reason] of frameCases) {
    it(`frame profile, ${name}: ${reason}; the mesh is the solid twin`, () => {
      const frame: CeilingFrame = { width: 0.7, elevation: 0.3, profile };
      const r = roomOf(RECT, { ceilingFrame: frame });
      expect(frameSlabReason(frame)).toBe(reason);
      expect(frameSlabOf(frame)).toBeNull();
      expect(slabIssues(r)).toEqual([reason]);
      const twin = roomOf(RECT, { ceilingFrame: solidTwin(profile) });
      const a = extrudeRoom(r);
      const b = extrudeRoom(twin);
      expect(a.slabTops).toEqual([]);
      expect(meshJson(a.ceilingFrameRisers)).toBe(meshJson(b.ceilingFrameRisers));
      expect(meshJson(a.ceilingFrameTops)).toBe(meshJson(b.ceilingFrameTops));
    });
  }

  it('a refused area slab draws its solid twin', () => {
    for (const bad of [area({ thickness: 0.29 }), area({ transition: { kind: 'CHAMFER', run: 0.2 } }), area({ thickness: 0 })]) {
      const a = extrudeRoom(roomOf(RECT, { ceilingAreas: [bad] }));
      const b = extrudeRoom(roomOf(RECT, { ceilingAreas: [{ ...bad, thickness: undefined }] }));
      expect(a.slabTops).toEqual([]);
      expect(meshJson(a.droppedCeilingRisers)).toBe(meshJson(b.droppedCeilingRisers));
      expect(meshJson(a.droppedCeilingTops)).toBe(meshJson(b.droppedCeilingTops));
    }
  });

  it('stored garbage never throws (NaN, strings, null, negatives) and counts as a refused or absent thickness', () => {
    const junk: unknown[] = [Number.NaN, Infinity, -1, 'x', null, {}, [], 1e9];
    for (const thickness of junk) {
      const a = { ...rectArea, thickness } as unknown as CeilingArea;
      const profile = [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness }] as unknown as FrameStep[];
      for (const r of [roomOf(RECT, { ceilingAreas: [a] }), roomOf(RECT, { ceilingFrame: { width: 0.57, elevation: 0.2, profile } })]) {
        expect(() => { issues(r); extrudeRoom(r); ceilingFaces(r); ceilingElevationAt(r, 2, 2); ceilingRecessHostAt(r, 2, 2); }).not.toThrow();
        const geo = extrudeRoom(r);
        if (thickness === null) expect(slabIssues(r)).toEqual([]);
        else expect(slabIssues(r)).toEqual(['THICKNESS_RANGE']);
        expect(geo.slabTops).toEqual([]);
      }
    }
    expect(() => frameSlabReason({ profile: [null, undefined, 3] as unknown as FrameStep[] })).not.toThrow();
  });
});

const dims = (ringMm = 91, depthMm = 65): ProductDims => ({
  productId: 'spot',
  width: ringMm / 1000,
  depth: ringMm / 1000,
  height: depthMm / 1000 + 0.003,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
  resolvedRecessDepth: depthMm / 1000,
  recessEligible: true,
  recessShape: 'CIRCLE',
  recessPlacementReason: null,
});
const guestAt = (x: number, z: number) => ({ position: { x, y: 2.5, z } });

describe('LV-8d-3 recess is refused on a slab (recess-slab), in v1', () => {
  it('an area slab refuses; the solid twin takes the spot', () => {
    const r = roomOf(RECT, { ceilingAreas: [slab(rectArea)] });
    const twin = roomOf(RECT, { ceilingAreas: [rectArea] });
    expect(ceilingRecessGeometry(twin, guestAt(2, 1.75), dims()).supported).toBe(true);
    expect(ceilingRecessGeometry(r, guestAt(2, 1.75), dims())).toMatchObject({ supported: false, reason: 'recess-slab', planeKey: 'area:0' });
    // the flat ceiling beside it still takes a spot
    expect(ceilingRecessGeometry(r, guestAt(4, 3), dims()).supported).toBe(true);
  });

  it('a cove: the lip refuses, the solid ledge takes the spot, the twin lip is only a margin failure', () => {
    const r = roomOf(RECT, { ceilingFrame: COVE });
    expect(ceilingRecessHostAt(r, 2.5, 0.535).planeKey).toBe('frame:2');
    expect(ceilingRecessGeometry(r, guestAt(2.5, 0.535), dims())).toMatchObject({ supported: false, reason: 'recess-slab', planeKey: 'frame:2' });
    expect(ceilingRecessGeometry(r, guestAt(2.5, 0.25), dims()).supported).toBe(true);
    const twin = roomOf(RECT, { ceilingFrame: solidTwin(PROFILE_COVE) });
    expect(ceilingRecessGeometry(twin, guestAt(2.5, 0.535), dims())).toMatchObject({ supported: false, reason: 'recess-margin' });
  });

  it('no hole feed and a BLOCK issue for a spot placed on a slab; the room-save gate sees the spot lose its host', () => {
    const solid = roomOf(RECT, { ceilingAreas: [rectArea] });
    const slabbed = roomOf(RECT, { ceilingAreas: [slab(rectArea)] });
    const item = { id: 'g', productId: 'spot', variantId: null, assetVersion: 1, anchor: 'CEILING' as const, position: { x: 2, y: 2.5, z: 1.75 }, rotationY: 0, origin: 'MANUAL' as const };
    const dm = new Map([['spot', dims()]]);
    expect(ceilingRecessCutouts(slabbed, { items: [item] }, dm).size).toBe(0);
    expect(ceilingRecessCutouts(solid, { items: [item] }, dm).get('area:0')?.cutouts).toHaveLength(1);
    const placed = [{ item, id: 'g', anchor: 'CEILING', dims: dims(), corners: [] }] as unknown as Parameters<typeof ceilingRecessIssues>[2];
    expect(ceilingRecessIssues(slabbed, {}, placed).map((i) => i.details?.reason)).toEqual(['recess-slab']);
    expect(ceilingRecessIssues(solid, {}, placed)).toEqual([]);
    const doc = (r: R) => ({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', openings: [], capturedObjects: [], ...r }) as unknown as Parameters<typeof recessDropFailures>[0];
    const scene = { items: [item] } as unknown as Parameters<typeof recessDropFailures>[1];
    expect(recessDropFailures(doc(solid), scene, dm).size).toBe(0);
    expect(recessDropFailures(doc(slabbed), scene, dm).get('g')?.reason).toBe('recess-slab');
  });
});

describe('LV-8d-3 CLOUD preset', () => {
  const pr = (extra: Record<string, unknown> = {}) => ({ anchor: [2.5, 2] as Vec2, width: 1.6, depth: 1.2, ...extra });
  const pRoom = (floor: Vec2[] = RECT, ceilingAreas: CeilingArea[] = [], extra: Record<string, unknown> = {}) => ({ floorPolygon: floor, ceilingHeight: H, ceilingAreas, raisedAreas: [], walls: floor.map((_, i) => ({ id: `w${i}` })), ...extra }) as Parameters<typeof generatePreset>[2];

  it('RECT with the defaults: one area, drop 0.30, thickness 0.05, group and preset, valid', () => {
    const out = generatePreset('CLOUD', pr(), pRoom());
    if (!out.ok) throw new Error(out.message);
    expect(out.areas).toHaveLength(1);
    const a = out.areas[0]!;
    expect(a).toMatchObject({ x: 1.7, z: 1.4, width: 1.6, depth: 1.2, elevation: 0.3, thickness: 0.05, groupId: out.groupId });
    expect(a.polygon).toBeUndefined();
    expect(a.preset).toEqual({ kind: 'CLOUD', params: { anchor: [2.5, 2], width: 1.6, depth: 1.2, drop: 0.3, thickness: 0.05, shape: 'RECT' } });
    expect(issues(roomOf(RECT, { ceilingAreas: out.areas }))).toEqual([]);
    expect(areaSlabThickness(a)).toBe(0.05);
  });

  it('ROUND: a 32-gon in the width x depth ellipse, counter-clockwise, bounding box = width x depth, valid, drawn as a slab', () => {
    const out = generatePreset('CLOUD', pr({ shape: 'ROUND', drop: 0.25, thickness: 0.04 }), pRoom());
    if (!out.ok) throw new Error(out.message);
    const a = out.areas[0]!;
    expect(a.polygon).toHaveLength(32);
    expect(a).toMatchObject({ x: 1.7, z: 1.4, width: 1.6, depth: 1.2, elevation: 0.25, thickness: 0.04 });
    expect(polygonArea(a.polygon!)).toBeGreaterThan(Math.PI * 0.8 * 0.6 * 0.98);
    expect(polygonArea(a.polygon!)).toBeLessThan(Math.PI * 0.8 * 0.6);
    const r = roomOf(RECT, { ceilingAreas: out.areas });
    expect(issues(r)).toEqual([]);
    const geo = extrudeRoom(r);
    expect(geo.slabTops).toHaveLength(1);
    expect(geo.droppedCeilingRisers).toHaveLength(32);
  });

  it('on an L room, regenerate replaces the group', () => {
    const first = generatePreset('CLOUD', pr({ anchor: [1.5, 1.2] }), pRoom(L));
    if (!first.ok) throw new Error(first.message);
    const again = generatePreset('CLOUD', pr({ anchor: [1.6, 1.2], thickness: 0.06 }), pRoom(L, first.areas), { groupId: first.groupId, replace: true });
    if (!again.ok) throw new Error(again.message);
    expect(again.areas[0]!.thickness).toBe(0.06);
  });

  it('refuses: CLOUD_AT_WALL (touching, 9 cm, a reflex corner), unknown shape, bad numbers, range, overlap, outside the room', () => {
    const reason = (params: Record<string, unknown>, room = pRoom()) => {
      const out = generatePreset('CLOUD', params, room);
      return out.ok ? 'ok' : out.reason;
    };
    expect(reason(pr({ anchor: [0.8, 2] }))).toBe('CLOUD_AT_WALL'); // touches the wall x = 0
    expect(reason(pr({ anchor: [0.89, 2] }))).toBe('CLOUD_AT_WALL'); // 9 cm
    expect(reason(pr({ anchor: [0.9, 2] }))).toBe('ok'); // 10 cm
    expect(reason(pr({ anchor: [2.5, 2], shape: 'ROUND', width: 4.9, depth: 3.5 }))).toBe('CLOUD_AT_WALL');
    expect(reason(pr({ anchor: [2.0, 2.0], width: 1.9, depth: 0.94 }), pRoom(L))).toBe('CLOUD_AT_WALL'); // 5.8 cm from the reflex corner
    expect(reason(pr({ shape: 'SQUARE' }))).toBe('PRESET_PARAMS_INVALID');
    expect(reason(pr({ thickness: 0 }))).toBe('PRESET_PARAMS_INVALID');
    expect(reason(pr({ width: -1 }))).toBe('PRESET_PARAMS_INVALID');
    expect(reason({ width: 1, depth: 1 })).toBe('PRESET_PARAMS_INVALID');
    expect(reason(pr({ thickness: 0.4, drop: 0.9 }))).toBe('PRESET_AREA_INVALID'); // THICKNESS_RANGE
    expect(reason(pr({ thickness: 0.29, drop: 0.3 }))).toBe('PRESET_AREA_INVALID'); // less than 2 cm of air
    const range = generatePreset('CLOUD', pr({ thickness: 0.29 }), pRoom());
    expect(!range.ok && range.issues?.map((i) => i.reason)).toEqual(['THICKNESS_RANGE']);
    expect(reason(pr({ anchor: [9, 2] }))).toBe('PRESET_AREA_INVALID'); // outside the room
    const other: CeilingArea = { id: 'o', x: 2, z: 1.5, width: 1, depth: 1, elevation: 0.2 };
    const hit = generatePreset('CLOUD', pr(), pRoom(RECT, [other]));
    expect(!hit.ok && hit.issues?.map((i) => i.reason)).toEqual(['SLAB_OVERLAP']);
    const frameHit = generatePreset('CLOUD', pr({ anchor: [1.2, 2], width: 0.8, depth: 1 }), pRoom(RECT, [], { ceilingFrame: { width: 0.9, elevation: 0.15 } }));
    expect(frameHit.ok).toBe(false);
    expect(generatePreset('CLOUD', pr({ anchor: [2.5, 2] }), pRoom(RECT, [], { ceilingFrame: { width: 0.4, elevation: 0.15 } })).ok).toBe(true);
  });
});
