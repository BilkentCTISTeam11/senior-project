import { describe, expect, it } from 'vitest';
import { surfaceSupport } from './surfaceSupport';
import type { Footprint } from './geometry';
import fixtures from './fixtures/surface-support.json';

const host: Footprint = { cx: 0, cz: 0, width: 2, depth: 2, rotationY: 0 };
const guest: Footprint = { ...host, width: 0.2, depth: 0.2 };
const query = (map: unknown, g = guest, h = host, bottom = 0, height = 1) =>
  surfaceSupport(h, bottom, height, map, g);
const map = (max: (number | null)[]) => ({
  n: 2,
  min: max.map((v) => (v === null ? null : 0)),
  max,
});
const fixture = (name: string) => fixtures.fixtures.find((f) => f.name === name)!.heightMap;

describe('surface support geometry and exact tolerances', () => {
  it('uses bounds with nonzero bottom and inverse-transforms rotated host and guest', () => {
    const theta = Math.PI / 3;
    const h = { ...host, cx: 3, cz: 4, rotationY: theta };
    const g = {
      ...guest,
      cx: 3 + 0.7 * Math.cos(theta),
      cz: 4 - 0.7 * Math.sin(theta),
      rotationY: theta + 0.2,
    };
    expect(query(null, g, h, 0.15)).toEqual({ supported: true, topY: 1.15, source: 'bounds' });
    expect(query(null, { ...g, cx: 4.6 })).toMatchObject({ supported: false });
  });
  it('accepts exactly 2cm overhang but blocks just over; requires actual positive overlap', () => {
    expect(query(null, { ...guest, cx: 0.92 })).toMatchObject({ supported: true });
    expect(query(null, { ...guest, cx: 0.92001 })).toEqual({
      supported: false,
      reason: 'footprint',
    });
    expect(query(null, { ...guest, cx: 1.01, width: 0.01 })).toEqual({
      supported: false,
      reason: 'no-support',
    });
    expect(query(null, { ...guest, cx: 1.005, width: 0.01 })).toEqual({
      supported: false,
      reason: 'no-support',
    });
  });
  it('uses positive-area cells, ignoring boundary-only contact and AABB-only diagonal cells', () => {
    expect(query(map([1, null, null, null]), { ...guest, cx: -0.1, cz: -0.1 })).toMatchObject({
      supported: true,
    });
    expect(query(map([1, null, null, null]), { ...guest, cx: -0.099 })).toMatchObject({
      reason: 'hole',
    });
    // Its AABB reaches the null (++ quadrant), but the actual narrow diagonal does not.
    expect(
      query(map([1, 1, 1, null]), {
        ...guest,
        width: 1,
        depth: 0.1,
        rotationY: Math.PI / 4,
        cx: -0.1,
        cz: -0.1,
      }),
    ).toMatchObject({ supported: true });
    expect(
      query(map([1, 1, 1, null]), {
        ...guest,
        width: 1,
        depth: 0.1,
        rotationY: Math.PI / 4,
        cx: 0.1,
        cz: 0.1,
      }),
    ).toMatchObject({ supported: false, reason: 'hole' });
    const diagonal = {
      ...guest,
      width: 1,
      depth: 0.1,
      rotationY: Math.PI / 4,
      cx: -0.45,
      cz: -0.45,
    };
    expect(query(map([1, null, null, null]), diagonal)).toMatchObject({ supported: true });
    expect(query(map([1, null, null, null]), { ...diagonal, cx: -0.1 })).toMatchObject({
      reason: 'hole',
    });
  });
  it('pins 2cm flatness and retains millimetre outward rounding', () => {
    expect(query(map([1, 0.98, 1, 1]))).toMatchObject({ supported: true, topY: 1 });
    expect(query(map([1, 0.97999, 1, 1]))).toMatchObject({ reason: 'uneven' });
    expect(query({ n: 1, min: [-0.001], max: [1.001] })).toEqual({
      supported: true,
      topY: 1.001,
      source: 'heightMap',
    });
    expect(query({ n: 1, min: [-1e-8], max: [-1e-8] })).toMatchObject({ supported: true, topY: 0 });
  });
  it('uses the actual worker raster, including shelf height, holes and unevenness', () => {
    expect(query(fixture('table'))).toMatchObject({ topY: 1, source: 'heightMap' });
    expect(query(fixture('shelf'))).toMatchObject({ topY: 0.5 });
    expect(query(fixture('holed'))).toMatchObject({ reason: 'hole' });
    expect(query(fixture('uneven'), { ...guest, width: 1 })).toMatchObject({ reason: 'uneven' });
    expect(fixture('holed').max.some((v) => v === null)).toBe(true);
  });
  it.each([
    null,
    [],
    {},
    { n: 0 },
    { n: 65 },
    { n: 1e100 },
    { n: 1.5 },
    { n: 1, min: [null], max: [1] },
    { n: 1, min: [0], max: [null] },
    { n: 1, min: ['0'], max: [1] },
    { n: 1, min: [0], max: ['1'] },
    { n: 1, min: [NaN], max: [1] },
    { n: 1, min: [0], max: [Infinity] },
    { n: 1, min: [1], max: [0.999999999] },
    { n: 1, min: [-0.00101], max: [1] },
    { n: 1, min: [-0.001], max: [-0.00001] },
    { n: 1, min: [0], max: [1.00101] },
    { n: 1, min: Array(1), max: [1] },
    { n: 1, min: [undefined], max: [1] },
    { n: 1, min: [0, 0], max: [1] },
  ])('falls back for whole invalid map %j', (value) => {
    expect(query(value)).toEqual({ supported: true, topY: 1, source: 'bounds' });
  });
  it('validates remote cells before deciding fallback; valid all-null support never falls back', () => {
    expect(
      query({ n: 2, min: [0, 0, 0, 2], max: [0.5, 0.5, 0.5, 1] }, { ...guest, cx: -0.5, cz: -0.5 }),
    ).toEqual({ supported: true, topY: 1, source: 'bounds' });
    expect(query(map([null, null, null, null]))).toMatchObject({ reason: 'hole' });
    expect(query({ n: 64, min: Array(4096).fill(0), max: Array(4096).fill(1) })).toMatchObject({
      supported: true,
    });
  });
  it.each([
    { width: 0 },
    { depth: -1 },
    { rotationY: NaN },
    { cx: Infinity },
    { width: 1e-12 },
    { cx: 1e300, cz: 1e300 },
    { width: 1e308, depth: 1e308 },
  ])('rejects nonfinite/degenerate computed footprints %j', (patch) => {
    expect(query(null, { ...guest, ...patch })).toMatchObject({ supported: false });
    expect(query(null, guest, { ...host, ...patch })).toMatchObject({ supported: false });
  });
  it('rejects nonfinite/overflowing topY even from individually finite values', () => {
    expect(query(null, guest, host, Number.MAX_VALUE, Number.MAX_VALUE)).toMatchObject({
      reason: 'geometry',
    });
    expect(query(null, guest, host, NaN)).toMatchObject({ reason: 'geometry' });
  });
});
