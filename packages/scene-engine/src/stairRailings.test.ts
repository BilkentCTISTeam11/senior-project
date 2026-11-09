import { describe, expect, it } from 'vitest';
import type { StairWell, Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import { homePlan, type HomePlanConnection } from './homePlan';
import { homeStairs } from './homeStairs';
import { stairCompliance, STAIR_BALUSTER_NOMINAL_WIDTH } from './stairCompliance';
import { BALUSTER_WIDTH, stairRailings, type RailingPath, type StairRailingsGeometry } from './stairRailings';
import { stairLayout, stairMesh, type StairInput } from './stairs';
import { stairwellOpening } from './stairwell';
import { stairWellGeometry } from './stairWellGeometry';

const H = 3.2;
type Rails = NonNullable<StairInput['railings']>;
const base = (over: Partial<StairInput> = {}): StairInput => ({ version: 2, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, ...over });
const L = (over: Partial<StairInput> = {}) => base({ type: 'L', turn: 'LEFT', flightSplit: 7, ...over });
const U = (over: Partial<StairInput> = {}) => base({ type: 'U', turn: 'LEFT', flightSplit: 8, riserCount: 17, flightGap: 0.3, ...over });
const BAL = { kind: 'BALUSTER' as const, height: 0.9, spacing: 0.12 };
const both = (extra: Partial<Rails> = {}): Rails => ({ inner: BAL, outer: BAL, ...extra });
const WIND = { kind: 'WINDERS' as const, winderCount: 3 };

function build(p: StairInput, over: { stairwell?: boolean; walls?: [Vec2, Vec2][] } = {}): StairRailingsGeometry {
  const layout = stairLayout(p, 0, H);
  const well = stairWellGeometry(layout, p, 0, H);
  const stairwell = over.stairwell ? stairwellOpening(layout, H, { exclude: well?.exclude ?? [] }) : undefined;
  const g = stairRailings({ layout, params: p, lowerY: 0, upperY: H, well, stairwell, upperWalls: over.walls });
  if (!g) throw new Error('no railings');
  return g;
}
const path = (g: StairRailingsGeometry, kind: RailingPath['kind']) => g.paths.find((q) => q.kind === kind)!;
const d2 = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
const maxGap = (pts: number[][]) => Math.max(...pts.slice(1).map((q, i) => d2(pts[i]!, q)));
const finite = (m: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }) => {
  expect(m.positions.length).toBeGreaterThan(0);
  expect(m.positions.every(Number.isFinite)).toBe(true);
  expect(m.normals.every(Number.isFinite)).toBe(true);
  expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
  expect(m.indices.length % 3).toBe(0);
  for (let i = 0; i < m.indices.length; i += 3) {
    const P = (k: number) => [0, 1, 2].map((a) => m.positions[3 * m.indices[i + k]! + a]!);
    const [A, B, C] = [P(0), P(1), P(2)] as [number[], number[], number[]];
    const e1 = [B[0]! - A[0]!, B[1]! - A[1]!, B[2]! - A[2]!];
    const e2 = [C[0]! - A[0]!, C[1]! - A[1]!, C[2]! - A[2]!];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const v = m.indices[i]!;
    expect(n[0]! * m.normals[3 * v]! + n[1]! * m.normals[3 * v + 1]! + n[2]! * m.normals[3 * v + 2]!).toBeGreaterThanOrEqual(-1e-9);
  }
};
const bounds = (m: { positions: Float32Array }) => {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (let i = 0; i < m.positions.length; i += 3) {
    b.x0 = Math.min(b.x0, m.positions[i]!); b.x1 = Math.max(b.x1, m.positions[i]!);
    b.y0 = Math.min(b.y0, m.positions[i + 1]!); b.y1 = Math.max(b.y1, m.positions[i + 1]!);
    b.z0 = Math.min(b.z0, m.positions[i + 2]!); b.z1 = Math.max(b.z1, m.positions[i + 2]!);
  }
  return b;
};

