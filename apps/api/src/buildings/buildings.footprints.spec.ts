import { describe, expect, it, vi } from 'vitest';
import { polyArea } from '@keyif/scene-engine';
import { capRings, closeFootprint, FootprintCache, homeFramePolygons, unionOutlines } from './buildings.footprints';

const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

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
    const circle = Array.from({ length: 400 }, (_, i) => [10 * Math.cos((i / 400) * 2 * Math.PI), 10 * Math.sin((i / 400) * 2 * Math.PI)] as [number, number]);
    const capped = capRings([[circle]]);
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

describe('FootprintCache', () => {
  const value = { outline: [], fallback: false };
  it('keys by home, home.updatedAt and home level', () => {
    expect(FootprintCache.key('h', new Date(5), 'l')).toBe('h|5|l');
    expect(FootprintCache.key('h', new Date(6), 'l')).not.toBe(FootprintCache.key('h', new Date(5), 'l'));
  });
  it('computes once per key: a hit does not compute, a new home.updatedAt (a room write) does', async () => {
    const cache = new FootprintCache();
    const compute = vi.fn(async () => value);
    await cache.getOrCompute(FootprintCache.key('h', new Date(1), 'l'), compute);
    await cache.getOrCompute(FootprintCache.key('h', new Date(1), 'l'), compute);
    expect(compute).toHaveBeenCalledTimes(1);
    await cache.getOrCompute(FootprintCache.key('h', new Date(2), 'l'), compute);
    expect(compute).toHaveBeenCalledTimes(2);
    expect(cache.hits).toBe(1);
  });
  it('is size capped: the oldest entry goes first and a touched one stays', () => {
    const cache = new FootprintCache(2);
    cache.set('a', value);
    cache.set('b', value);
    cache.get('a');
    cache.set('c', value);
    expect(cache.size).toBe(2);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(value);
  });
  it('concurrent callers of one key share a single compute; a failed compute is not cached and every waiter sees the error', async () => {
    const cache = new FootprintCache();
    let calls = 0;
    const compute = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return value;
    };
    const [a, b] = await Promise.all([cache.getOrCompute('k', compute), cache.getOrCompute('k', compute)]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    const failing = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      throw new Error('boom');
    };
    const results = await Promise.allSettled([cache.getOrCompute('f', failing), cache.getOrCompute('f', failing)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(2);
    expect(await cache.getOrCompute('f', async () => value)).toBe(value);
  });
  it('holds a richer value than the bare outline (the heights of R3-3), returned as stored', async () => {
    const cache = new FootprintCache<{ outline: never[]; fallback: boolean; heights: { floorY: number; maxCeiling: number } | null }>();
    const rich = { outline: [], fallback: false, heights: { floorY: 0.1, maxCeiling: 2.7 } };
    expect(await cache.getOrCompute('k', async () => rich)).toBe(rich);
    expect(cache.get('k')?.heights).toEqual({ floorY: 0.1, maxCeiling: 2.7 });
  });
});
