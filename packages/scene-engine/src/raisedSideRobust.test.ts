import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import {
  ceilingAreaOutline,
  chamferGeometry,
  freeEdgeIntervals,
  fullSplitGeometry,
  validateCeilingAreas,
} from './ceilingAreas';
import { extrudeRoom } from './extrude';
import { raisedRiserSegments, stepEdges, wallFloorProfile } from './floorProfile';
import { distanceToBoundary, type Footprint } from './geometry';
import { polygonArea, ensureCounterClockwise } from './polygon';
import { footprintTouchesBothLevels, validateRaisedAreas } from './raisedAreas';

type Raised = RoomDocument['raisedAreas'][number];
type Split = { a: Vec2; b: Vec2; side: 1 | -1 };

const QUAD: Vec2[] = [[0, 0], [6, 1], [5, 5], [-1, 4]];
const L_ROOM: Vec2[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];

function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const snap6 = (p: Vec2): Vec2 => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];

function bbox(polygon: readonly Vec2[]) {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return {
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
  };
}

function roomOf(floorPolygon: Vec2[], raisedAreas: Raised[] = [], extra: Partial<RoomDocument> = {}): RoomDocument {
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_POLYGON',
    originClass: 'C',
    floorPolygon,
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas,
    ceilingAreas: [],
    ...extra,
  } as RoomDocument;
}

/** Valid random splits: both pieces of real size and the cut ends away from every room corner. */
function randomSplits(floor: Vec2[], seed: number, count: number) {
  const rand = rng(seed);
  const xs = floor.map((p) => p[0]);
  const zs = floor.map((p) => p[1]);
  const out: { split: Split; cut: [Vec2, Vec2]; polygon: Vec2[] }[] = [];
  let guard = 0;
  while (out.length < count && guard++ < 20000) {
    const a: Vec2 = [
      Math.min(...xs) + rand() * (Math.max(...xs) - Math.min(...xs)),
      Math.min(...zs) + rand() * (Math.max(...zs) - Math.min(...zs)),
    ];
    const angle = rand() * Math.PI;
    const split: Split = {
      a,
      b: [a[0] + Math.cos(angle), a[1] + Math.sin(angle)],
      side: rand() < 0.5 ? 1 : -1,
    };
    const r = deriveSplitRegion(floor, split);
    if (!r.ok || polygonArea(r.polygon) < 0.3 || r.restArea < 0.3) continue;
    if (r.cut.some((c) => floor.some((v) => Math.hypot(v[0] - c[0], v[1] - c[1]) < 0.05))) continue;
    out.push({ split, cut: r.cut, polygon: r.polygon });
  }
  return out;
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  return distanceToBoundary(p, [a, b, a]);
}

describe('a raised side snapped to 1e-6 (LV-4m)', () => {
  it('draws one riser along the cut and keeps the STEP spans (rotated room repro)', () => {
    const split: Split = { a: [1, 1], b: [4, 3], side: 1 };
    const r = deriveSplitRegion(QUAD, split);
    if (!r.ok) throw new Error(r.reason);
    const polygon = r.polygon.map(snap6);
    const area: Raised = { id: 'side', ...bbox(polygon), elevation: 0.3, polygon, split };
    const room = roomOf(QUAD, [area]);
    const cutLength = Math.hypot(r.cut[1][0] - r.cut[0][0], r.cut[1][1] - r.cut[0][1]);
    const edges = stepEdges(room);
    expect(edges).toHaveLength(1);
    expect(Math.hypot(edges[0]!.b[0] - edges[0]!.a[0], edges[0]!.b[1] - edges[0]!.a[1])).toBeCloseTo(cutLength, 4);
    expect(validateRaisedAreas(room)).toEqual([]);
  });

  for (const [name, floor, seed] of [
    ['rotated quad', QUAD, 11],
    ['L-room', L_ROOM, 22],
  ] as const) {
    it(`over 100 random lines in the ${name}: valid, one riser = the cut, STEP on exactly the two walls met`, () => {
      const ccw = ensureCounterClockwise(floor);
      for (const { split, cut, polygon: exact } of randomSplits(floor, seed, 100)) {
        const polygon = exact.map(snap6);
        const area: Raised = { id: 'side', ...bbox(polygon), elevation: 0.3, polygon, split };
        const room = roomOf(floor, [area]);
        const label = JSON.stringify(split);
        expect(validateRaisedAreas(room), label).toEqual([]);
        const cutLength = Math.hypot(cut[1][0] - cut[0][0], cut[1][1] - cut[0][1]);
        const risers = raisedRiserSegments(ccw, room.raisedAreas);
        expect(risers, label).toHaveLength(1);
        expect(risers[0]!.to - risers[0]!.from, label).toBeCloseTo(cutLength, 4);
        expect(stepEdges(room), label).toHaveLength(1);
        expect(extrudeRoom(room).raisedRisers, label).toHaveLength(1);
        const met = ccw.flatMap((p, i) =>
          cut.some((c) => distToSegment(c, p, ccw[(i + 1) % ccw.length]!) < 1e-6) ? [i] : [],
        );
        const stepWalls = ccw.flatMap((_, i) =>
          wallFloorProfile(room, i).spans.some((s) => s.kind === 'STEP') ? [i] : [],
        );
        expect(stepWalls, label).toEqual(met);
        for (const i of stepWalls) {
          expect(wallFloorProfile(room, i).spans.filter((s) => s.kind === 'STEP'), label).toHaveLength(1);
        }
      }
    });
  }
});