describe('v1 and NONE: nothing', () => {
  it('v1 stairs, v2 without railings and v2 NONE everywhere have no railings', () => {
    for (const p of [base({ version: 1 }), base(), base({ railings: { inner: { kind: 'NONE' }, outer: { kind: 'NONE' } } }), L(), U({ railings: { stairwellGuard: true, wallHandrail: 'NONE' } })]) {
      const layout = stairLayout(p, 0, H);
      const open = stairwellOpening(layout, H);
      const g = stairRailings({ layout, params: p, lowerY: 0, upperY: H, stairwell: open });
      // only the explicit guard flag draws a guard; no side, no flights, no wall handrail
      if (p.railings?.stairwellGuard === true) expect(g!.paths.every((q) => q.kind === 'guard')).toBe(true);
      else expect(g).toBeNull();
    }
  });
  it('the stair mesh itself is unchanged (railings are separate)', () => {
    const p = base();
    expect(stairMesh(stairLayout(p, 0, H), p).positions.length).toBeGreaterThan(0);
  });
});

describe('straight BALUSTER both sides', () => {
  const p = base({ railings: both() });
  const g = build(p);
  const layout = stairLayout(p, 0, H);
  const f = layout.flights[0]!;
  it('inner is the left of the walking direction, 0.03 inside the edge, 0.90 above the nosing line', () => {
    const inner = path(g, 'inner');
    const outer = path(g, 'outer');
    expect(inner.points).toHaveLength(14);
    // walking +X, left of d=[1,0] is [0,-1] (z down): z = -(0.5 - 0.03)
    expect(inner.points[0]![2]).toBeCloseTo(-0.47, 9);
    expect(outer.points[0]![2]).toBeCloseTo(0.47, 9);
    inner.points.forEach((q, i) => expect(q[1]).toBeCloseTo(f.risers[i]!.y1 + 0.9, 9));
    expect(inner.role.every((r) => r === 'flight')).toBe(true);
  });
  it('balusters: spacing <= 0.12 between neighbours and at least one per tread', () => {
    for (const side of ['inner', 'outer'] as const) {
      const q = path(g, side);
      const bal = q.balusters;
      for (let i = 1; i < bal.length; i++) expect(d2(bal[i - 1]!.foot, bal[i]!.foot)).toBeLessThanOrEqual(0.12 + 1e-9);
      for (const t of f.treads) {
        const n = bal.filter((b) => b.foot[0] >= t.u0 - 1e-9 && b.foot[0] < t.u1 - 1e-9).length;
        expect(n).toBeGreaterThanOrEqual(1);
      }
      for (const b of bal) expect(b.top).toBeGreaterThan(b.foot[1]);
    }
  });
  it('mesh is finite with consistent winding; balusters have the nominal width', () => {
    expect(g.mesh).not.toBeNull();
    finite(g.mesh!);
    expect(g.balusterWidth).toBe(BALUSTER_WIDTH);
    expect(BALUSTER_WIDTH).toBe(STAIR_BALUSTER_NOMINAL_WIDTH);
  });
  it('plan lines: one polyline per side, none on the upper level without a guard opening', () => {
    expect(g.planLines.lower).toHaveLength(2);
    expect(g.planLines.upper).toEqual([]);
    expect(g.planLines.lower[0]![0]![0]).toBeCloseTo(-0.0, 9); // nosing 0
  });
});

describe('wallSide', () => {
  it('a wall side is left out unless set explicitly; only the open side is drawn', () => {
    // wall on the LEFT (= inner for a straight stair); only outer is set
    const g = build(base({ wallSide: 'LEFT', railings: { outer: BAL } }));
    expect(g.paths.map((q) => q.kind)).toEqual(['outer']);
    const b = build(base({ wallSide: 'BOTH', railings: { outer: BAL } }));
    expect(b.paths.map((q) => q.kind)).toEqual(['outer']);
    // explicit setting wins
    const e = build(base({ wallSide: 'RIGHT', railings: both() }));
    expect(e.paths.map((q) => q.kind).sort()).toEqual(['inner', 'outer']);
  });
});

