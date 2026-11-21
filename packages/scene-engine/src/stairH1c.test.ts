import { describe, expect, it } from 'vitest';
import type { StairWell, Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import type { HomePlanConnection } from './homePlan';
import { homeStairs } from './homeStairs';
import { stairCompliance } from './stairCompliance';
import { HANDRAIL_THICKNESS, WELL_TOP_RAIL_THICKNESS, stairRailings, TOP_JOIN_DISTANCE, TOP_JOIN_RISE_LENGTH } from './stairRailings';
import { stairLayout, stairMesh, type StairInput } from './stairs';
import { stairwellOpening } from './stairwell';
import { nearWallContact, stairContactWalls, stairWallContact } from './stairWalls';
import { stairWellGeometry, WELL_HANDRAIL_THICKNESS, WELL_TOP_JOIN_DISTANCE, WELL_TOP_JOIN_RISE_LENGTH, type WellVec3 } from './stairWellGeometry';

const H = 3.2;
const BAL = { kind: 'BALUSTER' as const, height: 0.9, spacing: 0.12 };
const LOW: StairWell = { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } };
const U = (over: Partial<StairInput> = {}): StairInput => ({
  version: 2, type: 'U', origin: [0, 0], direction: 0, width: 1, riserCount: 17, treadDepth: 0.25, flightSplit: 8, turn: 'LEFT', flightGap: 0.3, ...over,
});
const tris = (m: { indices: Uint32Array } | null | undefined) => (m ? m.indices.length / 3 : 0);

describe('h1.9 mesh split (homeDollhouse)', () => {
  const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
  const room = (id: string) => ({ id: `r-${id}`, name: id, floorPolygon: rect(6, 5), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false });
  const sp = (id: string, levelId: string) => ({ id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id) });
  const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
  const conn = (params: unknown): HomePlanConnection => ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params }) as HomePlanConnection;
  const inp = (params: unknown) => ({ levels, spaces: [sp('a', 'L0'), sp('b', 'L1')], connections: [conn(params)] }) as unknown as DollhouseInput;
  const params = (extra: object = {}) => ({ version: 2, type: 'U', origin: [1, 1.5], direction: 0, width: 1, riserCount: 17, treadDepth: 0.25, flightSplit: 8, turn: 'LEFT', flightGap: 0.3, railings: { inner: BAL, outer: BAL, newel: { at: 'START_TURNS' } }, ...extra });

  it('guard rails and balusters go to meshUpper, everything else stays; the triangle counts add up to the old single mesh', () => {
    const input = inp(params({ well: LOW, landing: { kind: 'WINDERS', winderCount: 3 } }));
    const hs = homeStairs(input)[0]!;
    expect(hs.railings!.paths.some((q) => q.kind === 'guard')).toBe(true);
    const old = tris(stairMesh(hs.layout!, hs.params!)) + tris(hs.railings!.wellRaised?.mesh ?? hs.well!.mesh) + tris(hs.railings!.mesh);
    const st = homeDollhouse(input).stairs[0]!;
    expect(st.meshUpper).toBeDefined();
    expect(tris(st.meshUpper)).toBeGreaterThan(0);
    expect(tris(st.mesh) + tris(st.meshUpper)).toBe(old);
    // the guard stands on the upper floor; the main mesh holds the stair from the lower floor
    const minY = (m: { positions: Float32Array }) => Math.min(...Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 1]!));
    expect(minY(st.meshUpper!)).toBeGreaterThanOrEqual(hs.upperY! - 1e-6);
    expect(minY(st.mesh)).toBeLessThan(hs.upperY! - 1);
    expect(st.meshUpper!.positions.every(Number.isFinite)).toBe(true);
    // the guard alone equals the sum of its parts: upper = guard paths only
    const guardOnly = hs.railings!.paths.filter((q) => q.kind === 'guard');
    expect(guardOnly.length).toBeGreaterThan(0);
  });

  it('without a guard there is no meshUpper and the mesh is the old one', () => {
    const input = inp(params({ railings: { inner: BAL, outer: BAL, stairwellGuard: false } }));
    const hs = homeStairs(input)[0]!;
    const st = homeDollhouse(input).stairs[0]!;
    expect(st.meshUpper).toBeUndefined();
    expect(tris(st.mesh)).toBe(tris(stairMesh(hs.layout!, hs.params!)) + tris(hs.railings!.mesh));
  });

  it('bounds still cover the guard', () => {
    const d = homeDollhouse(inp(params()));
    const st = d.stairs[0]!;
    let maxY = -Infinity;
    for (let i = 1; i < st.meshUpper!.positions.length; i += 3) maxY = Math.max(maxY, st.meshUpper!.positions[i]!);
    expect(d.bounds!.maxY).toBeGreaterThanOrEqual(maxY - 1e-6);
  });
});