describe('a ceiling split snapped to 1e-6 in the rotated room', () => {
  const split: Split = { a: [1, 1], b: [4, 3], side: 1 };
  const r = deriveSplitRegion(QUAD, split);
  if (!r.ok) throw new Error(r.reason);
  const polygon = r.polygon.map(snap6);
  const cutLength = Math.hypot(r.cut[1][0] - r.cut[0][0], r.cut[1][1] - r.cut[0][1]);
  const base = { id: 'c', ...bbox(polygon), elevation: 0.3, polygon, split } as CeilingArea;
  const ceilingRoom = (area: CeilingArea) => roomOf(QUAD, [], { ceilingAreas: [area] });

  it('is valid and has free edges only along the cut', () => {
    expect(validateCeilingAreas(ceilingRoom(base))).toEqual([]);
    const free = freeEdgeIntervals(ensureCounterClockwise(QUAD), ensureCounterClockwise(ceilingAreaOutline(base)));
    const total = free.reduce((s, e) => s + e.free.reduce((t, f) => t + (f.to - f.from), 0), 0);
    expect(total).toBeCloseTo(cutLength, 4);
    expect(extrudeRoom(ceilingRoom(base)).droppedCeilingRisers).toHaveLength(1);
  });
  it('accepts CHAMFER (one band) and FULL', () => {
    const chamfer: CeilingArea = { ...base, transition: { kind: 'CHAMFER', run: 0.3 } };
    expect(validateCeilingAreas(ceilingRoom(chamfer))).toEqual([]);
    const g = chamferGeometry(QUAD, chamfer, 0.3);
    expect(g.ok && g.freeEdge.filter(Boolean).length).toBe(1);
    const full: CeilingArea = { ...base, transition: { kind: 'FULL' } };
    expect(validateCeilingAreas(ceilingRoom(full))).toEqual([]);
    expect(fullSplitGeometry(QUAD, full, 2.7).ok).toBe(true);
  });
});

describe('footprintTouchesBothLevels: 2 mm depth rule', () => {
  const big = (polygon: boolean): Raised => ({
    id: 'r',
    x: 0,
    z: 0,
    width: 10,
    depth: 10,
    elevation: 0.3,
    ...(polygon && {
      polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] as Vec2[],
      split: { a: [0, 5], b: [10, 5], side: 1 as const },
    }),
  });
  const touches = (fp: Footprint, polygon = true) => footprintTouchesBothLevels({ raisedAreas: [big(polygon)] }, fp);
  const fp = (cx: number, cz: number, width: number, depth: number, rotationY = 0): Footprint => ({
    cx,
    cz,
    width,
    depth,
    rotationY,
  });

  it('a long thin item over the line by 10 cm and by 1 cm straddles', () => {
    expect(touches(fp(-0.1 + 1.5, 5, 3, 0.05))).toBe(true);
    expect(touches(fp(-0.01 + 1.5, 5, 3, 0.05))).toBe(true);
  });
  it('a 4 m item 2.5 mm over straddles, 1.5 mm over does not', () => {
    expect(touches(fp(-0.0025 + 2, 5, 4, 4))).toBe(true);
    expect(touches(fp(-0.0015 + 2, 5, 4, 4))).toBe(false);
    expect(touches(fp(10 + 0.0015 - 2, 5, 4, 4))).toBe(false);
  });
  it('a 0.4 m square 3 mm over straddles, 1.5 mm over does not', () => {
    expect(touches(fp(-0.003 + 0.2, 5, 0.4, 0.4))).toBe(true);
    expect(touches(fp(-0.0015 + 0.2, 5, 0.4, 0.4))).toBe(false);
  });
  it('wholly on either side is false', () => {
    expect(touches(fp(5, 5, 1, 1))).toBe(false);
    expect(touches(fp(-5, 5, 1, 1))).toBe(false);
  });
  it('agrees with the rectangle path on 200 random footprints (axis-aligned region)', () => {
    const rand = rng(7);
    for (let i = 0; i < 200; i++) {
      const width = 0.2 + rand() * 2;
      const depth = 0.2 + rand() * 2;
      const rotationY = i % 2 === 0 ? 0 : rand() * Math.PI;
      let cx: number;
      let cz: number;
      if (i % 3 === 0 && rotationY === 0) {
        // Near the left edge, within ±5 mm of flush, from either side.
        cx = (rand() < 0.5 ? width / 2 : -width / 2) + (rand() - 0.5) * 0.01;
        cz = 1 + rand() * 8;
      } else {
        cx = rand() * 14 - 2;
        cz = rand() * 14 - 2;
      }
      const f = fp(cx, cz, width, depth, rotationY);
      expect(touches(f, true), JSON.stringify(f)).toBe(touches(f, false));
    }
  });
});
