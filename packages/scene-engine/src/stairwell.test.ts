import { describe, expect, it } from 'vitest';
import { rotateY, spaceToHome, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { homeDollhouse, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homePlan } from './homePlan';
import { polygonsOverlapArea } from './geometry';
import { homeStairs } from './homeStairs';
import { stairLayout } from './stairs';
import { STAIRWELL_COLLINEAR_ANGLE, STAIRWELL_HEADROOM, STAIRWELL_MARGIN, STAIRWELL_MIN_EDGE, STAIRWELL_SLAB, cleanOpeningRing, stairwellOpening } from './stairwell';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
// 14 risers of 0.2 on 2.8 m: tread k (1-based) is at y 0.2 k, from u = (k - 1) 0.25 to 0.25 k. Limit: y > 2.8 - 0.2 - 2.1 = 0.5.
const params = { version: 1, type: 'STRAIGHT', origin: [1, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
const bbox = (rings: Vec2[][]) => {
  const xs = rings.flat().map((p) => p[0]);
  const zs = rings.flat().map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};
const ringArea = (r: Vec2[]) => Math.abs(r.reduce((s, [x1, z1], i) => { const [x2, z2] = r[(i + 1) % r.length]!; return s + x1 * z2 - x2 * z1; }, 0) / 2);
const inside = (r: Vec2[], x: number, z: number) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!; const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
const meshArea = (m: MeshData) => {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [a0, b0, c0] = [p(0), p(1), p(2)];
    a += Math.abs((b0[0] - a0[0]) * (c0[1] - a0[1]) - (b0[1] - a0[1]) * (c0[0] - a0[0])) / 2;
  }
  return a;
};

const area3d = (m: MeshData) => {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const v = (k: number) => [0, 1, 2].map((c) => m.positions[m.indices[i + k]! * 3 + c]!) as [number, number, number];
    const [p0, p1, p2] = [v(0), v(1), v(2)];
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const w = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    a += Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2;
  }
  return a;
};

describe('stairwellOpening', () => {
  const lay = stairLayout(params, 0, 2.8);
  it('constants', () => {
    expect(STAIRWELL_SLAB).toBe(0.2);
    expect(STAIRWELL_HEADROOM).toBe(2.1);
  });
  it('straight: starts 0.05 before the first tread over the limit, ends at the last tread; the last tread is cut', () => {
    const o = stairwellOpening(lay, 2.8);
    expect(o).toHaveLength(1);
    const b = bbox(o);
    expect(b.x0).toBeCloseTo(1 + 2 * 0.25 - STAIRWELL_MARGIN, 9); // tread 3 (0.6 m) is the first over the limit
    expect(b.x1).toBeCloseTo(1 + 13 * 0.25, 9); // the last tread, up to the last riser
    expect(b.z0).toBeCloseTo(1, 9);
    expect(b.z1).toBeCloseTo(2, 9);
  });
  it('margin and headroom are options', () => {
    expect(bbox(stairwellOpening(lay, 2.8, { margin: 0 })).x0).toBeCloseTo(1.5, 9);
    expect(bbox(stairwellOpening(lay, 2.8, { headroom: 0.3, margin: 0 })).x0).toBeCloseTo(1 + 11 * 0.25, 9); // y > 2.3: treads 12, 13
  });
  it('the top landing is never cut', () => {
    const l = stairLayout({ ...params, topLanding: 1 }, 0, 2.8);
    expect(l.landings.some((x) => x.kind === 'TOP')).toBe(true);
    expect(bbox(stairwellOpening(l, 2.8)).x1).toBeCloseTo(1 + 13 * 0.25, 9);
  });
  it('L: includes the MID landing and the second flight, one piece, inside the footprint', () => {
    const l = stairLayout({ ...params, type: 'L', turn: 'LEFT', flightSplit: 7 }, 0, 2.8);
    const o = stairwellOpening(l, 2.8);
    expect(o).toHaveLength(1);
    const mid = l.landings.find((x) => x.kind === 'MID')!;
    const cx = mid.polygon.reduce((s, p) => s + p[0], 0) / 4;
    const cz = mid.polygon.reduce((s, p) => s + p[1], 0) / 4;
    expect(inside(o[0]!, cx, cz)).toBe(true);
    const first = l.flights[0]!.treads[0]!;
    const fx = first.polygon.reduce((s, p) => s + p[0], 0) / 4;
    const fz = first.polygon.reduce((s, p) => s + p[1], 0) / 4;
    expect(inside(o[0]!, fx, fz)).toBe(false);
    expect(ringArea(o[0]!)).toBeLessThan(ringArea(l.footprint));
  });
  it('U: one concave piece covering both flights and the landing', () => {
    const l = stairLayout({ ...params, type: 'U', turn: 'LEFT', flightSplit: 7 }, 0, 2.8);
    const o = stairwellOpening(l, 2.8);
    expect(o).toHaveLength(1);
    const mid = l.landings.find((x) => x.kind === 'MID')!;
    expect(inside(o[0]!, mid.polygon[0]![0] + 0.1, mid.polygon[0]![1] + 0.1)).toBe(true);
    const last = l.flights[1]!.treads.at(-1)!;
    // The flight gap is part of the opening: the point midway between the two flights' last-flight treads and flight 1.
    const f1t = l.flights[0]!.treads[5]!; // y 1.2, over the limit
    const f2t = l.flights[1]!.treads.at(-1)!;
    const mx = (f1t.polygon.reduce((s, p) => s + p[0], 0) / 4 + f2t.polygon.reduce((s, p) => s + p[0], 0) / 4) / 2;
    const mz = (f1t.polygon.reduce((s, p) => s + p[1], 0) / 4 + f2t.polygon.reduce((s, p) => s + p[1], 0) / 4) / 2;
    expect(inside(o[0]!, mx, mz)).toBe(true);
    expect(inside(o[0]!, (last.polygon[0]![0] + last.polygon[2]![0]) / 2, (last.polygon[0]![1] + last.polygon[2]![1]) / 2)).toBe(true);
  });
});

// ---- frame independence (finding F1 of the home corpus) -------------------------------------------------------------------
describe('stairwellOpening: the opening of a rigidly moved stair is the moved opening', () => {
  const U = { ...params, type: 'U', turn: 'LEFT', flightSplit: 7 } as unknown as StairParams;
  const cases: [string, StairParams][] = [
    ['straight', params as unknown as StairParams],
    ['L left', { ...params, type: 'L', turn: 'LEFT', flightSplit: 7 } as unknown as StairParams],
    ['L right', { ...params, type: 'L', turn: 'RIGHT', flightSplit: 7 } as unknown as StairParams],
    ['U left', U],
    ['U right', { ...U, turn: 'RIGHT' } as unknown as StairParams],
    ['L with winders', { ...params, type: 'L', turn: 'LEFT', flightSplit: 8, landing: { kind: 'WINDERS', winderCount: 3 } } as unknown as StairParams],
  ];
  const perimeter = (r: Vec2[]) => r.reduce((a, p, i) => a + Math.hypot(r[(i + 1) % r.length]![0] - p[0], r[(i + 1) % r.length]![1] - p[1]), 0);
  const sine = (r: Vec2[], i: number) => {
    const a = r[(i + r.length - 1) % r.length]!, p = r[i]!, b = r[(i + 1) % r.length]!;
    const u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
    return Math.abs(u[0]! * v[1]! - u[1]! * v[0]!) / (Math.hypot(u[0]!, u[1]!) * Math.hypot(v[0]!, v[1]!));
  };
  const at = (p: StairParams, origin: Vec2, direction: number) => stairwellOpening(stairLayout({ ...p, origin, direction } as StairParams, 0, 2.8), 2.8);
  for (const [name, p] of cases) {
    it(`${name}: 16 angles x 3 shifts give one simple ring with the vertices, perimeter and area of the unmoved opening`, () => {
      const ref = at(p, [0, 0], 0);
      expect(ref).toHaveLength(1);
      const r0 = ref[0]!;
      expect(r0.length).toBeGreaterThanOrEqual(4);
      // The clean outline: no redundant collinear vertex, no vertex within the minimum edge of its neighbour.
      r0.forEach((q, i) => expect(sine(r0, i), `${name} vertex ${i}`).toBeGreaterThan(STAIRWELL_COLLINEAR_ANGLE));
      r0.forEach((q, i) => expect(Math.hypot(r0[(i + 1) % r0.length]![0] - q[0], r0[(i + 1) % r0.length]![1] - q[1])).toBeGreaterThanOrEqual(STAIRWELL_MIN_EDGE));
      for (let k = 0; k < 16; k++) {
        const theta = 0.05 + (k * 2 * Math.PI) / 16;
        for (const o of [[0, 0], [13.7, -8.4], [-61.3, 47.9]] as Vec2[]) {
          const got = at(p, o, theta);
          const pose = `theta ${theta.toFixed(4)}, origin ${o}`;
          expect(got, pose).toHaveLength(1);
          const r = got[0]!;
          expect(r.length, `vertices (${pose})`).toBe(r0.length);
          expect(Math.abs(perimeter(r) - perimeter(r0)), `perimeter (${pose})`).toBeLessThanOrEqual(1e-3);
          expect(Math.abs(ringArea(r) - ringArea(r0)), `area (${pose})`).toBeLessThanOrEqual(1e-4);
          // The same vertices: the unmoved ones turned and shifted (the ring may start elsewhere).
          for (const q of r0) {
            const [x, z] = rotateY(q, theta);
            expect(r.some((w) => Math.hypot(w[0] - (x + o[0]), w[1] - (z + o[1])) < 1e-5), `vertex ${q} (${pose})`).toBe(true);
          }
          r.forEach((q, i) => expect(sine(r, i), `collinear vertex ${i} (${pose})`).toBeGreaterThan(STAIRWELL_COLLINEAR_ANGLE));
        }
      }
    });
  }
  it('an axis-aligned stair is not perturbed: the values are the decimals of the geometry', () => {
    const r = at(params as unknown as StairParams, [1, 1.5], 0)[0]!;
    for (const q of r) for (const v of q) expect(Math.abs(v * 1e7 - Math.round(v * 1e7))).toBeLessThan(1e-6);
  });
  it('the well exclusion runs in the same frame: a well turned with the stair cuts the same area and keeps the ring count', () => {
    const well = (theta: number, o: Vec2): Vec2[] => ([[2.0, 0.2], [2.7, 0.2], [2.7, 0.6], [2.0, 0.6]] as Vec2[]).map(([x, z]) => { const [a, b] = rotateY([x, z], theta); return [a + o[0], b + o[1]] as Vec2; });
    const cut = (theta: number, o: Vec2) => stairwellOpening(stairLayout({ ...(U as object), origin: o, direction: theta } as StairParams, 0, 2.8), 2.8, { exclude: [well(theta, o)] });
    const plain = at(U, [0, 0], 0);
    const ref = cut(0, [0, 0]);
    const refArea = ref.reduce((a, r) => a + ringArea(r), 0);
    expect(refArea).toBeLessThan(plain.reduce((a, r) => a + ringArea(r), 0) - 0.1); // the well really takes a notch out of the corner (0.15 m2)
    for (const [theta, o] of [[0.7, [13.7, -8.4]], [2.3, [-61.3, 47.9]], [-1.1, [0, 0]]] as [number, Vec2][]) {
      const got = cut(theta, o);
      expect(got.map((r) => r.length), `theta ${theta}`).toEqual(ref.map((r) => r.length));
      expect(Math.abs(got.reduce((a, r) => a + ringArea(r), 0) - refArea), `theta ${theta}`).toBeLessThanOrEqual(1e-4);
    }
  });
});

describe('cleanOpeningRing', () => {
  it('removes collinear vertices, repeats and spikes, and nothing else', () => {
    const sq: Vec2[] = [[0, 0], [1, 0], [2, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]];
    expect(cleanOpeningRing(sq)).toEqual([[0, 0], [2, 0], [2, 2], [0, 2]]);
    // A zero-width spike: the outline runs out to (3, 0) and back.
    expect(cleanOpeningRing([[0, 0], [2, 0], [3, 0], [2, 0], [2, 2], [0, 2]])).toEqual([[0, 0], [2, 0], [2, 2], [0, 2]]);
  });
  it('keeps a real corner and a real short step', () => {
    const step: Vec2[] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 1.05], [0, 1.05]];
    expect(cleanOpeningRing(step)).toHaveLength(6);
  });
  it('a vertex within the minimum edge of its neighbour goes; one at twice that stays', () => {
    expect(cleanOpeningRing([[0, 0], [1, 0], [1, STAIRWELL_MIN_EDGE / 2], [1, 1], [0, 1]]).length).toBe(4);
    expect(cleanOpeningRing([[0, 0], [1, 0], [1, STAIRWELL_MIN_EDGE * 2], [1.1, 1], [0, 1]]).length).toBe(5);
  });
});

