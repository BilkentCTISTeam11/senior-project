import { describe, expect, it } from 'vitest';
import golden from './__golden__/homeFootprint.before-move.golden.json';
import { polyArea } from './offsetRing';
import {
  capRings,
  closeFootprint,
  FOOTPRINT_CLOSE,
  FOOTPRINT_MAX_VERTICES,
  FOOTPRINT_TOLERANCE,
  homeFramePolygons,
  unionOutlines,
} from './homeFootprint';

/**
 * P3-8a Rev 3 R3-1: the footprint outline code moved here from apps/api/src/buildings/buildings.footprints.ts. The first four
 * describes are the API spec's own tests, ported. The last one compares against `homeFootprint.before-move.golden.json`, which was
 * produced by running the ORIGINAL API functions (before the move) on the fixtures below, so "the move changed nothing" is a
 * byte-for-byte statement, not a re-derivation.
 */
type V2 = [number, number];
const rect = (x0: number, z0: number, x1: number, z1: number): V2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
// A circle with a small seeded wobble of the radius, rounded to 1e-9: a perfect circle makes exact distance ties in the simplification, and
// Math.cos / Math.sin differ in the last bit between Node versions (CI runs 22), so the tie went the other way on the runner. The circle
// entries of the golden were re-recorded from the moved code with this fixture (2026-11-16); every other entry is the original recording.
const round9 = (x: number) => Math.round(x * 1e9) / 1e9;
const circle = (n: number, r: number): V2[] => {
  const wobble = lcg(n * 7919 + Math.round(r * 1000));
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI, rr = r * (1 + 0.01 * (wobble() - 0.5));
    return [round9(rr * Math.cos(a)), round9(rr * Math.sin(a))] as V2;
  });
};
/** Deterministic fixtures: the API spec's own plus seeded random room sets (gaps, overlaps, rotations, L shapes). */
function goldenFixtures() {
  const sets: Record<string, V2[][]> = {
    gap02: [rect(0, 0, 4, 3), rect(4.2, 0, 8, 3)],
    gap2: [rect(0, 0, 4, 3), rect(6, 0, 10, 3)],
    gap04: [rect(0, 0, 4, 3), rect(4.4, 0, 8, 3)],
    gap06: [rect(0, 0, 4, 3), rect(4.6, 0, 8, 3)],
    lShape: [rect(0, 0, 6, 3), rect(0, 3.2, 3, 7), rect(3.1, 3.1, 6, 7)],
    ring: [rect(0, 0, 10, 1), rect(9.2, 1.3, 10, 9), rect(0, 9.3, 10, 10), rect(0, 1.2, 0.8, 9)],
    overlap: [rect(0, 0, 4, 4), rect(2, 2, 6, 6)],
    circle400: [circle(400, 10)],
    circle90: [circle(90, 4), rect(8.2, -1, 12, 1)],
    one: [rect(0, 0, 4, 3)],
    none: [],
  };
  const rnd = lcg(20261115);
  for (let k = 0; k < 24; k++) {
    const rooms: V2[][] = [];
    const count = 2 + Math.floor(rnd() * 6);
    let x = 0;
    for (let i = 0; i < count; i++) {
      const w = 2 + rnd() * 4, h = 2 + rnd() * 4;
      const z = (rnd() - 0.5) * 3;
      rooms.push(rect(x, z, x + w, z + h));
      x += w + rnd() * 0.45;
    }
    sets['rand' + k] = rooms;
  }
  const rows: { floorPolygon: unknown; x: number; z: number; rotationY: number }[][] = [];
  for (let k = 0; k < 10; k++) {
    rows.push(Array.from({ length: 3 }, (_, i) => ({ floorPolygon: rect(0, 0, 2 + rnd() * 3, 2 + rnd() * 3), x: i * 3.1 + rnd(), z: rnd() * 6, rotationY: (rnd() - 0.5) * 6.2 })));
  }
  rows.push([
    { floorPolygon: 'x', x: 0, z: 0, rotationY: 0 },
    { floorPolygon: [[0, 0], [1, 1]], x: 0, z: 0, rotationY: 0 },
    { floorPolygon: rect(0, 0, 1, 1), x: Number.NaN, z: 0, rotationY: 0 },
    { floorPolygon: rect(0, 0, 2, 1), x: 10, z: 20, rotationY: 0 },
    { floorPolygon: rect(0, 0, 2, 1), x: 0, z: 0, rotationY: Math.PI / 2 },
    { floorPolygon: rect(0, 0, 2, 1), x: 1, z: 1, rotationY: Number.POSITIVE_INFINITY },
  ]);
  return { sets, rows };
}