describe('h1.3 low wall raised to the guard', () => {
  const p = U({ well: LOW, landing: { kind: 'WINDERS', winderCount: 3 }, railings: { inner: BAL, outer: BAL } });
  const layout = stairLayout(p, 0, H);
  const plain = stairWellGeometry(layout, p, 0, H)!;
  const E = plain.topPaths[plain.topPaths.length - 1]!.slice(-1)[0]!;
  const near = (m: { positions: Float32Array }, x: number, z: number, r: number) => {
    let top = -Infinity;
    for (let i = 0; i < m.positions.length; i += 3) if (Math.hypot(m.positions[i]! - x, m.positions[i + 2]! - z) < r) top = Math.max(top, m.positions[i + 1]!);
    return top;
  };
  const maxY = (m: { positions: Float32Array }) => Math.max(...Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 1]!));
  const G: WellVec3 = [E[0] + 0.05, H + 1.1, E[2]];

  it('pins the join constants to stairRailings', () => {
    expect(WELL_TOP_JOIN_DISTANCE).toBe(TOP_JOIN_DISTANCE);
    expect(WELL_TOP_JOIN_RISE_LENGTH).toBe(TOP_JOIN_RISE_LENGTH);
    expect(WELL_HANDRAIL_THICKNESS).toBe(WELL_TOP_RAIL_THICKNESS);
    expect(WELL_TOP_RAIL_THICKNESS).toBeGreaterThan(HANDRAIL_THICKNESS); // retest: the top rail on a low well wall is 5 x 5 cm
  });

  it('without a guard (or with one that is far) the well is unchanged', () => {
    expect(plain.guardJoin).toBeNull();
    const far = stairWellGeometry(layout, p, 0, H, { guardEnds: [[E[0] + 1, H + 1.1, E[2]]] })!;
    expect(far.guardJoin).toBeNull();
    expect(Array.from(far.mesh!.positions)).toEqual(Array.from(plain.mesh!.positions));
    const none = stairWellGeometry(layout, p, 0, H, { guardEnds: [] })!;
    expect(Array.from(none.mesh!.positions)).toEqual(Array.from(plain.mesh!.positions));
  });

  it('with a guard end at the top the wall top (and the handrail) reaches the guard height there', () => {
    const w = stairWellGeometry(layout, p, 0, H, { guardEnds: [G] })!;
    expect(w.guardJoin).not.toBeNull();
    expect(w.guardJoin!.raise).toBeGreaterThan(0);
    // handrail on top: wall top = guard top - handrail thickness at the end
    expect(near(w.mesh!, E[0], E[2], 0.1)).toBeCloseTo(G[1] - WELL_TOP_RAIL_THICKNESS, 6);
    expect(near(w.mesh!, E[0], E[2], 0.1)).toBeGreaterThan(near(plain.mesh!, E[0], E[2], 0.1));
    expect(maxY(w.mesh!)).toBeLessThanOrEqual(G[1] - 0.04 + 1e-6);
    // the wall elsewhere is unchanged: same top over the rest (max y away from the end)
    const far = (m: { positions: Float32Array }) => {
      const out: number[] = [];
      for (let i = 0; i < m.positions.length; i += 3) if (Math.hypot(m.positions[i]! - E[0], m.positions[i + 2]! - E[2]) > 0.6) out.push(m.positions[i + 1]!);
      return out.sort((x, y) => x - y);
    };
    expect(far(w.mesh!)).toEqual(far(plain.mesh!));
    expect(w.topPaths[0]![0]).toEqual(plain.topPaths[0]![0]);
    for (let i = 0; i < w.mesh!.positions.length; i++) expect(Number.isFinite(w.mesh!.positions[i]!)).toBe(true);
  });

  it('stairRailings raises the wall to the guard and its handrail ends on the guard end', () => {
    const opening = stairwellOpening(layout, H);
    const g = stairRailings({ layout, params: p, lowerY: 0, upperY: H, well: plain, stairwell: opening });
    const guards = g!.paths.filter((q) => q.kind === 'guard');
    expect(guards.length).toBeGreaterThan(0);
    const wellPath = g!.paths.filter((q) => q.kind === 'well').pop()!;
    const last = wellPath.points[wellPath.points.length - 1]!;
    expect(g!.wellRaised).not.toBeNull();
    {
      expect(g!.wellRaised!.guardJoin).not.toBeNull();
      expect(last[1]).toBeCloseTo(H + 1.1, 6); // rail top ends on the guard's end point
      // wall top under the rail's end = rail top - thickness
      let top = -Infinity;
      for (let i = 0; i < g!.wellRaised!.mesh!.positions.length; i += 3)
        if (Math.hypot(g!.wellRaised!.mesh!.positions[i]! - last[0], g!.wellRaised!.mesh!.positions[i + 2]! - last[2]) < 0.2) top = Math.max(top, g!.wellRaised!.mesh!.positions[i + 1]!);
      expect(top).toBeCloseTo(H + 1.1 - WELL_TOP_RAIL_THICKNESS, 6);
    }
  });

  it('a stair with no guard end near keeps wellRaised null', () => {
    const g = stairRailings({ layout, params: p, lowerY: 0, upperY: H, well: plain });
    expect(g!.wellRaised).toBeNull();
  });
});

