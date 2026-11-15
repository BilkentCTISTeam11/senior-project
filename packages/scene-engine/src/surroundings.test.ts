import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, movedHome, room } from './__fixtures__/envelopeHomes';
import type { DollhouseInput } from './homeDollhouse';
import type { MultiPoly2 } from './offsetRing';
import {
  instanceColors, instanceMatrices, mulberry32, seedFromHomeId, sunFromNorth, surroundingsGroundMesh, surroundingsGroundOf, surroundingsInputFor, surroundingsKey,
  surroundingsLayout, surroundingsStats, surroundingsTemplates, SURROUNDINGS_BUDGET, SURROUNDINGS_CONE_HALF_ANGLE_DEG, SURROUNDINGS_CONE_LENGTH, SURROUNDINGS_NEIGHBOUR_CLEARANCE,
  SURROUNDINGS_NEIGHBOUR_GAP, SURROUNDINGS_NEIGHBOUR_HEIGHT_FACTOR, SURROUNDINGS_NEIGHBOUR_SETBACK, SURROUNDINGS_PATH_WIDTH, SURROUNDINGS_STOREY, SURROUNDINGS_TREE_CLEARANCE,
  SURROUNDINGS_TREE_MARGIN, SURROUNDINGS_TREE_SPACING,
  type SurroundingsInput, type SurroundingsLayout, type SurroundingsLod,
} from './surroundings';

const EVIM = evim as unknown as DollhouseInput;

// ---- test oracles (they share no code with the implementation) ----
type P = readonly [number, number];
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const pointSeg = (p: P, a: P, b: P) => {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
};
const segSeg = (a: P, b: P, c: P, d: P) => {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pointSeg(a, c, d), pointSeg(b, c, d), pointSeg(c, a, b), pointSeg(d, a, b));
};
const inPoly = (p: P, ring: readonly P[]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};
const edges = (ring: readonly P[]) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!] as const);
/** Distance between two simple polygons (0 when they overlap). */
const polyDist = (A: readonly P[], B: readonly P[]) => {
  if (A.some((p) => inPoly(p, B)) || B.some((p) => inPoly(p, A))) return 0;
  let best = Infinity;
  for (const [a, b] of edges(A)) for (const [c, d] of edges(B)) best = Math.min(best, segSeg(a, b, c, d));
  return best;
};
const pointPoly = (p: P, ring: readonly P[]) => (inPoly(p, ring) ? 0 : Math.min(...edges(ring).map(([a, b]) => pointSeg(p, a, b))));
const outlineRings = (o: MultiPoly2): P[][] => o.flatMap((poly) => poly) as P[][];
const insideOutline = (p: P, o: MultiPoly2) => outlineRings(o).filter((r) => inPoly(p, r)).length % 2 === 1;
const distOutline = (p: P, o: MultiPoly2) => Math.min(...outlineRings(o).flatMap((r) => edges(r).map(([a, b]) => pointSeg(p, a, b))));
const polyToOutline = (poly: readonly P[], o: MultiPoly2) => Math.min(...outlineRings(o).map((r) => polyDist(poly, r)));
const cone = (e: { point: Vec2; normal: Vec2 }): P[] => {
  const h = (SURROUNDINGS_CONE_HALF_ANGLE_DEG * Math.PI) / 180, [nx, nz] = e.normal;
  const rot = (a: number): P => [(nx * Math.cos(a) - nz * Math.sin(a)) * SURROUNDINGS_CONE_LENGTH, (nx * Math.sin(a) + nz * Math.cos(a)) * SURROUNDINGS_CONE_LENGTH];
  const l = rot(h), r = rot(-h);
  return [[e.point[0], e.point[1]], [e.point[0] + l[0], e.point[1] + l[1]], [e.point[0] + r[0], e.point[1] + r[1]]];
};

// ---- fixtures ----
const RECT: MultiPoly2 = [[[[-6, -3.5], [6, -3.5], [6, 3.5], [-6, 3.5]]]];
/** An L: the part x < 0, z > 0 is missing. The entrance on its inner face looks into the notch. */
const L_SHAPE: MultiPoly2 = [[[[-6, -3.5], [6, -3.5], [6, 3.5], [0, 3.5], [0, 0], [-6, 0]]]];
const ENTRANCE = { point: [1.5, 3.5] as Vec2, normal: [0, 1] as Vec2 };
const input = (o: Partial<SurroundingsInput> = {}): SurroundingsInput => ({
  homeId: 'home-1', outline: RECT, groundY: -0.07, homeHeight: 12, entrance: ENTRANCE, plot: { style: 'SUBURB', seed: 7 }, northAngle: null, lod: 'HIGH', ...o,
});
const STYLES = ['SUBURB', 'VILLAGE', 'CITY'] as const;
const LODS: SurroundingsLod[] = ['LOW', 'HIGH'];

