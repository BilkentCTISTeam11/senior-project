import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { validateCeilingAreas } from './ceilingAreas';
import { CEILING_VERTEX_BUDGET } from './areaLimits';
import { RECT_5X4, room, vLine } from './areaTestKit';

/** LV-8b step 2: the validator for ceiling areas with holes (rings). One test per code. */
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const OUTER = rect(0.5, 0.5, 4.5, 3.5);
const ring = (holes: Vec2[][], extra: Partial<CeilingArea> = {}): CeilingArea => ({
  id: 'ring', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.3, polygon: OUTER, holes, ...extra,
});
const codes = (areas: CeilingArea[], caps = {}) => validateCeilingAreas(room(RECT_5X4, { ceilingAreas: areas }), caps).map((i) => i.code);
const HOLE = rect(1.5, 1.2, 3.5, 2.8);

describe('validateCeilingAreas: rings (LV-8b)', () => {
  it('a valid ring validates in either hole winding; CEILING_HOLES_UNSUPPORTED is retired at the shipped caps', () => {
    expect(codes([ring([HOLE])])).toEqual([]);
    expect(codes([ring([[...HOLE].reverse()])])).toEqual([]);
    expect(codes([ring([HOLE])], { ceilingMax: 64 })).toEqual([]);
  });

  it('an injected cap of 1 (or allowCeilingHoles: false) keeps CEILING_HOLES_UNSUPPORTED', () => {
    expect(codes([ring([HOLE])], { ceilingMax: 1 })).toEqual(['CEILING_HOLES_UNSUPPORTED']);
    expect(codes([ring([HOLE])], { allowCeilingHoles: false })).toEqual(['CEILING_HOLES_UNSUPPORTED']);
  });

  it('CEILING_HOLE_INVALID: more than 8 holes, fewer than 3 or more than 32 vertices, not simple, outside, touching the outline, overlapping, touching each other', () => {
    const small = (i: number): Vec2[] => rect(0.8 + (i % 5) * 0.7, 0.9 + Math.floor(i / 5) * 1.0, 1.2 + (i % 5) * 0.7, 1.3 + Math.floor(i / 5) * 1.0);
    expect(codes([ring(Array.from({ length: 9 }, (_, i) => small(i)))])).toEqual(['CEILING_HOLE_INVALID']);
    expect(codes([ring(Array.from({ length: 8 }, (_, i) => small(i)))])).toEqual([]);
    expect(codes([ring([[[1.5, 1.2], [3.5, 2.8]] as unknown as Vec2[]])])).toEqual(['CEILING_HOLE_INVALID']); // 2 vertices
    const circle33: Vec2[] = Array.from({ length: 33 }, (_, i) => [2.5 + 0.5 * Math.cos(-(i / 33) * 2 * Math.PI), 2 + 0.5 * Math.sin(-(i / 33) * 2 * Math.PI)]);
    expect(codes([ring([circle33])])).toEqual(['CEILING_HOLE_INVALID']);
    expect(codes([ring([circle33.slice(0, 32)])])).toEqual([]);
    expect(codes([ring([[[1.5, 1.2], [3.5, 2.8], [3.5, 1.2], [1.5, 2.8]]])])).toEqual(['CEILING_HOLE_INVALID']); // bow-tie
    expect(codes([ring([rect(0.4, 1, 1.5, 2)])])).toEqual(['CEILING_HOLE_INVALID']); // pokes out of the outline
    expect(codes([ring([rect(0.51, 1, 1.5, 2)])])).toEqual(['CEILING_HOLE_INVALID']); // 1 cm from the outline (< 2 cm)
    expect(codes([ring([rect(0.52, 1, 1.5, 2)])])).toEqual([]); // 2 cm
    expect(codes([ring([rect(1, 1, 2, 2), rect(1.5, 1.5, 2.5, 2.5)])])).toEqual(['CEILING_HOLE_INVALID']); // overlap
    expect(codes([ring([rect(1, 1, 2, 2), rect(2, 1, 3, 2)])])).toEqual(['CEILING_HOLE_INVALID']); // touch
    expect(codes([ring([rect(1, 1, 2, 2), rect(2.01, 1, 3, 2)])])).toEqual(['CEILING_HOLE_INVALID']); // 1 cm apart (< 2 cm)
    expect(codes([ring([rect(1, 1, 2, 2), rect(2.02, 1, 3, 2)])])).toEqual([]); // 2 cm apart
  });

  it('the net area (outline minus holes) must be at least 0.05 m2', () => {
    const wide = ring([rect(0.52, 0.52, 4.48, 3.48)]); // leaves a 2 cm frame: ~0.9 m2 net, fine
    expect(codes([wide])).toEqual([]);
    const tiny: CeilingArea = { id: 't', x: 1, z: 1, width: 0.3, depth: 0.3, elevation: 0.2, polygon: rect(1, 1, 1.3, 1.3), holes: [rect(1.02, 1.02, 1.28, 1.28)] };
    expect(codes([tiny])).toEqual(['CEILING_HOLE_INVALID']); // 0.09 - 0.0676 = 0.0224 m2
  });

  it('CEILING_SHAPE_CONFLICT: holes with split or bandSplit, or without a polygon', () => {
    expect(codes([ring([HOLE], { split: { ...vLine(2, -1) } })])).toContain('CEILING_SHAPE_CONFLICT');
    expect(codes([ring([HOLE], { bandSplit: { first: vLine(1, -1), second: vLine(3, 1) } })])).toContain('CEILING_SHAPE_CONFLICT');
    expect(codes([{ id: 'r', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.3, holes: [HOLE] }])).toEqual(['CEILING_SHAPE_CONFLICT']);
  });

  it('a ring cannot slope (CEILING_TRANSITION_INVALID)', () => {
    expect(codes([ring([HOLE], { transition: { kind: 'CHAMFER', run: 0.2 } })])).toEqual(['CEILING_TRANSITION_INVALID']);
  });

  it('hole vertices count in the 2048 vertex budget', () => {
    const many = Array.from({ length: 8 }, (_, i) => rect(0.8 + (i % 4) * 0.9, 1 + Math.floor(i / 4) * 1.2, 1.2 + (i % 4) * 0.9, 1.5 + Math.floor(i / 4) * 1.2));
    const filler = Array.from({ length: 63 }, (_, i) => ({ id: `f${i}`, x: 0, z: 0, width: 0.1, depth: 0.1, elevation: 0.1, polygon: Array.from({ length: 32 }, (_, k) => [0.1 + 0.05 * Math.cos((k / 32) * 2 * Math.PI), 0.1 + 0.05 * Math.sin((k / 32) * 2 * Math.PI)]) as Vec2[] }));
    expect(CEILING_VERTEX_BUDGET).toBe(2048);
    const over = [ring(many), ...filler]; // 64 areas, 2052 corners
    expect(codes(over)).toContain('TOO_MANY_CEILING_AREAS');
  });

  it('headroom against a raised platform: a platform wholly inside a ring hole raises no conflict; one under the ring does', () => {
    const platformInHole: RaisedArea = { id: 'p', x: 2, z: 1.5, width: 1, depth: 1, elevation: 0.9 };
    const platformUnderRing: RaisedArea = { id: 'q', x: 0.6, z: 0.6, width: 0.6, depth: 0.6, elevation: 0.9 };
    const withRaised = (p: RaisedArea) => validateCeilingAreas(room(RECT_5X4, { ceilingAreas: [ring([HOLE])], raisedAreas: [p] }), {}).map((i) => i.code);
    expect(withRaised(platformInHole)).toEqual([]); // 2.7 - 0.9 = 1.8 headroom in the hole, 1.5 under the ring would conflict
    expect(withRaised(platformUnderRing)).toEqual(['CEILING_FLOOR_HEADROOM_CONFLICT']);
  });

  it('perf: 64 ceiling areas with 8 rings of 8 holes validate within the 8a budget (80 ms, x3 on CI)', () => {
    const areas: CeilingArea[] = [];
    for (let r = 0; r < 8; r++) {
      const holes = Array.from({ length: 8 }, (_, i) => rect(0.3 + (i % 4) * 0.55, 0.3 + Math.floor(i / 4) * 0.4 + r, 0.7 + (i % 4) * 0.55, 0.6 + Math.floor(i / 4) * 0.4 + r));
      areas.push({ id: `ring${r}`, x: 0.1, z: 0.1 + r * 1.0, width: 2.4, depth: 0.95, elevation: 0.2, polygon: rect(0.1, 0.1 + r * 1.0, 2.5, 1.05 + r * 1.0), holes });
    }
    for (let i = 0; i < 56; i++) areas.push({ id: `c${i}`, x: 3 + (i % 8) * 0.25, z: 0.1 + Math.floor(i / 8) * 0.5, width: 0.2, depth: 0.4, elevation: 0.1 });
    const r = { floorPolygon: [[0, 0], [6, 0], [6, 9], [0, 9]] as Vec2[], ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: areas, ceilingFrame: undefined };
    const t0 = performance.now();
    const issues = validateCeilingAreas(r, {});
    const ms = performance.now() - t0;
    expect(issues.map((i) => i.code)).toEqual([]);
    expect(ms).toBeLessThan(80 * (process.env.CI ? 3 : 1) * 5); // the 8a bounds are the target x 5 (areas.performance.test.ts)
  });
});