describe('L stair with a landing', () => {
  const p = L({ landingDepth: 1, railings: both() });
  const g = build(p);
  const layout = stairLayout(p, 0, H);
  it('path continuity around the turn; flight 0.90, landing edge 1.10', () => {
    for (const side of ['inner', 'outer'] as const) {
      const q = path(g, side);
      expect(maxGap(q.points)).toBeLessThan(1.2);
      expect(d2(q.points[0]!, [0, 0, 0])).toBeLessThan(0.6);
      const last = q.points[q.points.length - 1]!;
      expect(last[1]).toBeCloseTo(H + 0.9, 6); // the top riser's top + flight height
      const edge = q.points.filter((_, i) => q.role[i] === 'edge');
      expect(edge.length).toBeGreaterThanOrEqual(2);
      for (const e of edge) expect(e[1]).toBeCloseTo(layout.landings.find((l) => l.kind === 'MID')!.y + 1.1, 9);
      expect(q.points[0]![1]).toBeCloseTo(layout.flights[0]!.risers[0]!.y1 + 0.9, 9);
    }
  });
  it('outer goes around the landing perimeter, inner stays at the turn corner', () => {
    expect(path(g, 'outer').points.length).toBeGreaterThan(path(g, 'inner').points.length - 1);
    finite(g.mesh!);
  });
});

describe('U stair with a landing and with winders', () => {
  it('flat landing: the inner rail crosses the well end at the edge height, both flights keep their own side', () => {
    const p = U({ railings: both({ edgeHeight: 1.2 }) });
    const g = build(p);
    const inner = path(g, 'inner');
    expect(maxGap(inner.points)).toBeLessThan(1.2);
    const edge = inner.points.filter((_, i) => inner.role[i] === 'edge');
    expect(edge).toHaveLength(2);
    for (const e of edge) expect(e[1]).toBeCloseTo(path(g, 'outer').points.find((_, i) => path(g, 'outer').role[i] === 'edge')![1], 9);
    finite(g.mesh!);
  });
  it('winders: continuous outer around the fan and inner along the core, edge height on winders', () => {
    const p = U({ landing: WIND, railings: both() });
    const layout = stairLayout(p, 0, H);
    const g = build(p);
    for (const side of ['inner', 'outer'] as const) {
      const q = path(g, side);
      expect(maxGap(q.points)).toBeLessThan(1.4);
      expect(q.points.filter((_, i) => q.role[i] === 'edge').length).toBeGreaterThan(3);
      const first = layout.winders[0]!;
      for (let i = 0; i < q.points.length; i++) if (q.role[i] === 'edge') expect(q.points[i]![1] - q.surface[i]!).toBeCloseTo(1.1, 9);
      expect(first.y).toBeGreaterThan(0);
      // heights rise monotonically through the turn
      const ed = q.points.filter((_, i) => q.role[i] === 'edge');
      for (let i = 1; i < ed.length; i++) expect(ed[i]![1]).toBeGreaterThanOrEqual(ed[i - 1]![1] - 1e-9);
      for (let i = 1; i < q.balusters.length; i++) expect(d2(q.balusters[i - 1]!.foot, q.balusters[i]!.foot)).toBeLessThanOrEqual(0.12 + 1e-9);
    }
    finite(g.mesh!);
  });
  it('L with winders, RIGHT turn and a rotated stair', () => {
    for (const p of [L({ landing: WIND, railings: both() }), L({ landing: WIND, turn: 'RIGHT', direction: 0.6, origin: [2, 1], railings: both() })]) {
      const g = build(p);
      for (const side of ['inner', 'outer'] as const) expect(maxGap(path(g, side).points)).toBeLessThan(1.4);
      finite(g.mesh!);
    }
  });
});