describe('PRNG and seed', () => {
  it('mulberry32 is deterministic and pinned', () => {
    const a = mulberry32(1);
    expect([a(), a(), a()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    expect(mulberry32(123456789)()).toBe(0.2577907438389957);
    const x = mulberry32(5), y = mulberry32(5);
    for (let i = 0; i < 50; i++) { const v = x(); expect(v).toBe(y()); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });

  it('seedFromHomeId is FNV-1a masked to 31 bits, stable, and different ids differ', () => {
    expect(seedFromHomeId('abc')).toBe(0x1a47e90b & 0x7fffffff);
    expect(seedFromHomeId('abc')).toBe(440920331);
    expect(seedFromHomeId('abc')).toBe(seedFromHomeId('abc'));
    expect(seedFromHomeId('abd')).not.toBe(seedFromHomeId('abc'));
    for (const id of ['', 'x', 'a-much-longer-home-identifier-0123456789']) { const s = seedFromHomeId(id); expect(Number.isInteger(s)).toBe(true); expect(s).toBeGreaterThanOrEqual(0); expect(s).toBeLessThan(2 ** 31); }
  });

  it('without a plot the seed is the hash of the home id (and the style SUBURB)', () => {
    const l = surroundingsLayout(input({ plot: null, homeId: 'abc' }));
    expect(l.seed).toBe(440920331);
    expect(l.style).toBe('SUBURB');
    expect(surroundingsLayout(input({ plot: null, homeId: 'abc' }))).toEqual(l);
    expect(surroundingsLayout(input({ plot: null, homeId: 'abd' }))).not.toEqual(l);
  });
});

describe('the sun: sign convention pinned by the spec\'s worked example', () => {
  it('north angle +90 degrees (north on the plan\'s left, -x), sun from the south -> the light comes from +x', () => {
    const s = sunFromNorth(Math.PI / 2)!;
    expect(s.azimuthPlanDeg).toBeCloseTo(90, 9);
    expect(s.elevationDeg).toBe(40);
    expect(s.direction[0]).toBeCloseTo(Math.cos((40 * Math.PI) / 180), 9);
    expect(s.direction[1]).toBeCloseTo(Math.sin((40 * Math.PI) / 180), 9);
    expect(s.direction[2]).toBeCloseTo(0, 9);
  });

  it('north straight up the plan (0): the south sun comes from +z; north -90 degrees: from -x; the vector is a unit vector', () => {
    const z = sunFromNorth(0)!;
    expect(z.azimuthPlanDeg).toBeCloseTo(180, 9);
    expect(z.direction[2]).toBeGreaterThan(0.7);
    expect(Math.abs(z.direction[0])).toBeLessThan(1e-9);
    const m = sunFromNorth(-Math.PI / 2)!;
    expect(m.azimuthPlanDeg).toBeCloseTo(270, 9);
    expect(m.direction[0]).toBeLessThan(-0.7);
    for (const a of [0, 1, 2.5, -3, 7]) expect(Math.hypot(...sunFromNorth(a)!.direction)).toBeCloseTo(1, 9);
  });

  it('no north angle, no sun (the caller keeps today\'s fixed light); the layout carries it', () => {
    expect(sunFromNorth(null)).toBeNull();
    expect(sunFromNorth(undefined)).toBeNull();
    expect(sunFromNorth(Number.NaN)).toBeNull();
    expect(surroundingsLayout(input({ northAngle: null })).sun).toBeNull();
    expect(surroundingsLayout(input({ northAngle: Math.PI / 2 })).sun?.azimuthPlanDeg).toBeCloseTo(90, 9);
  });

  it('the north angle moves only the sun, never a neighbour or a tree', () => {
    const a = surroundingsLayout(input({ northAngle: null })), b = surroundingsLayout(input({ northAngle: 1.2 }));
    expect({ ...a, sun: null }).toEqual({ ...b, sun: null });
  });
});

describe('determinism', () => {
  it('the same input gives a deep-equal layout; a different seed differs (neighbours and trees)', () => {
    const a = surroundingsLayout(input()), b = surroundingsLayout(input());
    expect(a).toEqual(b);
    expect(a.neighbours.length).toBeGreaterThan(0);
    expect(a.trees.length).toBeGreaterThan(0);
    const c = surroundingsLayout(input({ plot: { style: 'SUBURB', seed: 8 } }));
    expect(c.neighbours).not.toEqual(a.neighbours);
    expect(c.trees).not.toEqual(a.trees);
    expect(c.instances).not.toEqual(a.instances);
  });

  it('the style changes the look: city blocks are flat and taller than village houses', () => {
    const city = surroundingsLayout(input({ plot: { style: 'CITY', seed: 3 }, homeHeight: 60 })), village = surroundingsLayout(input({ plot: { style: 'VILLAGE', seed: 3 }, homeHeight: 60 }));
    expect(city.neighbours.every((n) => n.roof === 'FLAT' && n.storeys >= 5)).toBe(true);
    expect(city.instances.neighbourRoofs).toHaveLength(0);
    expect(village.neighbours.every((n) => n.roof === 'GABLE' && n.storeys <= 2)).toBe(true);
    expect(village.instances.neighbourRoofs).toHaveLength(village.neighbours.length);
  });

  it('the key is the same for inputs that make the same layout and differs when the layout would', () => {
    const k = surroundingsKey(input());
    expect(surroundingsKey(input())).toBe(k);
    expect(surroundingsKey(input({ homeHeight: 12.01 }))).toBe(k); // under the 10 cm the layout does not notice
    expect(surroundingsKey(input({ plot: { style: 'SUBURB', seed: 8 } }))).not.toBe(k);
    expect(surroundingsKey(input({ plot: { style: 'CITY', seed: 7 } }))).not.toBe(k);
    expect(surroundingsKey(input({ lod: 'LOW' }))).not.toBe(k);
    expect(surroundingsKey(input({ northAngle: 0.5 }))).not.toBe(k);
    expect(surroundingsKey(input({ outline: L_SHAPE }))).not.toBe(k);
  });
});

describe('a rigid motion of the home moves the whole layout congruently (16 angles)', () => {
  const rot = (p: P, th: number, dx: number, dz: number): Vec2 => [p[0] * Math.cos(th) + p[1] * Math.sin(th) + dx, -p[0] * Math.sin(th) + p[1] * Math.cos(th) + dz];
  const back = (p: P, th: number, dx: number, dz: number): Vec2 => { const x = p[0] - dx, z = p[1] - dz; return [x * Math.cos(th) - z * Math.sin(th), x * Math.sin(th) + z * Math.cos(th)]; };
  const angle = (a: number, b: number) => { const d = (((a - b) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI; return Math.abs(d); };

  /** `moved` is the layout of a home moved by (th, dx, dz); mapped back it must equal `base` (yaws differ by th). */
  const expectCongruent = (base: SurroundingsLayout, moved: SurroundingsLayout, th: number, dx: number, dz: number, tag: string) => {
    expect(moved.neighbours.length, tag).toBe(base.neighbours.length);
    expect(moved.trees.length, tag).toBe(base.trees.length);
    const close = (a: P, b: P, tol = 1e-6) => expect(Math.hypot(a[0] - b[0], a[1] - b[1]), tag).toBeLessThan(tol);
    base.neighbours.forEach((n, i) => {
      const m = moved.neighbours[i]!;
      close(back([m.x, m.z], th, dx, dz), [n.x, n.z]);
      expect([m.w, m.d, m.storeys, m.roof], tag).toEqual([n.w, n.d, n.storeys, n.roof]);
      expect(angle(m.yaw - n.yaw, th), tag).toBeLessThan(1e-6);
      n.corners.forEach((c, j) => close(back(m.corners[j]!, th, dx, dz), c));
    });
    base.trees.forEach((t, i) => {
      const m = moved.trees[i]!;
      close(back([m.x, m.z], th, dx, dz), [t.x, t.z]);
      expect([m.variant, m.scale], tag).toEqual([t.variant, t.scale]);
      expect(angle(m.yaw - t.yaw, th), tag).toBeLessThan(1e-6);
    });
    base.plot!.ring.forEach((c, j) => close(back(moved.plot!.ring[j]!, th, dx, dz), c));
    expect(moved.path === null, tag).toBe(base.path === null);
    base.path?.ring.forEach((c, j) => close(back(moved.path!.ring[j]!, th, dx, dz), c));
    close(back(moved.ground!.center, th, dx, dz), base.ground!.center);
    expect(moved.instances.neighbourBodies.map((i) => i.color), tag).toEqual(base.instances.neighbourBodies.map((i) => i.color));
    expect(moved.fog, tag).toEqual(base.fog);
  };
  const motion = (k: number) => ({ th: (k * Math.PI * 2) / 16 + 0.1, dx: 5 * k - 20, dz: 13 - 3 * k });

  // Without an entrance the front comes from the outline (long axis, sign from its skew): an L is not symmetric, so it is intrinsic.
  for (const [name, outline, entrance] of [['rect', RECT, ENTRANCE], ['L-shape', L_SHAPE, { point: [-3, 0] as Vec2, normal: [0, 1] as Vec2 }], ['L-shape without an entrance', L_SHAPE, null]] as const) {
    it(`${name}: layout of the moved home, moved back, equals the layout of the home`, () => {
      const base = surroundingsLayout(input({ outline, entrance, plot: { style: 'SUBURB', seed: 11 } }));
      expect(base.path === null).toBe(entrance === null);
      expect(base.neighbours.length).toBeGreaterThan(3);
      expect(base.trees.length).toBeGreaterThan(10);
      for (let k = 0; k < 16; k++) {
        const { th, dx, dz } = motion(k);
        const moved = surroundingsLayout(input({
          outline: outline.map((poly) => poly.map((ring) => ring.map((p) => rot(p, th, dx, dz)))),
          entrance: entrance ? { point: rot(entrance.point, th, dx, dz), normal: rot(entrance.normal, th, 0, 0) } : null,
          plot: { style: 'SUBURB', seed: 11 },
        }));
        expectCongruent(base, moved, th, dx, dz, `${name} angle ${k}`);
      }
    });
  }

  // The same through the engine's own path: clipping, the closed outline, facade segments and the entrance, for a home that is MOVED (movedHome).
  const door = (id: string) => ({ id, type: 'DOOR', kind: 'DOOR', wallIndex: 0, width: 1, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'NONE' }) as never;
  const throughEngine = (h: DollhouseInput, th: number, dx: number, dz: number, tag: string) => {
    const g = surroundingsGroundOf(movedHome(h, th, dx, dz), { wallThickness: 0.3 });
    expect(g, tag).not.toBeNull();
    return { g: g!, layout: surroundingsLayout(surroundingsInputFor(g!, { homeId: 'h', plot: { style: 'SUBURB', seed: 21 }, lod: 'HIGH' })) };
  };

  it('the engine path finds the door of a one-room home as the entrance: on the outer face, a unit normal looking outward, at the door\'s place on the wall', () => {
    const h = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, openings: [door('door')] })], 1);
    const { g } = throughEngine(h, 0, 0, 0, 'unmoved');
    expect(g.entrance).not.toBeNull();
    const e = g.entrance!;
    expect(distOutline(e.point, g.outline)).toBeLessThan(1e-6); // on the outline
    expect(Math.hypot(...e.normal)).toBeCloseTo(1, 9);
    expect(insideOutline([e.point[0] + 0.5 * e.normal[0], e.point[1] + 0.5 * e.normal[1]], g.outline)).toBe(false); // looks outward
    expect(insideOutline([e.point[0] - 0.5 * e.normal[0], e.point[1] - 0.5 * e.normal[1]], g.outline)).toBe(true);
    expect(e.point[0]).toBeCloseTo(2, 1); // the door spans 1.5..2.5 along wall 0 of the room that stands at the origin
  });

  it('a one-room home with a door, moved through movedHome and the engine path, keeps its layout congruent at 16 angles', () => {
    const h = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, openings: [door('door')] })], 1);
    const base = throughEngine(h, 0, 0, 0, 'base').layout;
    expect(base.path).not.toBeNull();
    for (let k = 0; k < 16; k++) {
      const { th, dx, dz } = motion(k);
      expectCongruent(base, throughEngine(h, th, dx, dz, `angle ${k}`).layout, th, dx, dz, `engine path, door, angle ${k}`);
    }
  });

  for (const [name, rooms] of [
    ['an elongated L (12 x 5 and 4 x 3)', [room({ id: 'a', x: 0, z: 0, w: 12, d: 5 }), room({ id: 'b', x: 0, z: 5, w: 4, d: 3 })]],
    ['a near-square L (9 x 6 and 3 x 3: no long axis, the third moment decides)', [room({ id: 'a', x: 0, z: 0, w: 9, d: 6 }), room({ id: 'b', x: 0, z: 6, w: 3, d: 3 })]],
  ] as const) {
    it(`the same without a door (the front comes from the shape of the outline): ${name}, moved through the engine path, at 16 angles`, () => {
      const h = home([...rooms], 1);
      const base = throughEngine(h, 0, 0, 0, 'base');
      expect(base.g.entrance).toBeNull();
      expect(base.layout.neighbours.length).toBeGreaterThan(3);
      for (let k = 0; k < 16; k++) {
        const { th, dx, dz } = motion(k);
        expectCongruent(base.layout, throughEngine(h, th, dx, dz, `angle ${k}`).layout, th, dx, dz, `${name} angle ${k}`);
      }
    });
  }

  it('the tilted Evim home, moved through the engine path, keeps its layout congruent at 16 angles (no entrance)', () => {
    const base = throughEngine(EVIM, 0, 0, 0, 'base');
    expect(base.g.entrance).toBeNull();
    for (let k = 0; k < 16; k++) {
      const { th, dx, dz } = motion(k);
      expectCongruent(base.layout, throughEngine(EVIM, th, dx, dz, `angle ${k}`).layout, th, dx, dz, `Evim angle ${k}`);
    }
  });
});