// ---- homeStairs ----------------------------------------------------------------------------------------------------
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
const mkRoom = (id: string, poly: Vec2[], over: Record<string, unknown> = {}) => ({
  id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, hasCapturedStairs: true, ...over,
});
const sp = (id: string, levelId: string, poly: Vec2[], over: Record<string, unknown> = {}, roomOver: Record<string, unknown> = {}) =>
  ({ id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: mkRoom(id, poly, roomOver), ...over }) as unknown as DollhouseSpace;
const conn = (p: unknown = params, over: Record<string, unknown> = {}) =>
  ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: p, ...over }) as never;
const home = (spaces: DollhouseSpace[], connections: unknown[] = [conn()]): DollhouseInput => ({ levels, spaces, connections } as unknown as DollhouseInput);
const big = rect(0, 0, 6, 4);
const codes = (s: DollhouseSpace[], c: unknown[] = [conn()]) => homeStairs(home(s, c) as never)[0]!.warnings.map((w) => w.code);

describe('homeStairs stairwell', () => {
  it('HomeStair and the upper plan record carry the opening; the lower record does not', () => {
    const inp = home([sp('a', 'L0', big), sp('b', 'L1', big)]);
    const [s] = homeStairs(inp as never);
    expect(s!.stairwell).toHaveLength(1);
    expect(bbox(s!.stairwell).x1).toBeCloseTo(4.25, 9);
    const up = homePlan(inp as never, 'L1').stairs[0]!;
    expect(up.role === 'down' && up.stairwell).toEqual(s!.stairwell);
    expect('stairwell' in homePlan(inp as never, 'L0').stairs[0]!).toBe(false);
  });
  it('no warning when the opening stays inside the room; none for HEADROOM', () => {
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', big)])).toEqual([]);
  });
  it('touching a wall (within the snap distance) does not warn', () => {
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', rect(0, 0, 4.26, 4))])).toEqual([]);
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', rect(0, 1, 6, 4))])).toEqual([]); // stair edge on the wall z = 1
  });
  it('STAIRWELL_UNDER_WALL when the opening reaches a wall body, a structure, or no upper room: none', () => {
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', rect(0, 0, 4, 4))])).toEqual(['STAIRWELL_UNDER_WALL']);
    const col = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 };
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', big, {}, { structures: [col] })])).toEqual(['STAIRWELL_UNDER_WALL']);
    expect(codes([sp('a', 'L0', big), sp('b', 'L1', rect(20, 20, 24, 24))])).toEqual([]);
  });
});

