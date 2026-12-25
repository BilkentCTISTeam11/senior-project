import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import library from 'polygon-clipping';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { corpusHomes, homePolygon, movedHome } from './__fixtures__/homeCorpus';
import { mpArea } from './__fixtures__/homeOracles';
import pc, { joinNearEdges, straighten } from './polygonClip';

type Pair = [number, number];
type Multi = Pair[][][];
const rect = (x0: number, z0: number, x1: number, z1: number): Pair[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];

afterEach(() => vi.restoreAllMocks());

describe('polygonClip: the results of the library where they are right', () => {
  it('returns the same numbers as the library for clean input', () => {
    const a = [rect(0, 0, 4, 3)], b = [rect(2, 1, 6, 5)];
    expect(pc.union(a, b)).toEqual(library.union(a, b));
    expect(pc.difference(a, b)).toEqual(library.difference(a, b));
    expect(pc.intersection(a, b)).toEqual(library.intersection(a, b));
  });

  it('returns the numbers of the library to 1e-12 m for the floors of the corpus homes as stored', () => {
    // Not to the last digit: coordinates of one axis that differ by float noise (up to 1e-12 m) are made equal first.
    const shape = (mp: Multi) => mp.map((poly) => poly.map((ring) => ring.length));
    let compared = 0;
    for (const h of corpusHomes()) {
      const rooms = h.input.spaces.filter((s) => s.placed && !s.room.invalid).map((s) => [[...homePolygon(s), homePolygon(s)[0]!]] as Pair[][]);
      for (let i = 1; i < rooms.length; i++) {
        const mine = pc.intersection(rooms[i - 1]!, rooms[i]!), theirs = library.intersection(rooms[i - 1]!, rooms[i]!);
        expect(shape(mine), h.id).toEqual(shape(theirs));
        const expected = theirs.flat(3);
        mine.flat(3).forEach((v, k) => expect(Math.abs(v - expected[k]!), h.id).toBeLessThanOrEqual(1e-12));
        compared += expected.length;
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it('handles empty input as the library does', () => {
    const a = [rect(0, 0, 4, 3)];
    expect(pc.intersection(a, [])).toEqual([]);
    expect(pc.difference([], a)).toEqual([]);
    expect(pc.difference(a, [])).toEqual(library.difference(a, []));
    expect(pc.union([], a)).toEqual(library.union([], a));
    expect(pc.union([])).toEqual([]);
  });

  it('refuses coordinates that are not finite, as the library does', () => {
    const bad = [[[0, 0], [Number.NaN, 0], [1, 1], [0, 0]]] as Pair[][];
    expect(() => library.union(bad)).toThrow();
    expect(() => pc.union(bad)).toThrow();
  });
});

describe('polygonClip: edges that are equal up to float noise', () => {
  it('two rooms on one line whose shared corners differ in the last digits: the right union, overlap and remainder', () => {
    // 4 x 6 m and 4 x 5 m, turned by 90 degrees, 3 m of them shared.
    const a: Pair[] = [[3.3, -1.7], [3.3000000000000007, -7.7], [7.300000000000002, -7.7], [7.3, -1.6999999999999993], [3.3, -1.7]];
    const b: Pair[] = [[3.3, 0.30000000000000004], [3.3000000000000007, -4.7], [7.300000000000001, -4.699999999999999], [7.299999999999999, 0.30000000000000066], [3.3, 0.30000000000000004]];
    expect(mpArea(pc.union([a], [b]))).toBeCloseTo(32, 6);
    expect(mpArea(pc.intersection([a], [b]))).toBeCloseTo(12, 6);
    expect(mpArea(pc.difference([a], [b]))).toBeCloseTo(12, 6);
  });

  it('area rules hold for rooms of the corpus in 72 turns: a - b and a and b make up a, a union is at least as large as each part', () => {
    const off: string[] = [];
    for (const h of corpusHomes().filter((x) => /^[eik]-/.test(x.id))) {
      for (let deg = 5; deg <= 360; deg += 5) {
        const spaces = movedHome(h.input, { theta: (deg * Math.PI) / 180, dx: 3.3, dz: -1.7 }).spaces;
        const rooms = spaces.map((s) => [[...homePolygon(s), homePolygon(s)[0]!]] as Pair[][]);
        for (let i = 0; i < rooms.length; i++) {
          for (let j = i + 1; j < rooms.length; j++) {
            const a = rooms[i]!, b = rooms[j]!;
            const A = mpArea([a]), B = mpArea([b]);
            const I = mpArea(pc.intersection(a, b)), D = mpArea(pc.difference(a, b)), U = mpArea(pc.union(a, b));
            if (Math.abs(I + D - A) > 1e-3 || Math.abs(U + I - A - B) > 1e-3 || U < Math.max(A, B) - 1e-3) off.push(`${h.id} ${deg} ${i}/${j}`);
          }
        }
      }
    }
    expect(off).toEqual([]);
  });

  it('an error of the library on the input as given is answered from the joined input', () => {
    const real = library.union.bind(library);
    // The joined input is in whole micrometres, the input as given in metres.
    const spy = vi.spyOn(library, 'union').mockImplementation((...g) => {
      if (Math.max(...(g.flat(4) as number[])) < 1000) throw new Error('as given');
      return real(...g);
    });
    expect(mpArea(pc.union([rect(0, 0, 4, 3)], [rect(4, 0, 6, 3)]))).toBeCloseTo(18, 5);
    expect(spy).toHaveBeenCalled();
  });

  it('the corners of the input keep their coordinates when the joined result is used', () => {
    const real = library.union.bind(library);
    // The input as given comes first and fails; the joined input is the second call.
    const spy = vi.spyOn(library, 'union').mockImplementationOnce(() => { throw new Error('no result'); }).mockImplementation((...args) => real(...args));
    const a: Pair[] = [[0.12345678, 0.1], [4.00000049, 0.1], [4.00000049, 3.3333333], [0.12345678, 3.3333333]];
    const [polygon] = pc.union([[...a, a[0]!]]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(polygon![0]!.slice(0, -1)).toEqual(expect.arrayContaining(a));
    expect(polygon![0]).toHaveLength(5);
  });

  it('throws an ordinary error when both runs fail', () => {
    vi.spyOn(library, 'union').mockImplementation(() => { throw new Error('no result'); });
    expect(() => pc.union([rect(0, 0, 4, 3)], [rect(4, 0, 6, 3)])).toThrow('no result');
  });
});

describe('polygonClip: the steps', () => {
  it('joinNearEdges makes near-equal corners one corner and puts a corner beside an edge on it', () => {
    const { geoms: [a, b], near } = joinNearEdges([[rect(0, 0, 4, 3)], [rect(4 + 1e-9, 1, 6, 2)]])!;
    expect(near).toBe(true);
    expect(a![0]![0]).toEqual([[0, 0], [4e6, 0], [4e6, 1e6], [4e6, 2e6], [4e6, 3e6], [0, 3e6], [0, 0]]);
    expect(b![0]![0]![0]).toEqual([4e6, 1e6]);
  });

  it('input without near-equal corners or edges is computed once; shared corners and corners exactly on an edge are not near', () => {
    const spy = vi.spyOn(library, 'union');
    pc.union([rect(0, 0, 4, 3)], [rect(4, 0, 6, 3)], [rect(4, 3, 5, 6)]);
    expect(spy).toHaveBeenCalledTimes(1);
    pc.union([rect(0, 0, 4, 3)], [rect(4 + 1e-9, 0, 6, 3)]);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('float noise along an axis is taken out and the operation is computed once', () => {
    const spy = vi.spyOn(library, 'union');
    const r = pc.union([rect(0, 0, 3.3, 3)], [rect(3.3 + 2e-15, 1, 6, 2)]);
    expect(3.3 + 2e-15).not.toBe(3.3);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(r).toHaveLength(1);
    expect(mpArea(r)).toBeCloseTo(9.9 + 2.7, 12);
  });

  it('an edge almost along an axis counts as near: the overlap of two rooms turned by half a turn is found', () => {
    const a: Pair[] = [[3.3, -1.7], [-2.7, -1.7000000000000015], [-2.7, -5.700000000000002], [3.3000000000000007, -5.7], [3.3, -1.7]];
    const b: Pair[] = [[-1.8000000000000012, -8.799999999999999], [2.4, -8.799999999999999], [2.4, -5.800000000000001], [5.3999999999999995, -5.799999999999999], [5.3999999999999995, -1.5999999999999996], [-1.8000000000000003, -1.6], [-1.8000000000000012, -8.799999999999999]];
    expect(joinNearEdges([[a], [b]])!.near).toBe(true);
    expect(mpArea(pc.intersection([a], [b]))).toBeCloseTo(5.1 * 4, 6);
  });

  it('straighten drops corners on a straight line, keeps the others and the first corner', () => {
    expect(straighten([[0, 0], [2, 1e-6], [4, 0], [4, 3], [0, 3], [0, 0]])).toEqual([[0, 0], [4, 0], [4, 3], [0, 3], [0, 0]]);
    const tri: Pair[] = [[0, 0], [4, 0], [0, 3], [0, 0]];
    expect(straighten(tri)).toEqual(tri);
    // A corner a tenth of a millimetre off the line is a real one.
    expect(straighten([[0, 0], [2, 1e-4], [4, 0], [4, 3], [0, 0]])).toHaveLength(5);
  });
});

describe('the step limit of the library', () => {
  const MESSAGE = 'Unable to order the segments of the SweepLine tree.';

  it('is in both builds of the installed library', () => {
    const dist = dirname(createRequire(import.meta.url).resolve('polygon-clipping'));
    for (const file of ['polygon-clipping.cjs.js', 'polygon-clipping.esm.js']) {
      expect(readFileSync(join(dist, file), 'utf8').split(MESSAGE), file).toHaveLength(3);
    }
  });

  it.each(['union', 'difference', 'intersection'] as const)('%s: its error is answered from the joined input, and thrown when that fails too', (op) => {
    const a = [rect(0, 0, 4, 3)], b = [rect(2, 1, 6, 5)];
    const expected = mpArea(library[op](a, b));
    const real = library[op].bind(library);
    const spy = vi.spyOn(library, op).mockImplementationOnce(() => { throw new Error(MESSAGE); }).mockImplementation((...g) => real(...g));
    expect(mpArea(pc[op](a, b))).toBeCloseTo(expected, 5);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockImplementation(() => { throw new Error(MESSAGE); });
    expect(() => pc[op](a, b)).toThrow(MESSAGE);
  });
});

describe('polygonClip is the only way to the library', () => {
  it('no source file of the engine imports polygon-clipping directly (tests and fixtures may)', () => {
    const files = (readdirSync(__dirname, { recursive: true }) as string[])
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$|\.d\.ts$|__fixtures__/.test(f) && f !== 'polygonClip.ts');
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => /(from|import|require\()\s*\(?['"]polygon-clipping/.test(readFileSync(join(__dirname, f), 'utf8')))).toEqual([]);
  });
});