describe('what the surroundings may not touch', () => {
  const cases: { style: (typeof STYLES)[number]; lod: SurroundingsLod; seed: number; outline: MultiPoly2; entrance: SurroundingsInput['entrance'] }[] = [];
  for (const style of STYLES) for (const lod of LODS) for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    cases.push({ style, lod, seed, outline: RECT, entrance: ENTRANCE });
    cases.push({ style, lod, seed, outline: L_SHAPE, entrance: { point: [-3, 0], normal: [0, 1] } });
    cases.push({ style, lod, seed, outline: RECT, entrance: null });
  }

  it('no neighbour is closer than 8 m to the outline, nearer than 2 m to the plot or 3 m to another neighbour, none stands in the entrance cone; no tree touches the home grown 3 m, the path, a neighbour or another tree', () => {
    for (const c of cases) {
      const l = surroundingsLayout(input({ outline: c.outline, entrance: c.entrance, plot: { style: c.style, seed: c.seed }, lod: c.lod, homeHeight: 40 }));
      const tag = `${c.style} ${c.lod} ${c.seed}`;
      const plot = l.plot!.ring as P[];
      l.neighbours.forEach((n, i) => {
        const poly = n.corners as P[];
        expect(polyToOutline(poly, c.outline), `${tag} neighbour ${i} to the home`).toBeGreaterThanOrEqual(SURROUNDINGS_NEIGHBOUR_CLEARANCE - 1e-6);
        expect(polyDist(poly, plot), `${tag} neighbour ${i} to the plot`).toBeGreaterThanOrEqual(SURROUNDINGS_NEIGHBOUR_SETBACK - 1e-6);
        if (c.entrance) expect(polyDist(poly, cone(c.entrance)), `${tag} neighbour ${i} in the cone`).toBeGreaterThan(0);
        if (l.path) expect(polyDist(poly, l.path.ring as P[]), `${tag} neighbour ${i} on the path`).toBeGreaterThan(0);
        l.neighbours.slice(i + 1).forEach((o) => expect(polyDist(poly, o.corners as P[]), `${tag} neighbours apart`).toBeGreaterThanOrEqual(SURROUNDINGS_NEIGHBOUR_GAP - 1e-6));
      });
      l.trees.forEach((t, i) => {
        const p: P = [t.x, t.z];
        expect(insideOutline(p, c.outline), `${tag} tree ${i} inside the home`).toBe(false);
        expect(distOutline(p, c.outline) - t.radius, `${tag} tree ${i} to the home`).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_CLEARANCE - 1e-6);
        if (l.path) expect(pointPoly(p, l.path.ring as P[]) - t.radius, `${tag} tree ${i} to the path`).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_MARGIN - 1e-6);
        l.neighbours.forEach((n) => expect(pointPoly(p, n.corners as P[]) - t.radius, `${tag} tree ${i} to a neighbour`).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_MARGIN - 1e-6));
        l.trees.slice(i + 1).forEach((o) => expect(Math.hypot(o.x - t.x, o.z - t.z), `${tag} trees apart`).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_SPACING - 1e-6));
      });
    }
  });

  it('the plot holds the whole outline; the path starts at the door, runs straight out and never meets the outline', () => {
    for (const c of cases) {
      const l = surroundingsLayout(input({ outline: c.outline, entrance: c.entrance, plot: { style: c.style, seed: c.seed }, lod: c.lod }));
      const plot = l.plot!.ring as P[];
      for (const r of outlineRings(c.outline)) for (const p of r) expect(inPoly(p, plot) || pointPoly(p, plot) < 1e-9).toBe(true);
      if (!c.entrance) { expect(l.path).toBeNull(); continue; }
      expect(l.path).not.toBeNull();
      const path = l.path!.ring as P[];
      expect(polyToOutline(path, c.outline)).toBeGreaterThan(0.04);
      expect(pointPoly(c.entrance.point, path)).toBeLessThan(0.06);
      for (const p of path) expect(inPoly(p, plot) || pointPoly(p, plot) < 1e-9).toBe(true);
      const w = Math.hypot(path[0]![0] - path[1]![0], path[0]![1] - path[1]![1]), h = Math.hypot(path[1]![0] - path[2]![0], path[1]![1] - path[2]![1]);
      expect(Math.min(w, h)).toBeCloseTo(SURROUNDINGS_PATH_WIDTH, 9);
      expect(Math.max(w, h)).toBeCloseTo(l.path!.length, 9);
    }
  });

  it('a wall in front of the door cuts the path before it; a door within 0.7 m of a corner of the outline has no room for a strip', () => {
    // A C: the door looks into the slot, the upper arm stands 5 m ahead.
    const C: MultiPoly2 = [[[[-8, -3.5], [8, -3.5], [8, 8], [-8, 8], [-8, 5], [4, 5], [4, 0], [-8, 0]]]];
    const cut = surroundingsLayout(input({ outline: C, entrance: { point: [-3, 0], normal: [0, 1] }, plot: { style: 'SUBURB', seed: 2 } }));
    expect(cut.path).not.toBeNull();
    expect(cut.path!.length).toBeCloseTo(5 - 0.05 - 0.1, 9);
    expect(polyToOutline(cut.path!.ring as P[], C)).toBeCloseTo(0.05, 9); // the facade it starts at, 5 cm behind the strip
    // the strip would lie 0.3 m over the L's solid part: no path rather than a path through the wall
    const none = surroundingsLayout(input({ outline: L_SHAPE, entrance: { point: [-0.4, 0], normal: [0, 1] }, plot: { style: 'SUBURB', seed: 2 } }));
    expect(none.empty).toBe(false);
    expect(none.path).toBeNull();
  });

  it('the default plot is the outline plus 8 m on every side (at least 20 m); a given size is clamped to 12..120 and never under the outline plus 2 m each side', () => {
    const l = surroundingsLayout(input());
    expect([l.plot!.width, l.plot!.depth]).toEqual([28, 23]); // lateral 12 + 16, front 7 + 16
    const small = surroundingsLayout(input({ outline: [[[[-2, -2], [2, -2], [2, 2], [-2, 2]]]], entrance: { point: [0, 2], normal: [0, 1] } }));
    expect([small.plot!.width, small.plot!.depth]).toEqual([20, 20]);
    const given = surroundingsLayout(input({ plot: { style: 'SUBURB', seed: 7, width: 40, depth: 30 } }));
    expect([given.plot!.width, given.plot!.depth]).toEqual([40, 30]);
    const tooSmall = surroundingsLayout(input({ plot: { style: 'SUBURB', seed: 7, width: 12, depth: 12 } }));
    expect([tooSmall.plot!.width, tooSmall.plot!.depth]).toEqual([16, 12]); // 12 + 2*2 laterally, 7 + 4 = 11 -> 12
    expect(surroundingsLayout(input({ plot: { style: 'SUBURB', seed: 7, width: 500, depth: 500 } })).plot!.width).toBe(120);
  });

  it('a neighbour is never taller than 1.3 times the home (at least one storey), whatever the style', () => {
    for (const style of STYLES) for (const homeHeight of [0, 2, 6.6, 9, 20]) {
      const l = surroundingsLayout(input({ plot: { style, seed: 5 }, homeHeight }));
      for (const n of l.neighbours) {
        expect(n.height).toBe(n.storeys * SURROUNDINGS_STOREY);
        expect(n.storeys).toBeGreaterThanOrEqual(1);
        if (n.storeys > 1) expect(n.height).toBeLessThanOrEqual(SURROUNDINGS_NEIGHBOUR_HEIGHT_FACTOR * homeHeight + 1e-9);
      }
    }
  });

  it('a square outline without an entrance still gets a valid layout (the front is the seed\'s)', () => {
    const sq: MultiPoly2 = [[[[-4, -4], [4, -4], [4, 4], [-4, 4]]]];
    const l = surroundingsLayout(input({ outline: sq, entrance: null }));
    expect(l.empty).toBe(false);
    for (const n of l.neighbours) expect(polyToOutline(n.corners as P[], sq)).toBeGreaterThanOrEqual(SURROUNDINGS_NEIGHBOUR_CLEARANCE - 1e-6);
  });

  it('an outline with a hole: nothing is inside the courtyard\'s 3 m, trees included', () => {
    const ring: MultiPoly2 = [[[[-8, -8], [8, -8], [8, 8], [-8, 8]], [[-3, -3], [-3, 3], [3, 3], [3, -3]]]];
    const l = surroundingsLayout(input({ outline: ring, entrance: { point: [0, 8], normal: [0, 1] } }));
    for (const t of l.trees) { expect(insideOutline([t.x, t.z], ring)).toBe(false); expect(distOutline([t.x, t.z], ring) - t.radius).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_CLEARANCE - 1e-6); }
  });
});