// ---- dollhouse -----------------------------------------------------------------------------------------------------
const noStair = (spaces: DollhouseSpace[]) => homeDollhouse(home(spaces, []));
const upper = (d: ReturnType<typeof homeDollhouse>, id: string) => d.rooms.find((r) => r.spaceId === id)!;

describe('homeDollhouse stairwell cut', () => {
  it('fully inside: a hole in floor and floorBottom, four strips facing into the hole', () => {
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', big)]));
    const p = upper(d, 'b').parts;
    const hole = 2.8 * 1;
    expect(meshArea(p.floor)).toBeCloseTo(24 - hole, 5);
    expect(meshArea(p.floorBottom)).toBeCloseTo(24 - hole, 5);
    expect(p.floor.normals.every((v, i) => (i % 3 === 1 ? v === 1 : v === 0))).toBe(true);
    expect(p.floorBottom.normals.filter((_, i) => i % 3 === 1).every((v) => v === -1)).toBe(true);
    // UVs stay x / z
    for (let i = 0; i < p.floor.positions.length / 3; i++) {
      expect(p.floor.uvs[i * 2]).toBeCloseTo(p.floor.positions[i * 3]!, 6);
      expect(p.floor.uvs[i * 2 + 1]).toBeCloseTo(p.floor.positions[i * 3 + 2]!, 6);
    }
    const s = p.floorHoleSides!;
    expect(area3d(s)).toBeCloseTo(0.1 * (2 * 2.8 + 2 * 1), 5);
    // The strip at x = 1.45 faces +x (into the hole).
    for (let i = 0; i < s.positions.length / 3; i++) {
      const x = s.positions[i * 3]!;
      const z = s.positions[i * 3 + 2]!;
      const cx = 2.85, cz = 1.5;
      expect(s.normals[i * 3]! * (cx - x) + s.normals[i * 3 + 2]! * (cz - z)).toBeGreaterThan(0);
    }
    // The lower room and the strips' vertical extent
    expect(upper(d, 'a').parts.floorHoleSides).toBeUndefined();
    expect(Math.min(...Array.from(s.positions).filter((_, i) => i % 3 === 1))).toBeCloseTo(-0.1, 6);
  });
  it('touching a wall: snaps to the wall, no strip on it', () => {
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', rect(0, 1, 4.26, 4))]));
    const p = upper(d, 'b').parts;
    expect(meshArea(p.floor)).toBeCloseTo(4.26 * 3 - (4.26 - 1.45) * 1, 4);
    // no strip along the wall z = 1 or x = 4.26
    const s = p.floorHoleSides!;
    for (let i = 0; i < s.indices.length; i += 3) {
      const zs = [0, 1, 2].map((k) => s.positions[s.indices[i + k]! * 3 + 2]!);
      const xs = [0, 1, 2].map((k) => s.positions[s.indices[i + k]! * 3]!);
      expect(zs.every((z) => Math.abs(z - 1) < 1e-6)).toBe(false);
      expect(xs.every((x) => Math.abs(x - 4.26) < 1e-6)).toBe(false);
    }
  });
  it('crossing a wall body: cut stops at the room polygon, floorBands untouched', () => {
    const spaces = [sp('a', 'L0', big), sp('b', 'L1', rect(0, 0, 4, 4))];
    const d = homeDollhouse(home(spaces));
    const base = upper(noStair(spaces), 'b').parts;
    const p = upper(d, 'b').parts;
    expect(meshArea(p.floor)).toBeCloseTo(16 - (4 - 1.45) * 1, 5);
    expect(p.floorBands).toEqual(base.floorBands);
    expect(p.walls).toEqual(base.walls);
    expect(p.floorEdge).toEqual(base.floorEdge);
  });
  it('concave (L-shaped) room: opening clipped to the room', () => {
    const poly: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 4], [0, 4]];
    const cm = conn({ ...params, origin: [1, 2] }); // z 1.5 .. 2.5
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', poly)], [cm]));
    const inRoom = 2.8 * 0.5 + (3 - 1.45) * 0.5;
    expect(meshArea(upper(d, 'b').parts.floor)).toBeCloseTo(18 - inRoom, 5);
  });
  it('rotated and moved room', () => {
    const b = sp('b', 'L1', rect(0, 0, 12, 12), { x: 10, z: 3, rotationY: Math.PI / 2 });
    const c = spaceToHome(b as never, 0, [6, 6]);
    const cm = conn({ ...params, origin: [c.x, c.z] });
    const d = homeDollhouse(home([sp('a', 'L0', rect(-50, -50, 50, 50)), b], [cm]));
    expect(meshArea(upper(d, 'b').parts.floor)).toBeCloseTo(144 - 2.8, 4);
  });
  it('stair across two rooms: each room cut by its own part', () => {
    const b1 = sp('b', 'L1', rect(0, 0, 3, 4));
    const b2 = sp('c', 'L1', rect(0, 0, 3, 4), { x: 3.2 });
    const d = homeDollhouse(home([sp('a', 'L0', big), b1, b2]));
    expect(meshArea(upper(d, 'b').parts.floor)).toBeCloseTo(12 - (3 - 1.45), 5);
    expect(meshArea(upper(d, 'c').parts.floor)).toBeCloseTo(12 - (4.25 - 3.2), 5);
    expect(codes([sp('a', 'L0', big), b1, b2])).toEqual(['STAIRWELL_UNDER_WALL']);
  });
  it('raised area under the opening: top cut, risers split', () => {
    const ra = { id: 'ra', x: 2, z: 0.5, width: 1, depth: 2, elevation: 0.15 };
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', big, {}, { raisedAreas: [ra] })]));
    const p = upper(d, 'b').parts;
    expect(p.raisedTops).toHaveLength(1);
    expect(meshArea(p.raisedTops[0]!)).toBeCloseTo(2 - 1, 5);
    expect(p.raisedRisers).toHaveLength(6); // two edges (x = 2 and x = 3) lose their middle part
    // untouched raised area elsewhere stays the same object
    const ra2 = { id: 'rb', x: 5, z: 3, width: 0.5, depth: 0.5, elevation: 0.1 };
    const d2 = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', big, {}, { raisedAreas: [ra2] })]));
    const base = upper(noStair([sp('a', 'L0', big), sp('b', 'L1', big, {}, { raisedAreas: [ra2] })]), 'b').parts;
    expect(upper(d2, 'b').parts.raisedTops).toEqual(base.raisedTops);
    expect(upper(d2, 'b').parts.raisedRisers).toEqual(base.raisedRisers);
  });
  // LV-8a: a polygon counts without a split now, so the top is the polygon (a triangle of area 1), not its rectangle.
  it('a polygon raised area is cut with the same outline extrude uses (its polygon)', () => {
    const ra = { id: 'ra', x: 2, z: 0.5, width: 1, depth: 2, elevation: 0.15, polygon: [[2, 0.5], [3, 0.5], [2.5, 2.5]] };
    const sps = (_x: boolean) => [sp('a', 'L0', big), sp('b', 'L1', big, {}, { raisedAreas: [ra] })];
    const d = homeDollhouse(home(sps(true)));
    const base = upper(noStair(sps(true)), 'b').parts;
    expect(meshArea(base.raisedTops[0]!)).toBeCloseTo(1, 5); // uncut top = the triangle
    // expected = triangle (area 1) minus its overlap with the opening rings, computed with the independent overlap helper
    const rings = homeStairs(home(sps(true)) as never)[0]!.stairwell as Vec2[][];
    const triangle = ra.polygon as Vec2[];
    const removed = rings.reduce((sum, ring) => sum + polygonsOverlapArea(triangle, ring), 0);
    expect(removed).toBeGreaterThan(0);
    expect(meshArea(upper(d, 'b').parts.raisedTops[0]!)).toBeCloseTo(1 - removed, 5);
  });
  it('a hole through a raised platform: the strip starts at the platform elevation', () => {
    const ra = { id: 'ra', x: 2, z: 0.5, width: 1, depth: 2, elevation: 0.15 };
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', big, {}, { raisedAreas: [ra] })]));
    const s = upper(d, 'b').parts.floorHoleSides!;
    const ys = Array.from(s.positions).filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBeCloseTo(0.15, 6);
    // strip height along z = 1 inside x 2..3 is 0.15 + 0.1; outside the platform it is 0.1
    expect(area3d(s)).toBeCloseTo(0.1 * (2 * 2.8 + 2 * 1) + 0.15 * 2, 4); // + 1 m of edge at z = 1 and z = 2, each 0.15 higher
  });
  it('a hole touching the room at a single vertex keeps a valid floor', () => {
    // Room corner (4.25, 2) lies exactly on the opening's far corner.
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', [[0, 0], [6, 0], [6, 1], [4.25, 2], [4.25, 4], [0, 4]].map(([x, z]) => [x, z] as Vec2))]));
    const p = upper(d, 'b').parts;
    expect(p.floor.positions.every(Number.isFinite)).toBe(true);
    expect(meshArea(p.floor)).toBeGreaterThan(0);
  });
  it('stored normals agree with the triangle winding (floor up, floorBottom down, hole sides into the hole)', () => {
    const p = upper(homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', big)])), 'b').parts;
    const check = (m: MeshData) => {
      expect(m.indices.length).toBeGreaterThan(0);
      for (let i = 0; i < m.indices.length; i += 3) {
        const v = (k: number) => [0, 1, 2].map((c) => m.positions[m.indices[i + k]! * 3 + c]!);
        const [a, b, c] = [v(0), v(1), v(2)] as [number[], number[], number[]];
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
        const w = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
        const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
        const sn = [0, 1, 2].map((k) => m.normals[m.indices[i]! * 3 + k]!);
        expect(n[0]! * sn[0]! + n[1]! * sn[1]! + n[2]! * sn[2]!).toBeGreaterThan(0);
      }
    };
    check(p.floor);
    check(p.floorBottom);
    check(p.floorHoleSides!);
  });
  it('an opening that covers the whole room leaves no floor', () => {
    const d = homeDollhouse(home([sp('a', 'L0', big), sp('b', 'L1', rect(2, 1.2, 3, 1.8))]));
    const p = upper(d, 'b').parts;
    expect(p.floor.positions.length).toBe(0);
    expect(p.floorBottom.positions.length).toBe(0);
  });
  it('untouched rooms are identical to the home without the stair', () => {
    const spaces = [sp('a', 'L0', big), sp('b', 'L1', big), sp('far', 'L1', rect(0, 0, 3, 3), { x: 20, z: 20 }), sp('side', 'L1', rect(0, 0, 3, 3), { x: 0, z: 10 })];
    const d = homeDollhouse(home(spaces));
    const base = noStair(spaces);
    for (const id of ['a', 'far', 'side']) expect(upper(d, id)).toEqual(upper(base, id));
    expect(upper(d, 'b').parts.floor).not.toEqual(upper(base, 'b').parts.floor);
  });
  it('the top landing is not cut: a room only under the top landing keeps its floor', () => {
    const l = { ...params, topLanding: 1 };
    // Room covers x from 4.26: only the top landing (x 4.25 .. 5.25) lies there.
    const spaces = [sp('a', 'L0', rect(0, 0, 8, 4)), sp('b', 'L1', rect(4.3, 0, 8, 4))];
    const d = homeDollhouse(home(spaces, [conn(l)]));
    expect(upper(d, 'b')).toEqual(upper(noStair(spaces), 'b'));
  });
});
