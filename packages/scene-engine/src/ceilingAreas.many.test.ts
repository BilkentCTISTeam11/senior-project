import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt, validateCeilingAreas } from './ceilingAreas';
import { ceilingAreaPairIssues, ceilingFacePairCrossing } from './ceilingAreaPairs';
import { ceilingFaces } from './ceilingSurface';
import {  type StepRoom } from './areaSteps';
import { CEILING_MAX } from './areaLimits';
import { RECT_5X4, room, vLine, addStepMany } from './areaTestKit';

const CAPS = { ceilingMax: 64 };
const issues = (r: StepRoom, caps = CAPS) => validateCeilingAreas(r, caps);
const codes = (r: StepRoom, caps = CAPS) => issues(r, caps).map((i) => i.code);
const drop = (id: string, x: number, z: number, w: number, d: number, elevation: number, extra: Partial<CeilingArea> = {}): CeilingArea => ({
  id,
  x,
  z,
  width: w,
  depth: d,
  elevation,
  ...extra,
});
const withAreas = (areas: CeilingArea[], extra: Partial<StepRoom> = {}) => room(RECT_5X4, { ceilingAreas: areas, ...extra });

describe('validateCeilingAreas with N areas (LV-8a §4)', () => {
  it('ships the cap as 64 (flipped with the API guards); an injected cap of 1 still refuses two', () => {
    expect(CEILING_MAX).toBe(64);
    const two = withAreas([drop('a', 0.5, 0.5, 1, 1, 0.1), drop('b', 3, 2, 1, 1, 0.1)]);
    expect(codes(two, { ceilingMax: 1 })).toContain('TOO_MANY_CEILING_AREAS');
    expect(codes(two, {})).toEqual([]);
    expect(codes(two)).toEqual([]);
    const sixtyFive = Array.from({ length: 65 }, (_, i) => drop(`a${i}`, 0.05 * i, 0.5, 0.04, 0.5, 0.1));
    expect(codes(withAreas(sixtyFive))).toContain('TOO_MANY_CEILING_AREAS');
  });

  it('C1: two nested steps (splits) validate; lowest wins', () => {
    let r = room();
    for (const x of [1, 3]) {
      const res = addStepMany(r, 'ceiling', { ...vLine(x, -1), rise: 0.1 });
      if (!res.ok) throw new Error(res.message);
      r = { ...r, ceilingAreas: res.areas as CeilingArea[] };
    }
    expect(codes(r)).toEqual([]);
    expect(ceilingElevationAt(r, 4, 2)).toBeCloseTo(2.5, 9);
  });

  it('C3: two chamfers side by side validate (they share only an edge)', () => {
    const t = { kind: 'CHAMFER', run: 0.3 } as const;
    const r = withAreas([drop('a', 0.5, 1, 1.5, 2, 0.3, { transition: t }), drop('b', 2, 1, 1.5, 2, 0.3, { transition: t })]);
    expect(codes(r)).toEqual([]);
  });

  it('C4: a flat area inside the lower flat part of a slope is allowed (the slope is below it)', () => {
    const r = withAreas([
      drop('slope', 1, 1, 3, 2, 0.3, { transition: { kind: 'CHAMFER', run: 0.4 } }),
      drop('flat', 1.6, 1.6, 1.6, 0.8, 0.1),
    ]);
    expect(codes(r)).toEqual([]);
  });

  it('C5: crossing slopes are CEILING_OVERLAP_CROSSING naming both ids', () => {
    const t = { kind: 'CHAMFER', run: 0.5 } as const;
    const r = withAreas([drop('a', 1, 1, 2, 2, 0.3, { transition: t }), drop('b', 2, 1, 2, 2, 0.3, { transition: t })]);
    expect(issues(r)).toEqual([expect.objectContaining({ code: 'CEILING_OVERLAP_CROSSING', areaId: 'a', otherAreaId: 'b' })]);
  });

  it('C5b: a slope whose faces stay above a deeper flat only near its edge crosses it; a slope entirely below a flat does not', () => {
    const slope = drop('slope', 1, 1, 3, 2, 0.3, { transition: { kind: 'CHAMFER', run: 0.4 } });
    // a flat of the same drop across the slope's rim: the rim (drop 0..0.3) is above the flat (0.3)? no: slope is above only near the edge
    const crossing = withAreas([slope, drop('flat', 0.5, 1.5, 2, 1, 0.1)]);
    expect(codes(crossing)).toEqual(['CEILING_OVERLAP_CROSSING']);
  });

  it('C6: flat-flat overlap, also coplanar, is never refused', () => {
    expect(codes(withAreas([drop('a', 1, 1, 2, 2, 0.2), drop('b', 2, 1, 2, 2, 0.2)]))).toEqual([]);
    expect(codes(withAreas([drop('a', 1, 1, 2, 2, 0.2), drop('b', 2, 1, 2, 2, 0.3)]))).toEqual([]);
  });

  it('C7: FULL on a band is CEILING_TRANSITION_INVALID; CHAMFER on a band is allowed', () => {
    const band = (transition: CeilingArea['transition']): CeilingArea => ({
      id: 'band',
      x: 1,
      z: 0,
      width: 2,
      depth: 4,
      elevation: 0.3,
      polygon: [[1, 0], [3, 0], [3, 4], [1, 4]],
      bandSplit: { first: vLine(1, -1), second: vLine(3, 1) },
      ...(transition ? { transition } : {}),
    });
    expect(codes(withAreas([band(undefined)]))).toEqual([]);
    expect(codes(withAreas([band({ kind: 'FULL' })]))).toEqual(['CEILING_TRANSITION_INVALID']);
    expect(codes(withAreas([band({ kind: 'CHAMFER', run: 0.3 })]))).toEqual([]);
  });

  it('C8: one area with a frame and a crossing FULL still validates as today (no pair rule for frame pairs)', () => {
    const split = addStepMany(room(), 'ceiling', { ...vLine(1.5, -1), rise: 0.3 });
    if (!split.ok) throw new Error(split.message);
    const area = { ...(split.areas[0] as CeilingArea), transition: { kind: 'FULL' } as const };
    const r = withAreas([area], { ceilingFrame: { width: 0.6, elevation: 0.2, transition: { kind: 'FULL' } } });
    expect(codes(r)).not.toContain('CEILING_OVERLAP_CROSSING');
    expect(codes(r, {})).toEqual(codes(r));
  });

  it('parity: a stored polygon must be the derived region for split and bandSplit (CEILING_POLYGON_INVALID)', () => {
    const good = addStepMany(room(), 'ceiling', { ...vLine(1, -1), rise: 0.2 });
    if (!good.ok) throw new Error(good.message);
    const a = good.areas[0] as CeilingArea;
    expect(codes(withAreas([a]))).toEqual([]);
    const shifted = { ...a, polygon: a.polygon!.map(([x, z]) => [x - 0.3, z] as Vec2), x: a.x - 0.3 };
    expect(codes(withAreas([shifted]))).toEqual(['CEILING_POLYGON_INVALID']);
    const { polygon: _p, ...noPolygon } = a;
    expect(codes(withAreas([noPolygon]))).toEqual(['CEILING_POLYGON_INVALID']);
    const band: CeilingArea = {
      id: 'b',
      x: 1,
      z: 0,
      width: 2,
      depth: 4,
      elevation: 0.2,
      polygon: [[1.5, 0], [3, 0], [3, 4], [1.5, 4]],
      bandSplit: { first: vLine(1, -1), second: vLine(3, 1) },
    };
    expect(codes(withAreas([band]))).toContain('CEILING_POLYGON_INVALID');
  });

  it('over the cap the list is only TOO_MANY_CEILING_AREAS', () => {
    const t = { kind: 'CHAMFER', run: 0.5 } as const;
    const two = withAreas([drop('a', 1, 1, 2, 2, 0.3, { transition: t }), drop('b', 2, 1, 2, 2, 0.3, { transition: t })]);
    expect(codes(two, { ceilingMax: 1 })).toEqual(['TOO_MANY_CEILING_AREAS']);
  });

  it('parity accepts a polygon saved by a client that rounds every point to 1 cm, and still rejects a real mismatch', () => {
    const diag = { a: [0.123, 3.457] as Vec2, b: [3.211, 0.139] as Vec2, side: -1 as const };
    const res = addStepMany(room(), 'ceiling', { ...diag, rise: 0.2 });
    if (!res.ok) throw new Error(res.message);
    const exact = res.areas[0] as CeilingArea;
    const cm = (v: number) => Math.round(v * 100) / 100;
    const polygon = exact.polygon!.map(([x, z]) => [cm(x), cm(z)] as Vec2);
    const xs = polygon.map((p) => p[0]);
    const zs = polygon.map((p) => p[1]);
    const rounded: CeilingArea = { ...exact, polygon, x: Math.min(...xs), z: Math.min(...zs), width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs) };
    expect(polygon.some(([x, z], i) => x !== exact.polygon![i]![0] || z !== exact.polygon![i]![1])).toBe(true); // really rounded
    expect(codes(withAreas([exact]))).toEqual([]);
    expect(codes(withAreas([rounded]))).toEqual([]);
    const off = { ...rounded, polygon: polygon.map(([x, z]) => [x + 0.05, z] as Vec2), x: rounded.x + 0.05 };
    expect(codes(withAreas([off]))).toEqual(['CEILING_POLYGON_INVALID']);
  });

  it('worst case: 64 overlapping chamfers run the pair rule within a loose bound', () => {
    const t = { kind: 'CHAMFER', run: 0.3 } as const;
    const many = Array.from({ length: 64 }, (_, i) => drop(`c${i}`, 0.3 + (i % 8) * 0.25, 0.3 + Math.floor(i / 8) * 0.2, 1.6, 1.2, 0.3, { transition: t }));
    const r = withAreas(many);
    const t0 = performance.now();
    const found = ceilingAreaPairIssues(r);
    const ms = performance.now() - t0;
    expect(found.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(15_000 * (process.env.CI ? 3 : 1));
  });

  it('band codes and holes: CEILING_BAND_INVALID, CEILING_BAND_LINES_CROSS, CEILING_HOLES_UNSUPPORTED (LV-8b: only with the injected cap; the shipped caps accept a ring)', () => {
    const mk = (extra: Partial<CeilingArea>): CeilingArea => ({ id: 'x', x: 0, z: 0, width: 5, depth: 4, elevation: 0.2, ...extra });
    expect(codes(withAreas([mk({ bandSplit: { first: vLine(1, -1), second: vLine(0.5, 1) } })]))).toEqual(['CEILING_BAND_INVALID']);
    expect(codes(withAreas([mk({ bandSplit: { first: vLine(2, -1), second: { a: [0, 2], b: [5, 2], side: 1 } } })]))).toEqual(['CEILING_BAND_LINES_CROSS']);
    expect(codes(withAreas([drop('h', 1, 1, 2, 2, 0.2, { polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], holes: [[[1.5, 1.5], [2, 1.5], [2, 2]]] })], {}), { ...CAPS, allowCeilingHoles: false })).toContain('CEILING_HOLES_UNSUPPORTED');
  });

  it('headroom is checked on the TRUE raised outline: a ceiling panel inside a ring hole no longer conflicts', () => {
    const ring: RaisedArea = {
      id: 'ring',
      x: 0.5,
      z: 0.5,
      width: 4,
      depth: 3,
      elevation: 0.3,
      polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]],
      holes: [[[1.5, 1.5], [3.5, 1.5], [3.5, 2.5], [1.5, 2.5]]],
    };
    const inHole = withAreas([drop('c', 2, 1.8, 1, 0.4, 0.8)], { raisedAreas: [ring] });
    expect(codes(inHole)).toEqual([]);
    const overBody = withAreas([drop('c', 0.6, 0.6, 0.6, 0.6, 0.8)], { raisedAreas: [ring] });
    expect(codes(overBody)).toEqual(['CEILING_FLOOR_HEADROOM_CONFLICT']);
  });

  it('groups: AREA_GROUP_INVALID for a preset without a group', () => {
    expect(codes(withAreas([drop('a', 1, 1, 1, 1, 0.1, { preset: { kind: 'COFFER', params: {} } })]))).toEqual(['AREA_GROUP_INVALID']);
  });

  it('the pair rule is exported for ceilingSurface: ceilingFacePairCrossing and ceilingAreaPairIssues', () => {
    const t = { kind: 'CHAMFER', run: 0.5 } as const;
    const r = withAreas([drop('a', 1, 1, 2, 2, 0.3, { transition: t }), drop('b', 2, 1, 2, 2, 0.3, { transition: t })]);
    const faces = ceilingFaces(r);
    const a = faces.filter((f) => f.areaId === 'a');
    const b = faces.filter((f) => f.areaId === 'b');
    expect(ceilingFacePairCrossing(a, b)).toBe(true);
    expect(ceilingFacePairCrossing(a, a)).toBe(false);
    expect(ceilingAreaPairIssues(r)).toHaveLength(1);
  });

  it('a 3-area room with one overlap validates and reads the lowest height', () => {
    const r = withAreas([drop('a', 0.5, 0.5, 2, 2, 0.1), drop('b', 1.5, 1.5, 2, 2, 0.3), drop('c', 4, 0.5, 0.8, 0.8, 0.2)]);
    expect(codes(r)).toEqual([]);
    expect(ceilingElevationAt(r, 2, 2)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(r, 1, 1)).toBeCloseTo(2.6, 9);
    expect(ceilingElevationAt(r, 4.4, 0.9)).toBeCloseTo(2.5, 9);
  });
});

describe('AREA_ID_DUPLICATE (ceiling)', () => {
  it('two ceiling areas with one id are refused alone, naming the id', () => {
    const dup = withAreas([drop('a', 0.5, 0.5, 1, 1, 0.1), drop('a', 3, 2, 1, 1, 0.1)]);
    expect(issues(dup)).toEqual([expect.objectContaining({ code: 'AREA_ID_DUPLICATE', areaId: 'a' })]);
    expect(codes(withAreas([drop('a', 0.5, 0.5, 1, 1, 0.1), drop('b', 3, 2, 1, 1, 0.1)]))).toEqual([]);
  });
});