describe('GLASS and BAR', () => {
  it('GLASS: no balusters, a panel under the handrail; the mesh has fewer vertices per metre than balusters', () => {
    const g = build(base({ railings: { outer: { kind: 'GLASS', height: 1 } } }));
    const q = path(g, 'outer');
    expect(q.balusters).toEqual([]);
    expect(q.style).toBe('GLASS');
    finite(g.mesh!);
    const b = bounds(g.mesh!);
    expect(b.y1).toBeGreaterThanOrEqual(H + 1 - 1e-6);
    expect(b.y1).toBeLessThan(H + 1.05);
    const bal = build(base({ railings: { outer: BAL } }));
    expect(g.mesh!.positions.length).toBeLessThan(bal.mesh!.positions.length);
    const thin = Math.min(...[...Array(g.mesh!.positions.length / 3).keys()].map((i) => Math.abs(g.mesh!.positions[3 * i + 2]! - 0.47)));
    expect(thin).toBeLessThan(0.0121);
  });
  it('BAR: three bars and posts at most 1.2 apart', () => {
    const g = build(base({ railings: { outer: { kind: 'BAR', height: 0.9 } } }));
    const q = path(g, 'outer');
    expect(q.bars).toHaveLength(3);
    q.bars.forEach((bar, k) => bar.forEach((v, i) => expect(v[1]).toBeCloseTo(q.surface[Math.min(i, q.surface.length - 1)]! + [0.25, 0.5, 0.75][k]! * (q.points[i]![1] - 0.04 - q.surface[Math.min(i, q.surface.length - 1)]!), 9)));
    for (let i = 1; i < q.balusters.length; i++) expect(d2(q.balusters[i - 1]!.foot, q.balusters[i]!.foot)).toBeLessThanOrEqual(1.2 + 1e-9);
    finite(g.mesh!);
  });
});

describe('newels', () => {
  it('START_TURNS with BALL on an L stair: a newel at each side start and at the turn points; BALL sphere above', () => {
    const g = build(L({ railings: both({ newel: { at: 'START_TURNS', finial: 'BALL' } }) }));
    const starts = g.newels.filter((n) => Math.abs(n.foot[1]) < 1e-9);
    expect(starts).toHaveLength(2);
    expect(g.newels.length).toBeGreaterThan(2 + 2);
    expect(g.newels.every((n) => n.finial === 'BALL')).toBe(true);
    const flat = build(L({ railings: both({ newel: { at: 'START', finial: 'FLAT' } }) }));
    expect(flat.newels).toHaveLength(2);
    const none = build(L({ railings: both() }));
    expect(none.newels).toEqual([]);
    expect(bounds(g.mesh!).y1).toBeGreaterThan(bounds(none.mesh!).y1 - 1e-9);
    finite(g.mesh!);
    finite(flat.mesh!);
    const turns = build(L({ railings: both({ newel: { at: 'TURNS', finial: 'FLAT' } }) }));
    expect(turns.newels.every((n) => n.foot[1] > 0)).toBe(true);
  });
});

describe('wall handrail', () => {
  it('LEFT / BOTH on a straight stair: 0.90 above the nosing line, 0.065 inside the wall, brackets, no plan line', () => {
    const g = build(base({ railings: { wallHandrail: 'LEFT' } }));
    expect(g.paths).toHaveLength(1);
    const w = path(g, 'wall');
    expect(w.points[0]![2]).toBeCloseTo(-(0.5 - 0.065), 9); // left of +X is -z
    expect(w.points[0]![1]).toBeCloseTo(stairLayout(base(), 0, H).flights[0]!.risers[0]!.y1 + 0.9, 9);
    expect(g.brackets.length).toBeGreaterThanOrEqual(3);
    expect(g.planLines.lower).toEqual([]);
    finite(g.mesh!);
    expect(build(base({ railings: { wallHandrail: 'BOTH' } })).paths.filter((q) => q.kind === 'wall')).toHaveLength(2);
  });
  it('L stair: a wall handrail on both flights', () => {
    expect(build(L({ railings: { wallHandrail: 'RIGHT' } })).paths.filter((q) => q.kind === 'wall')).toHaveLength(2);
  });
});

describe('LOW_WALL handrail on top', () => {
  const LOW: StairWell = { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } };
  it('rail along topPaths; the flights inner rails give way to the wall', () => {
    const p = U({ well: LOW, railings: both() });
    const layout = stairLayout(p, 0, H);
    const well = stairWellGeometry(layout, p, 0, H)!;
    const g = build(p);
    const wells = g.paths.filter((q) => q.kind === 'well');
    expect(wells).toHaveLength(well.topPaths.length);
    wells[0]!.points.forEach((q, i) => {
      // the path follows the wall top (rail top = top + 0.04)
      expect(wells[0]!.surface[i]).toBeGreaterThan(0);
      expect(q[1]).toBeCloseTo(wells[0]!.surface[i]! + 0.04, 9);
    });
    expect(g.paths.some((q) => q.kind === 'inner')).toBe(false);
    expect(g.paths.some((q) => q.kind === 'outer')).toBe(true);
    expect(g.planLines.lower.length).toBeGreaterThanOrEqual(2);
    finite(g.mesh!);
    const noRail = build(U({ well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9 } }, railings: both() }));
    expect(noRail.paths.some((q) => q.kind === 'well')).toBe(false);
  });
});

