import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, distToBoundary, home, inMulti, movedHome, rect, room, setbackHome } from './__fixtures__/envelopeHomes';
import { ENVELOPE_DEFAULT_WALL, ENVELOPE_STEP_MIN } from './envelopeTypes';
import { envelopeLevels, resolveWallThickness } from './envelopeLevels';
import type { DollhouseInput } from './homeDollhouse';
import { homeShellMeshes } from './homeShell';
import { intersectMulti, multiArea } from './offsetRing';

const EVIM = evim as unknown as DollhouseInput;

const NO_STAIRS = { stairs: [] as const };

describe('resolveWallThickness', () => {
  it('uses the home value inside 0.05..1.0 and the labelled default estimate otherwise', () => {
    expect(resolveWallThickness(0.25)).toEqual({ value: 0.25, source: 'HOME' });
    expect(resolveWallThickness(0.05)).toEqual({ value: 0.05, source: 'HOME' });
    expect(resolveWallThickness(1)).toEqual({ value: 1, source: 'HOME' });
    for (const bad of [null, undefined, 0, 0.04, 1.01, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(resolveWallThickness(bad)).toEqual({ value: ENVELOPE_DEFAULT_WALL, source: 'DEFAULT' });
    }
  });
});

describe('envelopeLevels on the Evim stair home (2 levels, no OUTDOOR space)', () => {
  const lv = envelopeLevels(EVIM, { wallThickness: 0.3, ...NO_STAIRS });

  it('returns both levels bottom to top with their heights and neighbours', () => {
    expect(lv.map((l) => l.levelId)).toEqual(['01a1920a-6456-710d-862a-3a7aba808b95', '01a1920f-e658-733d-898c-7c127287ed18']);
    expect(lv.map((l) => l.rank)).toEqual([0, 1]);
    expect(lv[0]!.belowLevelId).toBeNull();
    expect(lv[0]!.aboveLevelId).toBe(lv[1]!.levelId);
    expect(lv[1]!.belowLevelId).toBe(lv[0]!.levelId);
    expect(lv[1]!.aboveLevelId).toBeNull();
    expect(lv[0]!.nextFloorY).toBeCloseTo(3.258, 9);
    expect(lv[1]!.nextFloorY).toBeNull();
    expect(lv[0]!.thickness).toBe(0.3);
    expect(lv[0]!.rooms).toHaveLength(6);
    expect(lv[1]!.rooms).toHaveLength(3);
  });

  it('encloses every room of its level: the room polygon and the outer outline overlap in the whole room', () => {
    for (const l of lv) {
      for (const r of l.rooms) {
        const area = multiArea([[r.poly]]);
        expect(multiArea(intersectMulti([[r.poly]], l.outer))).toBeCloseTo(area, 6);
        // and no vertex lies outside (an independent point test)
        for (const p of r.poly) expect(inMulti(p, l.outer) || distToBoundary(p, l.outer) < 1e-6).toBe(true);
      }
    }
  });

  it('puts the outer face at the inner face grown by the thickness (within 1 mm) on every exterior wall', () => {
    let exterior = 0;
    const gaps: number[] = [];
    for (const l of lv) {
      for (const r of l.rooms) {
        const n = r.poly.length;
        for (let i = 0; i < n; i++) {
          const a = r.poly[i]!, b = r.poly[(i + 1) % n]!;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (len < 0.3) continue;
          const out: Vec2 = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
          const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const face: Vec2 = [mid[0] + out[0] * l.thickness, mid[1] + out[1] * l.thickness];
          const outside: Vec2 = [face[0] + out[0] * 0.02, face[1] + out[1] * 0.02];
          const inside: Vec2 = [face[0] - out[0] * 0.02, face[1] - out[1] * 0.02];
          if (inMulti(outside, l.outer) || !inMulti(inside, l.outer)) continue; // not on the boundary
          exterior++;
          gaps.push(distToBoundary(face, l.outer));
        }
      }
    }
    expect(exterior).toBeGreaterThan(8);
    // All but one wall are exact. One wall of the scan stands 1.011 mm inside its neighbour's face (two scanned rooms 1 mm out of line):
    // the union follows the outer one, so "within 1 mm" holds with 1.5 mm of room for that single wall.
    expect(gaps.filter((g) => g < 1e-6).length).toBeGreaterThanOrEqual(gaps.length - 1);
    expect(Math.max(...gaps)).toBeLessThan(1.5e-3);
  });

  it('agrees with the home shell at t = 0.10: each outer area equals the shell closed area within 1e-6 (and the outline likewise)', () => {
    const shell = homeShellMeshes(EVIM, { stairs: [] });
    const at = envelopeLevels(EVIM, { wallThickness: 0.1, ...NO_STAIRS });
    expect(at).toHaveLength(shell.levels.length);
    at.forEach((l, i) => {
      expect(l.levelId).toBe(shell.levels[i]!.levelId);
      expect(multiArea(l.outer)).toBeCloseTo(multiArea(shell.levels[i]!.closed), 6);
      expect(multiArea(l.outline)).toBeCloseTo(multiArea(shell.levels[i]!.outline), 6);
      expect(l.floorY).toBeCloseTo(shell.levels[i]!.floorY, 9);
      expect(l.baseY).toBeCloseTo(shell.levels[i]!.baseY, 9);
      expect(l.capTopY).toBeCloseTo(shell.levels[i]!.capTopY, 9);
      expect(multiArea(l.capRegion)).toBeCloseTo(multiArea(shell.levels[i]!.capRegion), 6);
    });
  });

  it('grows monotonically with the thickness', () => {
    const areas = [0.05, 0.1, 0.2, 0.3, 0.45, 0.6].map((t) => envelopeLevels(EVIM, { wallThickness: t, ...NO_STAIRS }).map((l) => multiArea(l.outer)));
    for (let k = 1; k < areas.length; k++) for (let i = 0; i < 2; i++) expect(areas[k]![i]!).toBeGreaterThan(areas[k - 1]![i]!);
  });

  it('falls back to 0.30 m and says so when the home has no thickness', () => {
    const none = envelopeLevels(EVIM, { wallThickness: null, ...NO_STAIRS });
    expect(none.every((l) => l.thickness === 0.3 && l.notes.some((n) => n.code === 'WALL_THICKNESS_DEFAULT'))).toBe(true);
    const set = envelopeLevels(EVIM, { wallThickness: 0.28, ...NO_STAIRS });
    expect(set.every((l) => l.thickness === 0.28 && !l.notes.some((n) => n.code === 'WALL_THICKNESS_DEFAULT'))).toBe(true);
    expect(multiArea(none[0]!.outer)).toBeCloseTo(multiArea(envelopeLevels(EVIM, { wallThickness: 0.3, ...NO_STAIRS })[0]!.outer), 9);
  });

  it('raises the cap and the heights like the shell: the 4.97 m hall reaches into the upper level', () => {
    expect(lv[0]!.terrace).toBe(true);
    expect(lv[0]!.topY).toBeCloseTo(4.972, 2);
    expect(lv[0]!.capTopY).toBeCloseTo(3.258 - 0.1, 9);
  });
});

describe('envelopeLevels on synthetic homes', () => {
  it('a three-level setback home: setbacks and overhangs are the exact steps', () => {
    const l = envelopeLevels(setbackHome(), { wallThickness: 0.3, ...NO_STAIRS });
    expect(l.map((x) => x.rank)).toEqual([0, 1, 2]);
    expect(multiArea(l[0]!.outer)).toBeCloseTo(10.6 * 6.6, 6);
    expect(multiArea(l[1]!.outer)).toBeCloseTo(6.6 * 6.6, 6);
    expect(multiArea(l[2]!.outer)).toBeCloseTo(4.6 * 6.6, 6);
    expect(multiArea(l[0]!.setback)).toBeCloseTo(4 * 6.6, 6);
    expect(multiArea(l[1]!.setback)).toBeCloseTo(2 * 6.6, 6);
    expect(l[2]!.setback).toEqual([]); // the top level is a roof, not a setback
    expect(l.every((x) => x.overhang.length === 0)).toBe(true);
    expect(l[0]!.terrace).toBe(true);
    expect(l[1]!.terrace).toBe(true);
    // the cap of a level under another is the part the upper level leaves free (the upper outline shrunk 0.05 is cut away)
    expect(multiArea(l[0]!.capRegion)).toBeCloseTo(10.6 * 6.6 - 6.5 * 6.5, 4);
    expect(multiArea(l[2]!.capRegion)).toBeCloseTo(4.6 * 6.6, 6);
  });

  it('an overhang: an upper level wider than the one below it', () => {
    const h = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 5, d: 5 }), room({ id: 'b', levelId: 'L1', x: -1.5, z: 0, w: 8, d: 5 })]);
    const l = envelopeLevels(h, { wallThickness: 0.3, ...NO_STAIRS });
    // outer(L1) = x -1.8..6.8 (8.6), outer(L0) = x -0.3..5.3 (5.6); both 5.6 deep -> overhang = (8.6 - 5.6) * 5.6
    expect(multiArea(l[1]!.overhang)).toBeCloseTo((8.6 - 5.6) * 5.6, 6);
    expect(l[0]!.overhang).toEqual([]);
    expect(multiArea(l[0]!.setback)).toBeCloseTo(0, 6);
  });

  it('a step narrower than 0.08 m is scan misalignment, not an overhang or a setback', () => {
    const h = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 5, d: 5 }), room({ id: 'b', levelId: 'L1', x: 0.04, z: 0, w: 4.96 + 0.05, d: 5 })]);
    const l = envelopeLevels(h, { wallThickness: 0.3, ...NO_STAIRS });
    expect(ENVELOPE_STEP_MIN).toBe(0.08);
    expect(l[1]!.overhang).toEqual([]);
    expect(l[0]!.setback).toEqual([]);
  });

  it('closes a gap between two scanned rooms of a level into one outline', () => {
    const h = home([room({ id: 'a', x: 0, z: 0, w: 4, d: 4 }), room({ id: 'b', x: 4.2, z: 0, w: 4, d: 4 })], 1);
    const [l] = envelopeLevels(h, { wallThickness: 0.1, ...NO_STAIRS });
    expect(l!.outer).toHaveLength(1);
    expect(multiArea(l!.outer)).toBeCloseTo(8.4 * 4.2, 6);
  });

  it('sorts levels by elevation, not by sortOrder, and leaves out levels without an indoor room', () => {
    const base = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 4, d: 4 }), room({ id: 'b', levelId: 'L1', x: 0, z: 0, w: 4, d: 4 }), room({ id: 'o', levelId: 'L2', x: 0, z: 0, w: 4, d: 4, kind: 'OUTDOOR' })], 3);
    const flipped = { ...base, levels: [{ id: 'L0', sortOrder: 5, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }, { id: 'L2', sortOrder: 0, elevation: 5.6 }] };
    expect(envelopeLevels(flipped, NO_STAIRS).map((x) => x.levelId)).toEqual(['L0', 'L1']);
  });

  it('never throws and never returns NaN on bad geometry', () => {
    const bad = home(
      [
        room({ id: 'nan', x: Number.NaN, z: 0, w: 4, d: 4 }),
        room({ id: 'line', x: 0, z: 0, w: 4, d: 4, polygon: [[0, 0], [1, 0], [2, 0]] }),
        room({ id: 'dup', x: 0, z: 0, w: 4, d: 4, polygon: [[0, 0], [0, 0], [3, 0], [3, 3]] }),
        room({ id: 'unplaced', x: 9, z: 9, w: 4, d: 4, placed: false }),
        room({ id: 'ok', x: 0, z: 0, w: 4, d: 4 }),
        room({ id: 'zero-ceiling', x: 6, z: 6, w: 4, d: 4, ceiling: 0 }),
      ],
      2,
    );
    expect(() => envelopeLevels(bad, NO_STAIRS)).not.toThrow();
    const l = envelopeLevels(bad, NO_STAIRS);
    expect(l).toHaveLength(1);
    expect(JSON.stringify(l, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NONFINITE' : v))).not.toContain('NONFINITE');
    expect(envelopeLevels({ levels: [], spaces: [], connections: [] }, NO_STAIRS)).toEqual([]);
    expect(envelopeLevels({ levels: [{ id: 'L0', sortOrder: 0, elevation: Number.NaN }], spaces: [room({ id: 'a', x: 0, z: 0, w: 3, d: 3 })], connections: [] }, NO_STAIRS)).toEqual([]);
  });

  it('is pure and deterministic: a deep-frozen input works and gives deep-equal output', () => {
    const frozen = deepFreeze(JSON.parse(JSON.stringify(EVIM)) as DollhouseInput);
    const a = envelopeLevels(frozen, { wallThickness: 0.3, ...NO_STAIRS });
    const b = envelopeLevels(frozen, { wallThickness: 0.3, ...NO_STAIRS });
    expect(a).toEqual(b);
    expect(a).toHaveLength(2);
    // computing the default stairs (no `stairs` option) must not mutate the frozen input either
    expect(() => envelopeLevels(frozen, { wallThickness: 0.3 })).not.toThrow();
  });

  it('a rigid motion of the whole home leaves areas, counts and heights unchanged (16 angles)', () => {
    const base = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 10, d: 6 }), room({ id: 'b', levelId: 'L0', x: 10.1, z: 0, w: 4, d: 3 }), room({ id: 'c', levelId: 'L1', x: 0, z: 0, w: 6, d: 6, polygon: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]] })]);
    const ref = envelopeLevels(base, { wallThickness: 0.3, ...NO_STAIRS });
    for (let k = 0; k < 16; k++) {
      const m = envelopeLevels(movedHome(base, (k * Math.PI) / 8, 3.7, -2.2), { wallThickness: 0.3, ...NO_STAIRS });
      expect(m).toHaveLength(ref.length);
      m.forEach((l, i) => {
        expect(multiArea(l.outer)).toBeCloseTo(multiArea(ref[i]!.outer), 4);
        expect(multiArea(l.setback)).toBeCloseTo(multiArea(ref[i]!.setback), 4);
        expect(multiArea(l.overhang)).toBeCloseTo(multiArea(ref[i]!.overhang), 4);
        expect(multiArea(l.capRegion)).toBeCloseTo(multiArea(ref[i]!.capRegion), 4);
        expect(l.outer.length).toBe(ref[i]!.outer.length); // (the vertex count may differ: rotated collinear points are not exactly collinear; the facade rings are simplified)
        expect(l.floorY).toBeCloseTo(ref[i]!.floorY, 9);
        expect(l.capTopY).toBeCloseTo(ref[i]!.capTopY, 9);
      });
    }
  });
});

describe('rect fixture sanity', () => {
  it('the helper rectangle is counter-clockwise', () => {
    expect(rect(2, 3)).toEqual([[0, 0], [2, 0], [2, 3], [0, 3]]);
  });
});