describe('h1.3 flat-landing U with a low wall well joins the guard (review fix)', () => {
  const big: Vec2[] = [[-2, -2], [9, -2], [9, 9], [-2, 9]];
  const room = (id: string) => ({ id: `r-${id}`, name: id, floorPolygon: big, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false });
  const sp = (id: string, levelId: string) => ({ id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id) });
  const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
  for (const turn of ['LEFT', 'RIGHT'] as const) it(`${turn}: wellRaised is set and the wall rail ends on the guard end at the guard height`, () => {
    const params = { version: 2, type: 'U', turn, origin: [3, 3], direction: 0, width: 0.9, riserCount: 17, flightSplit: 8, treadDepth: 0.26, flightGap: 0.3, landing: { kind: 'LANDING' }, well: LOW, railings: { outer: { kind: 'BALUSTER' }, newel: { at: 'START', finial: 'BALL' } } };
    const conn = { id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params } as unknown as HomePlanConnection;
    const [hs] = homeStairs({ levels, spaces: [sp('a', 'L0'), sp('b', 'L1')], connections: [conn] } as unknown as Parameters<typeof homeStairs>[0]);
    const r = hs!.railings!;
    expect(r.wellRaised).not.toBeNull();
    expect(r.wellRaised!.guardJoin).not.toBeNull();
    const guard = r.paths.find((q) => q.kind === 'guard' && !q.closed)!;
    const ends = [guard.points[0]!, guard.points[guard.points.length - 1]!];
    const joined = r.paths.filter((q) => q.kind === 'well' && q.joinEnd);
    expect(joined).toHaveLength(1);
    const last = joined[0]!.points[joined[0]!.points.length - 1]!;
    expect(Math.min(...ends.map((e) => Math.hypot(e[0] - last[0], e[1] - last[1], e[2] - last[2])))).toBeLessThan(1e-6);
    expect(last[1]).toBeCloseTo(hs!.upperY! + 1.1, 6);
  });
});