describe('budgets and statistics', () => {
  it('counts and triangles stay inside the budgets for HIGH and LOW, in every style', () => {
    for (const lod of LODS) for (const style of STYLES) for (const seed of [1, 2, 3]) {
      const l = surroundingsLayout(input({ lod, plot: { style, seed, width: 120, depth: 120 }, homeHeight: 40 }));
      const b = SURROUNDINGS_BUDGET[lod];
      const s = surroundingsStats(l);
      expect(l.trees.length).toBeLessThanOrEqual(b.trees);
      expect(l.neighbours.length).toBeLessThanOrEqual(b.neighbours);
      expect(s.triangles, `${lod} ${style}`).toBeLessThanOrEqual(b.triangles);
      expect(s.drawCalls, `${lod} ${style}`).toBeLessThanOrEqual(b.drawCalls);
      expect(s.trees).toBe(l.trees.length);
      expect(s.neighbours).toBe(l.neighbours.length);
    }
  });

  it('the named budgets are the spec\'s numbers', () => {
    expect(SURROUNDINGS_BUDGET.LOW).toEqual({ drawCalls: 8, triangles: 6000, trees: 40, neighbours: 12 });
    expect(SURROUNDINGS_BUDGET.HIGH).toEqual({ drawCalls: 8, triangles: 20000, trees: 80, neighbours: 24 });
  });

  it('a LOW tree is at most 40 triangles; HIGH is richer; the statistics equal what the templates and ground mesh really hold', () => {
    const low = surroundingsTemplates('LOW'), high = surroundingsTemplates('HIGH');
    const tris = (m: { indices: Uint32Array }) => m.indices.length / 3;
    for (const crown of [0, 1] as const) expect(tris(low.trunk) + tris(low.crowns[crown])).toBeLessThanOrEqual(40);
    expect(tris(high.crowns[1])).toBeGreaterThan(tris(low.crowns[1]));
    for (const lod of LODS) {
      const l = surroundingsLayout(input({ lod, plot: { style: 'VILLAGE', seed: 9 } }));
      const t = surroundingsTemplates(lod), g = surroundingsGroundMesh(l)!;
      const ins = l.instances;
      const expected = ins.neighbourBodies.length * tris(t.box) + ins.neighbourRoofs.length * tris(t.roof) + ins.trunks.length * tris(t.trunk) + ins.crowns[0].length * tris(t.crowns[0]) + ins.crowns[1].length * tris(t.crowns[1]) + tris(g) + 2;
      expect(surroundingsStats(l).triangles).toBe(expected);
      expect(surroundingsStats(l).drawCalls).toBe(1 + 1 + [ins.neighbourBodies, ins.neighbourRoofs, ins.trunks, ins.crowns[0], ins.crowns[1]].filter((x) => x.length > 0).length);
    }
  });

  it('every instance has finite numbers; instance lists agree with the neighbour and tree records; the matrix helper composes translate * rotY * scale', () => {
    const l = surroundingsLayout(input({ plot: { style: 'SUBURB', seed: 4 } }));
    expect(l.instances.neighbourBodies).toHaveLength(l.neighbours.length);
    expect(l.instances.trunks).toHaveLength(l.trees.length);
    expect(l.instances.crowns[0].length + l.instances.crowns[1].length).toBe(l.trees.length);
    for (const list of [l.instances.neighbourBodies, l.instances.neighbourRoofs, l.instances.trunks, ...l.instances.crowns]) {
      for (const i of list) { expect([i.x, i.y, i.z, i.sx, i.sy, i.sz, i.yaw].every(Number.isFinite)).toBe(true); expect(i.color.every((c) => c >= 0 && c <= 1)).toBe(true); }
      expect(instanceMatrices(list)).toHaveLength(list.length * 16);
      expect(instanceColors(list)).toHaveLength(list.length * 3);
    }
    const m = instanceMatrices([{ x: 1, y: 2, z: 3, sx: 2, sy: 3, sz: 4, yaw: Math.PI / 2, color: [1, 1, 1] }]);
    // local +x (scaled 2) goes to -z for a quarter turn about +Y (three.js), local +z (scaled 4) goes to +x
    expect([...m].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, -2, 0, 0, 3, 0, 0, 4, 0, 0, 0, 1, 2, 3, 1].map((v) => (Object.is(v, -0) ? 0 : v)));
  });

  it('the template meshes are valid, flat-shaded, with outward unit normals', () => {
    for (const lod of LODS) {
      const t = surroundingsTemplates(lod);
      for (const m of [t.box, t.roof, t.trunk, t.crowns[0], t.crowns[1]]) {
        expect(m.positions.length).toBe(m.normals.length);
        expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
        for (let i = 0; i < m.normals.length; i += 3) expect(Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!)).toBeCloseTo(1, 5);
      }
      // the box top faces up, the ground-facing side of nothing: every box normal has y >= 0
      for (let i = 1; i < t.box.normals.length; i += 3) expect(t.box.normals[i]!).toBeGreaterThanOrEqual(-1e-6);
      // a closed-ish convex solid: each face normal points away from the solid's middle
      const away = (m: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }, c: P3) => {
        for (let f = 0; f < m.indices.length; f += 3) {
          const i = m.indices[f]! * 3, j = m.indices[f + 1]! * 3, k = m.indices[f + 2]! * 3;
          const mid = [0, 1, 2].map((a) => (m.positions[i + a]! + m.positions[j + a]! + m.positions[k + a]!) / 3 - c[a]!);
          expect(mid[0]! * m.normals[i]! + mid[1]! * m.normals[i + 1]! + mid[2]! * m.normals[i + 2]!).toBeGreaterThan(0);
        }
      };
      away(t.box, [0, 0.5, 0]);
      away(t.crowns[1], [0, 1.5, 0]);
    }
  });

  it('the ground mesh has vertex colours, one quad each for the ground, the lawn and the path, facing up, stacked 2 cm apart', () => {
    const l = surroundingsLayout(input());
    const g = surroundingsGroundMesh(l)!;
    expect(g.indices.length / 3).toBe(6);
    expect(g.colors).toHaveLength(g.positions.length);
    for (let i = 1; i < g.normals.length; i += 3) expect(g.normals[i]).toBe(1);
    // the triangles wind so that the geometric normal faces +Y
    for (let f = 0; f < g.indices.length; f += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => g.indices[f + k]! * 3);
      const u = [0, 1, 2].map((k) => g.positions[b! + k]! - g.positions[a! + k]!), v = [0, 1, 2].map((k) => g.positions[c! + k]! - g.positions[a! + k]!);
      expect(u[2]! * v[0]! - u[0]! * v[2]!).toBeGreaterThan(0);
    }
    const ys = [...new Set(Array.from({ length: g.positions.length / 3 }, (_, i) => Math.round(g.positions[i * 3 + 1]! * 1000) / 1000))].sort((p, q) => p - q);
    expect(ys).toEqual([-0.07, -0.05, -0.03]);
    expect(surroundingsGroundMesh(surroundingsLayout(input({ entrance: null })))!.indices.length / 3).toBe(4);
  });

  it('fog stays clear of the plot and the ground reaches past it; the sky has a top and a horizon', () => {
    const l = surroundingsLayout(input());
    expect(l.fog.near).toBeGreaterThanOrEqual(60);
    expect(l.fog.near).toBeGreaterThan(3 * Math.hypot(l.plot!.width, l.plot!.depth) / 2 - 1e-9);
    expect(l.fog.far).toBeGreaterThan(l.fog.near);
    expect(l.ground!.half).toBeGreaterThan(l.fog.far);
    expect(l.fog.color).toEqual(l.sky.horizon);
    expect(l.sky.top).not.toEqual(l.sky.horizon);
  });
});