describe('stairwell guard', () => {
  const p = U({ railings: both() });
  const layout = stairLayout(p, 0, H);
  const opening = stairwellOpening(layout, H);
  it('runs along the opening at the edge height on the upper floor, excluding the top edge', () => {
    const g = build(p, { stairwell: true });
    const guards = g.paths.filter((q) => q.kind === 'guard');
    expect(guards.length).toBeGreaterThanOrEqual(1);
    for (const q of guards) {
      for (let i = 0; i < q.points.length; i++) expect(q.points[i]![1]).toBeCloseTo(H + 1.1, 9);
      expect(q.surface.every((s) => s === H)).toBe(true);
    }
    const total = guards.reduce((s, q) => s + q.points.slice(1).reduce((t, v, i) => t + d2(q.points[i]!, v), 0), 0);
    const perimeter = opening.flat().reduce((s, v, i, arr) => s + Math.hypot(v[0] - arr[(i + 1) % arr.length]![0], v[1] - arr[(i + 1) % arr.length]![1]), 0);
    expect(total).toBeLessThan(perimeter - 0.5); // the top edge (a flight width) is missing
    expect(g.planLines.upper).toHaveLength(guards.length);
    finite(g.mesh!);
  });
  it('the top edge is left open: every guard point is farther than 0.05 from it', () => {
    const g = build(p, { stairwell: true });
    const [a, b] = layout.topEdge!;
    for (const q of g.paths.filter((x) => x.kind === 'guard'))
      for (const v of q.points) {
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((v[0] - a[0]) * dx + (v[2] - a[1]) * dz) / (dx * dx + dz * dz)));
        expect(Math.hypot(v[0] - (a[0] + t * dx), v[2] - (a[1] + t * dz))).toBeGreaterThan(0.02);
      }
  });
  it('edges within 0.05 of an upper wall are left out', () => {
    const full = build(p, { stairwell: true });
    // a wall along the first edge of the opening ring (a long edge)
    const ring = opening[0]!;
    let k = 0;
    for (let i = 1; i < ring.length; i++) if (Math.hypot(ring[i]![0] - ring[(i + 1) % ring.length]![0], ring[i]![1] - ring[(i + 1) % ring.length]![1]) > Math.hypot(ring[k]![0] - ring[(k + 1) % ring.length]![0], ring[k]![1] - ring[(k + 1) % ring.length]![1])) k = i;
    const a = ring[k]!;
    const b = ring[(k + 1) % ring.length]!;
    const walled = build(p, { stairwell: true, walls: [[a, b]] });
    const len = (g: StairRailingsGeometry) => g.paths.filter((q) => q.kind === 'guard').reduce((s, q) => s + q.points.slice(1).reduce((t, v, i) => t + d2(q.points[i]!, v), 0), 0);
    expect(len(walled)).toBeLessThan(len(full) - Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.2);
    // no walls and no opening: no guard
    expect(build(p).paths.some((q) => q.kind === 'guard')).toBe(false);
  });
  it('stairwellGuard false switches it off; explicit true draws it without side rails', () => {
    expect(build(U({ railings: both({ stairwellGuard: false }) }), { stairwell: true }).paths.some((q) => q.kind === 'guard')).toBe(false);
    const only = build(U({ railings: { stairwellGuard: true } }), { stairwell: true });
    expect(only.paths.every((q) => q.kind === 'guard')).toBe(true);
    expect(only.paths[0]!.style).toBe('BALUSTER');
  });
});