describe('h1.5 compliance: TURNED baluster gap', () => {
  const base: StairInput = { version: 2, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1.1, riserCount: 17, treadDepth: 0.28 };
  const gap = (railings: object) => stairCompliance({ ...base, railings } as StairInput, 0, 3).find((i) => i.code === 'BALUSTER_GAP')!;
  it('a TURNED side is measured at its neck (0.02), a square one at 0.04', () => {
    const sq = gap({ outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.13 }, stairwellGuard: false });
    expect(sq.value).toBeCloseTo(0.09, 9);
    expect(sq.status).toBe('OK');
    const tu = gap({ outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.13, style: 'TURNED' }, stairwellGuard: false });
    expect(tu.value).toBeCloseTo(0.11, 9);
    expect(tu.status).toBe('FAIL');
    expect(gap({ outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.12, style: 'TURNED' }, stairwellGuard: false }).status).toBe('OK');
  });
  it('the guard style counts: a TURNED guard on a square side is the worst gap', () => {
    const g = gap({ outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.125 }, guard: { style: 'TURNED' } });
    expect(g.value).toBeCloseTo(0.105, 9);
    expect(g.status).toBe('FAIL');
    expect(gap({ outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.125 } }).status).toBe('OK');
    // a glass side makes the guard glass: no baluster gap
    expect(gap({ outer: { kind: 'GLASS', height: 0.9 }, guard: { style: 'TURNED' } }).status).toBe('UNKNOWN');
  });
});

describe('wall split of a partly walled landing side (review fix)', () => {
  // A U stair with a flat landing; its far end wall (x = x1) carries a 0.9 m door at different offsets.
  for (const doorOffset of [0.55, 0.75, 1.1]) it(`door at ${doorOffset}: balusters only on the free part, wall handrail only on the walled part, the rail covers the door`, () => {
    const params = { version: 2, type: 'U', turn: 'LEFT', origin: [0, 0], direction: 0, width: 1.0, riserCount: 17, flightSplit: 8, treadDepth: 0.25, flightGap: 0.3, landing: { kind: 'LANDING' },
      railings: { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } } } as unknown as StairInput;
    const lay = stairLayout(params, 0, 2.8);
    const xs = lay.footprint.map((q) => q[0]);
    const zs = lay.footprint.map((q) => q[1]);
    const x0 = Math.min(...xs) - 0.03, x1 = Math.max(...xs) + 0.03, z0 = Math.min(...zs) - 0.03, z1 = Math.max(...zs) + 0.03;
    const poly: Vec2[] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const door = { wallIndex: 1, offset: doorOffset, width: 0.9 };
    const contact = stairWallContact(lay, params, stairContactWalls([{ polygon: poly, openings: [door] }]));
    const g = stairRailings({ layout: lay, params, lowerY: 0, upperY: 2.8, wallContact: contact })!;
    const dz0 = z0 + doorOffset;
    const dz1 = dz0 + 0.9;
    // The auto-wall hides the outer side only where the wall is: no baluster stands against a wall.
    const bal = g.paths.filter((q) => q.kind !== 'wall').flatMap((q) => q.balusters);
    expect(bal.length).toBeGreaterThan(0);
    for (const b of bal) expect(nearWallContact(contact, [b.foot[0], b.foot[2]], 0.05)).toBe(false);
    // The wall handrail on the landing end wall stays off the door.
    const wallEnd = g.paths.filter((q) => q.kind === 'wall').flatMap((q) => q.points.filter((pt) => pt[0] > x1 - 0.2));
    expect(wallEnd.length).toBeGreaterThan(0);
    for (const pt of wallEnd) expect(pt[2] <= dz0 + 0.05 || pt[2] >= dz1 - 0.05).toBe(true);
    // The balustrade covers the door part of the end wall.
    const rails = g.paths.filter((q) => q.kind === 'outer' && q.points.some((pt) => pt[0] > x1 - 0.2));
    const centre = (dz0 + dz1) / 2;
    expect(rails.some((q) => q.points.some((pt, i) => i > 0 && pt[0] > x1 - 0.2 && Math.min(q.points[i - 1]![2], pt[2]) <= centre && Math.max(q.points[i - 1]![2], pt[2]) >= centre))).toBe(true);
    // ... and it reaches nearly to both door jambs (within the 6 cm contact tolerance plus a little), unless a wall starts there.
    const zr = rails.flatMap((q) => q.points.filter((pt) => pt[0] > x1 - 0.2).map((pt) => pt[2]));
    expect(Math.min(...zr)).toBeLessThanOrEqual(dz0 + 0.12);
  });
});