describe('purity and honesty', () => {
  it('a deep-frozen input is accepted and gives the same layout as a plain one; the layout does not alias the input', () => {
    const plain = input({ outline: L_SHAPE.map((p) => p.map((r) => r.map((q) => [...q] as Vec2))) });
    const frozen = deepFreeze(input({ outline: L_SHAPE.map((p) => p.map((r) => r.map((q) => [...q] as Vec2))) }));
    expect(surroundingsLayout(frozen)).toEqual(surroundingsLayout(plain));
    const l = surroundingsLayout(plain);
    l.sky.top[0] = 0;
    expect(surroundingsLayout(plain).sky.top[0]).not.toBe(0);
  });

  it('there is no address, coordinate or map field anywhere in the layout, and nothing but the seed makes it random', () => {
    const l = surroundingsLayout(input());
    const keys = new Set<string>();
    const walk = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
    walk(l);
    expect([...keys].filter((k) => /address|street|lat|lon|geo|coord|city|country|map|gps/i.test(k.replace(/^lod$/, '')))).toEqual([]);
    // no clock, no Math.random: repeated calls over time agree
    const first = surroundingsLayout(input());
    expect(surroundingsLayout(input())).toEqual(first);
  });
});

describe('degenerate input returns an empty layout and never throws', () => {
  const bad: [string, Partial<SurroundingsInput>][] = [
    ['no polygons', { outline: [] }],
    ['a polygon with no rings', { outline: [[]] }],
    ['a ring of two points', { outline: [[[[0, 0], [1, 1]]]] }],
    ['a ring with no area', { outline: [[[[0, 0], [1, 0], [2, 0]]]] }],
    ['NaN coordinates', { outline: [[[[0, 0], [Number.NaN, 0], [1, 1]]]] }],
    ['Infinity coordinates', { outline: [[[[0, 0], [Infinity, 0], [1, 1]]]] }],
    ['a ground height that is NaN', { groundY: Number.NaN }],
    ['style NONE', { plot: { style: 'NONE', seed: 1 } }],
  ];
  for (const [name, patch] of bad) {
    it(name, () => {
      const l = surroundingsLayout(input(patch));
      expect(l.empty).toBe(true);
      expect([l.neighbours, l.trees, l.instances.neighbourBodies, l.instances.neighbourRoofs, l.instances.trunks, l.instances.crowns[0], l.instances.crowns[1]].map((x) => x.length)).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect([l.plot, l.path, l.ground, l.frame]).toEqual([null, null, null, null]);
      expect(surroundingsStats(l)).toEqual({ drawCalls: 0, triangles: 0, trees: 0, neighbours: 0 });
      expect(surroundingsGroundMesh(l)).toBeNull();
    });
  }

  it('a bad entrance is ignored (no path, front from the outline); a zero normal too', () => {
    for (const entrance of [{ point: [Number.NaN, 0] as Vec2, normal: [0, 1] as Vec2 }, { point: [0, 0] as Vec2, normal: [0, 0] as Vec2 }]) {
      const l = surroundingsLayout(input({ entrance }));
      expect(l.empty).toBe(false);
      expect(l.path).toBeNull();
    }
  });

  it('a home with no levels or no drawable room has no ground; the helpers return null', () => {
    expect(surroundingsGroundOf(home([], 0))).toBeNull();
    expect(surroundingsGroundOf(home([room({ id: 'x', x: 0, z: 0, w: 4, d: 4, placed: false })], 1))).toBeNull();
    expect(surroundingsGroundOf(home([room({ id: 'x', levelId: 'missing', x: 0, z: 0, w: 4, d: 4 })], 1))).toBeNull();
  });
});