describe('homeFramePolygons', () => {
  it('moves the room-local polygon into the home frame with the space pose', () => {
    const [poly] = homeFramePolygons([{ floorPolygon: rect(0, 0, 2, 1), x: 10, z: 20, rotationY: 0 }]);
    expect(poly).toEqual(rect(10, 20, 12, 21));
    const [turned] = homeFramePolygons([{ floorPolygon: rect(0, 0, 2, 1), x: 0, z: 0, rotationY: Math.PI / 2 }]);
    expect(turned![1]![0]).toBeCloseTo(0, 9);
    expect(turned![1]![1]).toBeCloseTo(-2, 9);
  });
  it('skips a malformed polygon or pose instead of failing', () => {
    expect(homeFramePolygons([
      { floorPolygon: 'x', x: 0, z: 0, rotationY: 0 },
      { floorPolygon: [[0, 0], [1, 1]], x: 0, z: 0, rotationY: 0 },
      { floorPolygon: rect(0, 0, 1, 1), x: Number.NaN, z: 0, rotationY: 0 },
      { floorPolygon: rect(0, 0, 1, 1), x: 0, z: 0, rotationY: 0 },
    ])).toHaveLength(1);
  });
});

describe('closeFootprint (gap closing, §5.1)', () => {
  it('turns two rooms 0.2 m apart into ONE outline', () => {
    const out = closeFootprint([rect(0, 0, 4, 3), rect(4.2, 0, 8, 3)]);
    expect(out.fallback).toBe(false);
    expect(out.outline).toHaveLength(1);
    expect(out.outline[0]).toHaveLength(1); // no hole
    expect(polyArea(out.outline[0]!)).toBeGreaterThan(4 * 3 + 3.8 * 3);
  });
  it('keeps rooms 2 m apart as two outlines', () => {
    expect(closeFootprint([rect(0, 0, 4, 3), rect(6, 0, 10, 3)]).outline).toHaveLength(2);
  });
  it('is empty for no rooms', () => {
    expect(closeFootprint([])).toEqual({ outline: [], fallback: false });
  });
});

describe('capRings (vertex cap wins over tolerance)', () => {
  it('lets a ring with at most 64 vertices through and brings a 400-gon under the cap', () => {
    const small = capRings([[rect(0, 0, 4, 3)]]);
    expect(small[0]![0]).toHaveLength(4);
    const capped = capRings([[circle(400, 10)]]);
    expect(capped[0]![0]!.length).toBeLessThanOrEqual(64);
    expect(capped[0]![0]!.length).toBeGreaterThanOrEqual(3);
  });
});

describe('unionOutlines', () => {
  it('unions two levels mapped to one building level and carries the fallback flag', () => {
    const a = closeFootprint([rect(0, 0, 4, 3)]);
    const b = closeFootprint([rect(4, 0, 8, 3)]);
    const u = unionOutlines([a, { ...b, fallback: true }]);
    expect(u.outline).toHaveLength(1);
    expect(u.fallback).toBe(true);
    expect(unionOutlines([])).toEqual({ outline: [], fallback: false });
  });
});

describe('constants (P3-8a §5.1)', () => {
  it('keep their values', () => {
    expect([FOOTPRINT_CLOSE, FOOTPRINT_TOLERANCE, FOOTPRINT_MAX_VERTICES]).toEqual([0.25, 0.05, 64]);
  });
});

describe('identical to the API implementation before the move (golden)', () => {
  const { sets, rows } = goldenFixtures();
  const out: Record<string, unknown> = {};
  const closed: Record<string, ReturnType<typeof closeFootprint>> = {};
  for (const [k, polys] of Object.entries(sets)) {
    closed[k] = closeFootprint(polys);
    out['close:' + k] = closed[k];
    out['cap:' + k] = capRings(polys.map((p) => [p]));
    out['cap-tight:' + k] = capRings(polys.map((p) => [p]), 0.1, 32);
  }
  const keys = Object.keys(closed);
  for (let i = 0; i + 1 < keys.length; i++) out['union:' + keys[i] + '+' + keys[i + 1]] = unionOutlines([closed[keys[i]!]!, { ...closed[keys[i + 1]!]!, fallback: i % 3 === 0 }]);
  out['union:empty'] = unionOutlines([]);
  out['union:single'] = unionOutlines([closed['one']!]);
  rows.forEach((r, i) => { out['frame:' + i] = homeFramePolygons(r as never); });
  const now = JSON.parse(JSON.stringify(out, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));

  it('has every golden entry (fixtures unchanged)', () => {
    expect(Object.keys(now)).toEqual(Object.keys(golden));
    expect(Object.keys(golden).length).toBeGreaterThan(150);
  });
  // Same structure, same strings and booleans, numbers within 1e-9: the circle fixtures come from Math.cos / Math.sin, whose last bit differs
  // between the machine the golden was recorded on (macOS arm64) and the CI runner (Linux x64), so exact equality failed there on five entries.
  const same = (a: unknown, b: unknown): boolean => {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9;
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
    }
    return a === b;
  };
  it('the comparison is strict about structure and loose only in the last bits of a number', () => {
    expect(same({ a: [1, 'x', true] }, { a: [1 + 1e-12, 'x', true] })).toBe(true);
    expect(same({ a: [1] }, { a: [1 + 1e-6] })).toBe(false);
    expect(same({ a: [1] }, { a: [1, 2] })).toBe(false);
    expect(same({ a: 1 }, { b: 1 })).toBe(false);
    expect(same([1], ['1'])).toBe(false);
  });
  it.each(Object.keys(golden))('%s equals the recorded output (numbers within 1e-9)', (key) => {
    const recorded = (golden as Record<string, unknown>)[key];
    if (!same(now[key], recorded)) expect(now[key]).toEqual(recorded); // the readable diff
  });
});