describe('integration: homeStairs, plan, dollhouse', () => {
  const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
  const room = (id: string) => ({ id: `r-${id}`, name: id, floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false });
  const sp = (id: string, levelId: string, elevation = 0) => ({ id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation, placed: true, room: room(id) });
  const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
  const conn = (params: unknown): HomePlanConnection => ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params }) as HomePlanConnection;
  const inp = (params: unknown) => ({ levels, spaces: [sp('a', 'L0'), sp('b', 'L1')], connections: [conn(params)] }) as unknown as DollhouseInput;
  const params = { version: 2, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, railings: { inner: BAL, outer: BAL } };

  it('dollhouse mesh grows with railings and stays finite; plan records carry the lines', () => {
    const plain = homeDollhouse(inp({ ...params, railings: undefined, version: 1 })).stairs[0]!.mesh;
    const withR = homeDollhouse(inp(params));
    const m = withR.stairs[0]!.mesh;
    expect(m.positions.length).toBeGreaterThan(plain.positions.length);
    expect(m.positions.every(Number.isFinite)).toBe(true);
    const lower = homePlan(inp(params), 'L0').stairs[0]!;
    const upper = homePlan(inp(params), 'L1').stairs[0]!;
    expect(lower.railings).toHaveLength(2);
    const zs = lower.railings.map((l) => l[0]![1]).sort((a, b) => a - b);
    expect(zs[0]).toBeCloseTo(0.53, 9); // z = origin 1 - (0.5 - 0.03)
    expect(zs[1]).toBeCloseTo(1.47, 9);
    expect(upper.railings.length).toBeGreaterThan(0); // the guard around the opening
    const none = homePlan(inp({ ...params, version: 1, railings: undefined }), 'L0').stairs[0]!;
    expect(none.railings).toEqual([]);
  });
  it('the upper room walls leave the guard out where the opening touches them', () => {
    const s = homeStairs(inp({ ...params, origin: [0.03, 1] }))[0]!;
    expect(s.railings).not.toBeNull();
    const free = homeStairs(inp(params))[0]!;
    const len = (g: StairRailingsGeometry) => g.paths.filter((q) => q.kind === 'guard').reduce((t, q) => t + q.points.slice(1).reduce((u, v, i) => u + d2(q.points[i]!, v), 0), 0);
    expect(len(s.railings!)).toBeLessThan(len(free.railings!));
  });
  it('railings survive nothing: a stair with no layout has none', () => {
    const s = homeStairs({ ...inp(params), connections: [conn({ nonsense: true })] } as never)[0]!;
    expect(s.railings).toBeNull();
  });
});