describe('the real Evim fixture', () => {
  const ground = surroundingsGroundOf(EVIM, { wallThickness: 0.3 });

  it('has a ground outline, a top above it and (or not) an entrance, and produces a layout at both LODs inside the budgets', () => {
    expect(ground).not.toBeNull();
    expect(ground!.topY).toBeGreaterThan(ground!.baseY + 3);
    for (const lod of LODS) {
      const l = surroundingsLayout(surroundingsInputFor(ground!, { homeId: 'h-evim', lod }));
      expect(l.empty).toBe(false);
      const s = surroundingsStats(l);
      expect(s.triangles).toBeLessThanOrEqual(SURROUNDINGS_BUDGET[lod].triangles);
      expect(s.drawCalls).toBeLessThanOrEqual(SURROUNDINGS_BUDGET[lod].drawCalls);
      expect(l.neighbours.length).toBeGreaterThan(0);
      expect(l.trees.length).toBeGreaterThan(0);
      for (const n of l.neighbours) expect(polyToOutline(n.corners as P[], ground!.outline)).toBeGreaterThanOrEqual(SURROUNDINGS_NEIGHBOUR_CLEARANCE - 1e-6);
      for (const t of l.trees) expect(distOutline([t.x, t.z], ground!.outline) - t.radius).toBeGreaterThanOrEqual(SURROUNDINGS_TREE_CLEARANCE - 1e-6);
    }
  });

  it('the ground plane lies 7 cm under the slab, a height above ground moves it down with the home, and the neighbours follow the home\'s height', () => {
    const l = surroundingsLayout(surroundingsInputFor(ground!, { homeId: 'h-evim', lod: 'LOW' }));
    expect(l.groundY).toBeCloseTo(ground!.baseY - 0.07, 9);
    const high = surroundingsLayout(surroundingsInputFor(ground!, { homeId: 'h-evim', lod: 'LOW', floorAboveGround: 6 }));
    expect(high.groundY).toBeCloseTo(ground!.baseY - 6 - 0.07, 9);
    for (const n of l.neighbours) expect(n.height).toBeLessThanOrEqual(Math.max(SURROUNDINGS_STOREY, SURROUNDINGS_NEIGHBOUR_HEIGHT_FACTOR * (ground!.topY - ground!.baseY)) + 1e-9);
  });

  it('the pinned Evim numbers (SUBURB, seed from the home id)', () => {
    const rows = LODS.map((lod) => {
      const l = surroundingsLayout(surroundingsInputFor(ground!, { homeId: 'h-evim', lod }));
      const s = surroundingsStats(l);
      return { lod, neighbours: l.neighbours.length, trees: l.trees.length, drawCalls: s.drawCalls, triangles: s.triangles, entrance: ground!.entrance !== null };
    });
    // Review 2 E3: HIGH was 52 trees / 4302 triangles; two trees stood inside the upper level's footprint (the layout read the ground floor only).
    // Evim's ground floor has no door on its outer wall (every scanned door is interior), so there is no entrance and no path.
    expect(rows).toEqual([
      { lod: 'LOW', neighbours: 8, trees: 28, drawCalls: 7, triangles: 926, entrance: false },
      { lod: 'HIGH', neighbours: 16, trees: 50, drawCalls: 7, triangles: 4166, entrance: false },
    ]);
  });
});
type P3 = readonly [number, number, number];