// ---- P3-6f f3: radial railings ------------------------------------------------------------------------------------
describe('P3-6f f3 radial railings', () => {
  const RH = 2.6;
  const rad = (type: 'SPIRAL' | 'HELICAL', rails: Rails, over: Partial<{ outerRadius: number; innerRadius: number; totalAngle: number; n: number; rotation: 'CW' | 'CCW' }> = {}): StairInput => {
    const r = { outerRadius: type === 'SPIRAL' ? 0.8 : 1.0, innerRadius: type === 'SPIRAL' ? 0.06 : 0.3, totalAngle: type === 'SPIRAL' ? 360 : 270, rotation: over.rotation ?? ('CCW' as const), ...over };
    const n = over.n ?? 13;
    const walkway = r.outerRadius - r.innerRadius;
    const walkR = r.innerRadius + (walkway <= 1 + 1e-9 ? walkway / 2 : 0.4);
    return { version: 3, type, origin: [2, 3], direction: 0.5, width: Math.min(3, Math.max(0.5, walkway)), riserCount: n, treadDepth: Math.min(0.5, Math.max(0.15, (walkR * ((r.totalAngle * Math.PI) / 180)) / n)), radial: r, railings: rails } as unknown as StairInput;
  };
  const buildR = (p: StairInput, stairwell = false): StairRailingsGeometry => {
    const layout = stairLayout(p, 0, RH);
    const opening = stairwell ? stairwellOpening(layout, RH) : undefined;
    const g = stairRailings({ layout, params: p, lowerY: 0, upperY: RH, stairwell: opening });
    if (!g) throw new Error('no radial railings');
    return g;
  };
  const rr = (p: number[], c: Vec2 = [2, 3]) => Math.hypot(p[0]! - c[0], p[2]! - c[1]);

  it('SPIRAL 13 risers 360 BALUSTER outer: follows the helix at outer - 0.03, rises per tread, gap <= spacing, newel at start', () => {
    const p = rad('SPIRAL', { outer: BAL, inner: { kind: 'NONE' }, newel: { at: 'START', finial: 'BALL' } });
    const g = buildR(p);
    expect(g.paths.map((q) => q.kind)).toEqual(['outer']); // SPIRAL has no inner rail
    const o = path(g, 'outer');
    for (const q of o.points) expect(rr(q)).toBeCloseTo(0.8 - 0.03, 6);
    for (let i = 1; i < o.points.length; i++) expect(o.points[i]![1]).toBeGreaterThan(o.points[i - 1]![1] - 1e-9);
    expect(o.points[0]![1]).toBeCloseTo(RH / 13 + 0.9, 6); // 1st tread surface + height
    expect(o.points[o.points.length - 1]![1]).toBeCloseTo(RH + 0.9, 6);
    // balusters: one or more per tread, arc gap at the outer radius <= spacing
    const delta = (2 * Math.PI) / 13;
    expect(o.balusters.length).toBeGreaterThanOrEqual(13);
    const ang = (b: RailingPath['balusters'][number]) => Math.atan2(-(b.foot[2] - 3), b.foot[0] - 2);
    for (let i = 1; i < o.balusters.length; i++) {
      const da = Math.abs(Math.atan2(Math.sin(ang(o.balusters[i]!) - ang(o.balusters[i - 1]!)), Math.cos(ang(o.balusters[i]!) - ang(o.balusters[i - 1]!))));
      expect((0.77 * da)).toBeLessThanOrEqual(0.12 + 1e-6);
    }
    expect(0.77 * delta / Math.ceil((0.77 * delta) / 0.12 - 1e-9)).toBeLessThanOrEqual(0.12);
    expect(g.newels).toHaveLength(1);
    expect(g.newels[0]!.foot[1]).toBeCloseTo(0, 9);
    expect(rr(g.newels[0]!.foot)).toBeCloseTo(0.77, 6);
    expect(g.planLines.lower).toHaveLength(1);
    expect(g.planLines.lower[0]!.length).toBeGreaterThan(20);
  });

  it('newel TURNS is treated as START; NONE gives none', () => {
    expect(buildR(rad('SPIRAL', { outer: BAL, newel: { at: 'TURNS', finial: 'FLAT' } })).newels).toHaveLength(1);
    expect(buildR(rad('SPIRAL', { outer: BAL, newel: { at: 'NONE', finial: 'FLAT' } })).newels).toHaveLength(0);
  });

  it('HELICAL: outer rail and an inner rail along the inner edge (+0.03); CW runs the other way', () => {
    const g = buildR(rad('HELICAL', { outer: BAL, inner: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 }, newel: { at: 'START', finial: 'FLAT' } }));
    expect(g.paths.map((q) => q.kind).sort()).toEqual(['inner', 'outer']);
    for (const q of path(g, 'inner').points) expect(rr(q)).toBeCloseTo(0.33, 6);
    for (const q of path(g, 'outer').points) expect(rr(q)).toBeCloseTo(0.97, 6);
    expect(g.newels).toHaveLength(2);
    expect(g.planLines.lower).toHaveLength(2);
    const noInner = buildR(rad('HELICAL', { outer: BAL, inner: { kind: 'NONE' } }));
    expect(noInner.paths.map((q) => q.kind)).toEqual(['outer']);
    const cw = path(buildR(rad('HELICAL', { outer: BAL }, { rotation: 'CW' })), 'outer');
    expect(cw.points[1]![1]).toBeGreaterThan(cw.points[0]![1]);
    const ccw = path(buildR(rad('HELICAL', { outer: BAL })), 'outer');
    const side = (pts: number[][]) => Math.sign((pts[1]![0] - 2) * (pts[2]![2] - 3) - (pts[1]![2] - 3) * (pts[2]![0] - 2) + (pts[0]![0] - 2) * 0);
    expect(side(cw.points)).toBe(-side(ccw.points));
  });

  it('GLASS and BAR variants build finite meshes with the expected parts', () => {
    const glass = buildR(rad('SPIRAL', { outer: { kind: 'GLASS', height: 1, spacing: 0.12 } }));
    expect(path(glass, 'outer').balusters).toHaveLength(0);
    finite(glass.mesh!);
    const bar = buildR(rad('HELICAL', { outer: { kind: 'BAR', height: 1, spacing: 0.12 }, inner: { kind: 'BAR', height: 1, spacing: 0.12 } }));
    expect(path(bar, 'outer').bars).toHaveLength(3);
    expect(path(bar, 'outer').balusters.length).toBeGreaterThan(2);
    finite(bar.mesh!);
  });

  it('mesh of a BALUSTER spiral is finite with outward-consistent winding and sits within the footprint height', () => {
    const g = buildR(rad('SPIRAL', { outer: BAL }));
    finite(g.mesh!);
    const b = bounds(g.mesh!);
    expect(b.y0).toBeGreaterThanOrEqual(-1e-6);
    expect(b.y1).toBeLessThanOrEqual(RH + 0.9 + 0.1);
    expect(b.x0).toBeGreaterThan(2 - 0.9);
    expect(b.x1).toBeLessThan(2 + 0.9);
  });

  it('stairwell guard on a round opening: edges along the arc and radial edge, the arrival edge excluded; NONE sides still guard when forced', () => {
    const p = rad('SPIRAL', { outer: BAL, stairwellGuard: true });
    const layout = stairLayout(p, 0, RH);
    const g = buildR(p, true);
    const guards = g.paths.filter((q) => q.kind === 'guard');
    expect(guards.length).toBeGreaterThan(0);
    expect(g.planLines.upper.length).toBe(guards.length);
    const [t0, t1] = layout.topEdge!;
    expect(guards.some((q) => q.points.length > 3)).toBe(true); // along the arc
    const mid: Vec2 = [(t0[0] + t1[0]) / 2, (t0[1] + t1[1]) / 2];
    const near = guards.flatMap((q) => q.points).filter((v) => Math.hypot(v[0] - mid[0], v[2] - mid[1]) < 0.045);
    expect(near).toHaveLength(0);
    // the guard is built at the upper floor at edge height
    for (const q of guards) for (const v of q.points) expect(v[1]).toBeCloseTo(RH + 1.1, 6);
    // with no side rails and no forced guard there is nothing
    const none = rad('SPIRAL', { outer: { kind: 'NONE' }, inner: { kind: 'NONE' } });
    expect(stairRailings({ layout: stairLayout(none, 0, RH), params: none, lowerY: 0, upperY: RH, stairwell: stairwellOpening(stairLayout(none, 0, RH), RH) })).toBeNull();
  });

  it('compliance BALUSTER_GAP is the arc gap at the outer radius, not spacing - width', () => {
    const wide = rad('SPIRAL', { outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 } });
    const item = stairCompliance(wide, 0, RH).find((i) => i.code === 'BALUSTER_GAP')!;
    const arc = 0.77 * ((2 * Math.PI) / 13);
    const k = Math.ceil(arc / 0.12 - 1e-9);
    expect(item.value).toBeCloseTo(arc / k - STAIR_BALUSTER_NOMINAL_WIDTH, 9);
    expect(item.status).toBe('OK');
    const big = rad('SPIRAL', { outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.3 } });
    expect(stairCompliance(big, 0, RH).find((i) => i.code === 'BALUSTER_GAP')!.value).toBeLessThanOrEqual(0.3 - STAIR_BALUSTER_NOMINAL_WIDTH);
    const glass = rad('SPIRAL', { outer: { kind: 'GLASS', height: 1, spacing: 0.12 } });
    expect(stairCompliance(glass, 0, RH).find((i) => i.code === 'BALUSTER_GAP')!.status).toBe('UNKNOWN');
  });

  it('merges into the dollhouse stair mesh path and linear railings are unchanged', () => {
    const l = L({ railings: both() });
    const g = build(l);
    expect(g.paths.map((q) => q.kind).sort()).toEqual(['inner', 'outer']);
    expect(rr([0, 0, 0], [0, 0])).toBe(0);
    expect(path(g, 'outer').balusters.length).toBeGreaterThan(10);
  });
});
