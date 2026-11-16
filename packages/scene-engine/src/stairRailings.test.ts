import { describe, expect, it } from 'vitest';
import type { StairWell, Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import { homePlan, type HomePlanConnection } from './homePlan';
import { homeStairs } from './homeStairs';
import { stairCompliance, STAIR_BALUSTER_NOMINAL_WIDTH } from './stairCompliance';
import {
  balusterClearGap,
  BALUSTER_WIDTH,
  GUARD_CLIP_MARGIN,
  stairRailings,
  TOP_JOIN_DISTANCE,
  TOP_JOIN_RISE_LENGTH,
  TURNED_BULB_WIDTH,
  TURNED_NECK_WIDTH,
  TURNED_PROFILE,
  TURNED_PROFILE_SEGMENTS,
  type RailingPath,
  type StairRailingsGeometry,
} from './stairRailings';
import { stairContactWalls, stairWallContact, type StairContactRoom } from './stairWalls';
import { stairLayout, stairMesh, type StairInput } from './stairs';
import type { ConvexSolid } from './stairConvexSolids';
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
      // the path follows the wall top (rail top = top + 0.05)
      expect(wells[0]!.surface[i]).toBeGreaterThan(0);
      expect(q[1]).toBeCloseTo(wells[0]!.surface[i]! + 0.05, 9);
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
    // The opening starts 0.45 m after the stair's origin (the first treads are not under the headroom limit): origin x -0.4 puts its
    // short end 5 cm from the upper room's wall at x = 0 (inside the 8 cm clearance), so the guard is left out along it.
    const s = homeStairs(inp({ ...params, origin: [-0.4, 1] }))[0]!;
    expect(s.railings).not.toBeNull();
    const free = homeStairs(inp(params))[0]!;
    const len = (g: StairRailingsGeometry) => g.paths.filter((q) => q.kind === 'guard').reduce((t, q) => t + q.points.slice(1).reduce((u, v, i) => u + d2(q.points[i]!, v), 0), 0);
    expect(len(s.railings!)).toBeLessThan(len(free.railings!) - 0.5);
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
    // The guard (a straight run, spacing - width) is switched off: this is the rail's own arc gap.
    const wide = rad('SPIRAL', { outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 }, stairwellGuard: false });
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

// ---- P3-6h h1 ----------------------------------------------------------------------------------------------------------

const rectPoly = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const withWalls = (p: StairInput, rooms: StairContactRoom[], extra: { stairwell?: boolean; upperPolygons?: Vec2[][]; walls?: [Vec2, Vec2][] } = {}): StairRailingsGeometry | null => {
  const layout = stairLayout(p, 0, H);
  const well = stairWellGeometry(layout, p, 0, H);
  const stairwell = extra.stairwell ? stairwellOpening(layout, H, { exclude: well?.exclude ?? [] }) : undefined;
  return stairRailings({ layout, params: p, lowerY: 0, upperY: H, well, stairwell, upperWalls: extra.walls, upperPolygons: extra.upperPolygons, wallContact: stairWallContact(layout, p, stairContactWalls(rooms)) });
};
const kinds = (g: StairRailingsGeometry | null) => g!.paths.map((q) => q.kind);
const tris = (m: { indices: Uint32Array } | null) => (m ? m.indices.length / 3 : 0);

describe('auto-wall (P3-6h h1.2)', () => {
  // straight stair walking +X: left edge z = -0.5, right edge z = +0.5, x 0 .. 3.25; wall 5 cm outside the right edge
  const roomR: StairContactRoom = { polygon: rectPoly(-1, -3, 5, 0.55) };
  const sp = base({ railings: both() });

  it('unset wallSide and wallHandrail: the wall side gets a wall handrail, no balusters and no newels; the free side keeps its rail', () => {
    const g = withWalls(base({ railings: both({ newel: { at: 'START', finial: 'BALL' } }) }), [roomR])!;
    expect(kinds(g).sort()).toEqual(['inner', 'wall']);
    expect(g.autoWall).toEqual({ left: false, right: true, inner: false, outer: true });
    // the inner (left) side is untouched; the newel at the wall side start is gone
    expect(g.newels).toHaveLength(1);
    expect(g.newels[0]!.foot[2]).toBeLessThan(0);
    const wall = path(g, 'wall');
    expect(wall.style).toBe('HANDRAIL');
    expect(wall.balusters).toEqual([]);
    // 0.065 inside the stair edge, 0.90 above the nosing line
    wall.points.forEach((q) => expect(q[2]).toBeCloseTo(0.5 - 0.065, 9));
    wall.points.forEach((q, i) => expect(q[1]).toBeCloseTo(wall.surface[i]! + 0.9, 9));
    // brackets at most 1 m apart, pointing at the wall (+z)
    expect(g.brackets.length).toBeGreaterThanOrEqual(4);
    g.brackets.forEach((b) => {
      expect(b.toWall[0]).toBeCloseTo(0, 9);
      expect(b.toWall[1]).toBeCloseTo(1, 9);
    });
    const xs = g.brackets.map((b) => b.at[0]).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('explicit wallHandrail NONE wins: the stair keeps both rails and draws no wall handrail', () => {
    const g = withWalls(base({ railings: both({ wallHandrail: 'NONE' }) }), [roomR])!;
    expect(kinds(g).sort()).toEqual(['inner', 'outer']);
    expect(g.autoWall).toEqual({ left: false, right: false, inner: false, outer: false });
    expect(g.brackets).toEqual([]);
  });

  it('explicit wallSide (NONE or LEFT) wins over the contact', () => {
    for (const wallSide of ['NONE', 'LEFT'] as const) {
      const g = withWalls(base({ wallSide, railings: both() }), [roomR])!;
      expect(g.autoWall.right).toBe(false);
      expect(kinds(g)).not.toContain('wall');
    }
    // and then the stair is exactly what it is without any contact
    expect(withWalls(base({ wallSide: 'LEFT', railings: both() }), [roomR])!.paths.map((q) => q.points)).toEqual(build(base({ wallSide: 'LEFT', railings: both() })).paths.map((q) => q.points));
  });

  it('an explicit wallHandrail (any value) keeps today\'s behaviour: the contact is not used', () => {
    const g = withWalls(base({ railings: both({ wallHandrail: 'RIGHT' }) }), [roomR])!;
    expect(g.autoWall.right).toBe(false);
    expect(kinds(g).sort()).toEqual(['inner', 'outer', 'wall']);
  });

  it('no contact input, or a free-standing stair: nothing changes', () => {
    const plain = build(sp);
    expect(plain.autoWall).toEqual({ left: false, right: false, inner: false, outer: false });
    const free = withWalls(sp, [{ polygon: rectPoly(-4, -4, 8, 4) }])!;
    expect(kinds(free).sort()).toEqual(['inner', 'outer']);
    expect(free.paths.length).toBe(plain.paths.length);
  });

  it('a door in the wall: the rail stays in front of the door, the wall handrail covers the rest', () => {
    // wall z = 0.55 is edge 2 (x = 5 to -1); door x 1.4 .. 2.3
    const g = withWalls(sp, [{ polygon: rectPoly(-1, -3, 5, 0.55), openings: [{ wallIndex: 2, offset: 2.7, width: 0.9 }] }])!;
    const outer = g.paths.filter((q) => q.kind === 'outer');
    const wall = g.paths.filter((q) => q.kind === 'wall');
    expect(wall).toHaveLength(2);
    expect(outer).toHaveLength(1);
    const xs = outer[0]!.points.map((q) => q[0]);
    expect(Math.min(...xs)).toBeGreaterThan(1.3);
    expect(Math.max(...xs)).toBeLessThan(2.4);
    for (const b of outer[0]!.balusters) {
      expect(b.foot[0]).toBeGreaterThan(1.3);
      expect(b.foot[0]).toBeLessThan(2.4);
    }
    expect(g.autoWall.right).toBe(true);
  });

  it('the auto-wall on the left of a straight stair is the inner side; clockwise and counter-clockwise rooms agree', () => {
    const poly = rectPoly(-1, -0.55, 5, 3);
    const a = withWalls(sp, [{ polygon: poly }])!;
    const b = withWalls(sp, [{ polygon: [...poly].reverse() }])!;
    expect(a.autoWall).toEqual({ left: true, right: false, inner: true, outer: false });
    expect(b.autoWall).toEqual(a.autoWall);
    expect(kinds(a).sort()).toEqual(['outer', 'wall']);
    expect(b.paths.map((q) => q.points.length)).toEqual(a.paths.map((q) => q.points.length));
  });

  it('U with winders: the outer flights and the winder chain get wall handrails that meet at the same height', () => {
    const p = U({ landing: WIND, flightSplit: 5, railings: both() });
    const layout = stairLayout(p, 0, H);
    const xs = layout.footprint.map((q) => q[0]);
    const zs = layout.footprint.map((q) => q[1]);
    const room = { polygon: rectPoly(Math.min(...xs) - 0.05, Math.min(...zs) - 0.05, Math.max(...xs) + 0.05, Math.max(...zs) + 0.05) };
    const g = withWalls(p, [room])!;
    expect(g.autoWall.outer).toBe(true);
    expect(kinds(g)).not.toContain('outer');
    const walls = g.paths.filter((q) => q.kind === 'wall');
    expect(walls.length).toBe(3); // flight 1, the winder chain, flight 2
    // a wall handrail chain: every pair of ends that touch have the same height (no steps between flight and winders)
    const ends = walls.flatMap((q) => [q.points[0]!, q.points[q.points.length - 1]!]);
    let touching = 0;
    for (let i = 0; i < ends.length; i++)
      for (let j = i + 1; j < ends.length; j++) if (Math.hypot(ends[i]![0] - ends[j]![0], ends[i]![2] - ends[j]![2]) < 0.02) {
        touching++;
        expect(Math.abs(ends[i]![1] - ends[j]![1])).toBeLessThan(0.02);
      }
    expect(touching).toBe(2);
    // the inner rail goes round the core untouched
    expect(g.paths.filter((q) => q.kind === 'inner')).toHaveLength(1);
  });

  it('winder wall handrail: mesh is finite, brackets are within a metre of each other along the path', () => {
    const p = U({ landing: WIND, flightSplit: 5, railings: both() });
    const layout = stairLayout(p, 0, H);
    const xs = layout.footprint.map((q) => q[0]);
    const zs = layout.footprint.map((q) => q[1]);
    const g = withWalls(p, [{ polygon: rectPoly(Math.min(...xs) - 0.05, Math.min(...zs) - 0.05, Math.max(...xs) + 0.05, Math.max(...zs) + 0.05) }])!;
    finite(g.mesh!);
    expect(g.brackets.length).toBeGreaterThan(6);
    g.brackets.forEach((b) => expect(Math.hypot(b.toWall[0], b.toWall[1])).toBeCloseTo(1, 9));
  });
});

describe('continuous inner handrail through the winders (P3-6h h1.5)', () => {
  it('BALUSTER inner rail: one path from flight 1 to flight 2 with no break at the turn', () => {
    const p = U({ landing: WIND, flightSplit: 5, railings: both() });
    const g = build(p);
    const inner = g.paths.filter((q) => q.kind === 'inner');
    expect(inner).toHaveLength(1);
    expect(maxGap(inner[0]!.points)).toBeLessThan(0.6);
    const layout = stairLayout(p, 0, H);
    expect(inner[0]!.points[0]![0]).toBeCloseTo(layout.flights[0]!.risers[0]!.at[0], 1);
    expect(inner[0]!.points[inner[0]!.points.length - 1]![1]).toBeCloseTo(H + 0.9, 6);
    expect(inner[0]!.turns.length).toBeGreaterThan(0);
  });
  it('LOW_WALL well with handrailOnTop: one well handrail through the winders', () => {
    const p = U({ landing: WIND, flightSplit: 5, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } } as StairWell, railings: both() });
    const g = build(p);
    const well = g.paths.filter((q) => q.kind === 'well');
    expect(well).toHaveLength(1);
    expect(maxGap(well[0]!.points)).toBeLessThan(0.6);
    // the low wall replaces the inner rail
    expect(g.paths.filter((q) => q.kind === 'inner')).toHaveLength(0);
  });
});

describe('top end (P3-6h h1.3)', () => {
  const p = base({ railings: both() });
  const g = build(p, { stairwell: true });
  const guard = g.paths.filter((q) => q.kind === 'guard');

  it('the flight rail ends on the first guard point at edge height after a 0.25 m rise', () => {
    expect(guard.length).toBeGreaterThan(0);
    for (const side of ['inner', 'outer'] as const) {
      const rail = path(g, side);
      const end = rail.points[rail.points.length - 1]!;
      expect(rail.joinEnd).toBe(true);
      expect(end[1]).toBeCloseTo(H + 1.1, 9);
      const ends = guard.flatMap((q) => [q.points[0]!, q.points[q.points.length - 1]!]);
      expect(Math.min(...ends.map((e) => d2(e, end)))).toBeLessThan(1e-9);
      // the point before is the foot of the gooseneck: TOP_JOIN_RISE_LENGTH back along the flight, at flight height
      const pre = rail.points[rail.points.length - 2]!;
      expect(pre[0]).toBeCloseTo(3.25 - TOP_JOIN_RISE_LENGTH, 9);
      expect(pre[1]).toBeGreaterThan(H + 0.6);
      expect(pre[1]).toBeLessThan(H + 1.0);
      expect(d2(pre, end)).toBeLessThan(TOP_JOIN_RISE_LENGTH + TOP_JOIN_DISTANCE);
      // the join point has an edge role, the rest flight
      expect(rail.role[rail.role.length - 1]).toBe('edge');
      expect(rail.surface[rail.surface.length - 1]).toBe(H);
    }
    expect(guard.some((q) => q.joinStart || q.joinEnd)).toBe(true);
  });

  it('no overhang at free ends: the rail box ends at the last riser; joined ends and joints keep it', () => {
    // GLASS keeps the balusters out: only the handrail boxes reach furthest in x
    const noGuard = build(base({ railings: { inner: { kind: 'GLASS' }, outer: { kind: 'GLASS' } } }));
    expect(noGuard.paths.every((q) => !q.joinEnd && !q.joinStart)).toBe(true);
    // the sloped end face of the box reaches ~0.03 past the point; the 0.025 overhang used to add to that (3.30)
    expect(bounds(noGuard.mesh!).x1).toBeGreaterThan(3.25);
    expect(bounds(noGuard.mesh!).x1).toBeLessThan(3.29);
    expect(bounds(noGuard.mesh!).x0).toBeGreaterThan(-0.03);
    // a joint between two segments is still extended: a landing stair is one closed solid at the corners
    const l = build(L({ railings: { inner: { kind: 'GLASS' }, outer: { kind: 'GLASS' } } }));
    finite(l.mesh!);
  });

  it('a rail whose end has no guard nearby ends where it was, with a newel at the free end (newel set, stairwell known)', () => {
    const q = build(base({ railings: both({ newel: { at: 'START', finial: 'FLAT' }, stairwellGuard: false }) }), { stairwell: true });
    expect(q.paths.some((r) => r.kind === 'guard')).toBe(false);
    for (const side of ['inner', 'outer'] as const) {
      const rail = path(q, side);
      expect(rail.joinEnd).toBe(false);
      expect(rail.points[rail.points.length - 1]![0]).toBeCloseTo(3.25, 9);
    }
    // two start newels and two end newels
    expect(q.newels).toHaveLength(4);
    // E22d: the end posts stand on the last tread, half the FLAT cap (0.055 m) before the rail end
    const ends = q.newels.filter((n) => Math.abs(n.foot[0] - (3.25 - 0.055)) < 1e-6);
    expect(ends).toHaveLength(2);
    ends.forEach((n) => expect(n.foot[1]).toBeCloseTo(H, 9));
    // newel NONE: no newel anywhere
    expect(build(base({ railings: both({ stairwellGuard: false }) }), { stairwell: true }).newels).toEqual([]);
  });

  it('a joined top end gets no newel', () => {
    const q = build(base({ railings: both({ newel: { at: 'START', finial: 'BALL' } }) }), { stairwell: true });
    expect(q.newels.every((n) => n.foot[0] < 1)).toBe(true);
  });

  it('the well handrail joins a guard end that is within reach, otherwise it ends where it was', () => {
    const wp = U({ well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } } as StairWell, railings: both() });
    const w = build(wp, { stairwell: true });
    const well = w.paths.filter((q) => q.kind === 'well');
    expect(well.length).toBeGreaterThan(0);
    finite(w.mesh!);
    for (const q of well) if (q.joinEnd) expect(q.points[q.points.length - 1]![1]).toBeCloseTo(H + 1.1, 9);
  });
});

describe('guard clip (P3-6h h1.4)', () => {
  const p = base({ railings: both() });
  it('without upper polygons the guard is unchanged', () => {
    const g = build(p, { stairwell: true });
    const x0 = Math.min(...g.paths.filter((q) => q.kind === 'guard').flatMap((q) => q.points.map((v) => v[0])));
    expect(x0).toBeCloseTo(0.7 - 0.03, 9);
    const empty = withWalls(p, [], { stairwell: true, upperPolygons: [] })!;
    expect(empty.paths.find((q) => q.kind === 'guard')!.points).toEqual(path(g, 'guard').points);
  });
  it('pieces outside every upper polygon (by more than the margin) are dropped', () => {
    // the opening is x 0.7 .. 3.25; the upper room starts at x = 1.0
    const g = withWalls(p, [], { stairwell: true, upperPolygons: [rectPoly(1, -3, 6, 3)] })!;
    const guard = g.paths.filter((q) => q.kind === 'guard');
    expect(guard.length).toBeGreaterThan(0);
    const x0 = Math.min(...guard.flatMap((q) => q.points.map((v) => v[0])));
    expect(x0).toBeGreaterThanOrEqual(1 - GUARD_CLIP_MARGIN - 0.02);
    expect(x0).toBeLessThan(1);
    // the back edge of the opening (x = 0.7, 0.3 m outside) is gone
    for (const q of guard) for (let i = 1; i < q.points.length; i++) expect(Math.abs(q.points[i]![0] - q.points[i - 1]![0]) > 1e-6 || Math.abs(q.points[i]![2] - q.points[i - 1]![2]) > 1e-6).toBe(true);
    expect(g.planLines.upper.length).toBe(guard.length);
  });
  it('a piece within the margin outside the polygon is kept (the boundary counts as inside)', () => {
    const near = withWalls(p, [], { stairwell: true, upperPolygons: [rectPoly(0.7 + 0.1, -3, 6, 3)] })!;
    const x0 = Math.min(...near.paths.filter((q) => q.kind === 'guard').flatMap((q) => q.points.map((v) => v[0])));
    expect(x0).toBeCloseTo(0.7 - 0.03, 9);
  });
  it('with polygons the wall rule is 8 cm; without, 5 cm', () => {
    // a wall line 7 cm outside the right edge of the opening (z = 0.57): within 8 cm, not within 5 cm of the guard edge z = 0.5
    const wall: [Vec2, Vec2] = [[0, 0.57], [6, 0.57]];
    const without = withWalls(p, [], { stairwell: true, walls: [wall] })!;
    const withPoly = withWalls(p, [], { stairwell: true, walls: [wall], upperPolygons: [rectPoly(-1, -3, 6, 3)] })!;
    const pts = (g: StairRailingsGeometry) => g.paths.filter((q) => q.kind === 'guard').flatMap((q) => q.points);
    // the guard runs along z = +0.5 (offset 0.03 -> z = 0.53); the 7 cm wall distance blocks it only with polygons
    expect(pts(without).some((v) => v[2] > 0.5)).toBe(true);
    expect(pts(withPoly).some((v) => v[2] > 0.5)).toBe(false);
  });
});

describe('TURNED balusters (P3-6h h1.6)', () => {
  const sq = base({ railings: { outer: BAL } });
  const tu = base({ railings: { outer: { ...BAL, style: 'TURNED' } } });
  it('the lathe profile has at most 8 segments; widest = BALUSTER_WIDTH, narrowest = TURNED_NECK_WIDTH', () => {
    expect(TURNED_PROFILE.length - 1).toBe(TURNED_PROFILE_SEGMENTS);
    expect(TURNED_PROFILE_SEGMENTS).toBeLessThanOrEqual(8);
    expect(2 * Math.max(...TURNED_PROFILE.map((q) => q[1]))).toBeCloseTo(TURNED_BULB_WIDTH, 12);
    expect(TURNED_BULB_WIDTH).toBe(BALUSTER_WIDTH);
    expect(2 * Math.min(...TURNED_PROFILE.map((q) => q[1]))).toBeLessThan(TURNED_NECK_WIDTH + 1e-12);
    expect(2 * TURNED_PROFILE[4]![1]).toBeCloseTo(TURNED_NECK_WIDTH, 12);
    expect(TURNED_PROFILE.map((q) => q[0])).toEqual([...TURNED_PROFILE.map((q) => q[0])].sort((a, b) => a - b));
  });
  it('the path says TURNED only for BALUSTER with style TURNED', () => {
    expect(path(build(tu), 'outer').balusterStyle).toBe('TURNED');
    expect(path(build(sq), 'outer').balusterStyle).toBe('SQUARE');
    expect(path(build(base({ railings: { outer: { kind: 'GLASS', style: 'TURNED' } } })), 'outer').balusterStyle).toBe('SQUARE');
  });
  it('each baluster is 8 profile segments x 8 sectors = 128 triangles (a box is 12)', () => {
    const a = build(sq);
    const b = build(tu);
    const n = path(b, 'outer').balusters.length;
    expect(n).toBe(path(a, 'outer').balusters.length);
    expect(tris(b.mesh) - tris(a.mesh)).toBe(n * (2 * TURNED_PROFILE_SEGMENTS * 8 - 12));
    finite(b.mesh!);
    // a turned baluster is no wider than the square one
    const bb = bounds(b.mesh!);
    const ba = bounds(a.mesh!);
    expect(bb.z1).toBeLessThanOrEqual(ba.z1 + 1e-9);
  });
  it('the gap check uses the neck width', () => {
    expect(balusterClearGap(0.12, 'TURNED')).toBeCloseTo(0.12 - TURNED_NECK_WIDTH, 12);
    expect(balusterClearGap(0.12, 'SQUARE')).toBeCloseTo(0.12 - BALUSTER_WIDTH, 12);
    expect(balusterClearGap(0.12, 'TURNED')).toBeGreaterThan(balusterClearGap(0.12, 'SQUARE'));
    // the real neighbour distance (<= spacing) minus the neck is the widest opening between two turned balusters
    const rail = path(build(tu), 'outer');
    for (let i = 1; i < rail.balusters.length; i++) expect(d2(rail.balusters[i - 1]!.foot, rail.balusters[i]!.foot) - TURNED_NECK_WIDTH).toBeLessThanOrEqual(balusterClearGap(0.12, 'TURNED') + 1e-9);
  });
  it('railings.guard.style sets the guard independently of the sides', () => {
    const g = build(base({ railings: both({ guard: { style: 'TURNED' } }) }), { stairwell: true });
    expect(g.paths.filter((q) => q.kind === 'guard').every((q) => q.balusterStyle === 'TURNED')).toBe(true);
    expect(g.paths.filter((q) => q.kind === 'inner' || q.kind === 'outer').every((q) => q.balusterStyle === 'SQUARE')).toBe(true);
    // a TURNED outer rail does not turn the guard; absent guard keeps the square guard
    const h = build(base({ railings: { inner: BAL, outer: { ...BAL, style: 'TURNED' } } }), { stairwell: true });
    expect(path(h, 'outer').balusterStyle).toBe('TURNED');
    expect(h.paths.filter((q) => q.kind === 'guard').every((q) => q.balusterStyle === 'SQUARE')).toBe(true);
    finite(g.mesh!);
  });
  it('turned spiral rails too', () => {
    const spiral = {
      version: 3, type: 'HELICAL', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25,
      radial: { outerRadius: 1.2, innerRadius: 0.2, totalAngle: 270, rotation: 'CW' },
      railings: { outer: { ...BAL, style: 'TURNED' } },
    } as unknown as StairInput;
    const layout = stairLayout(spiral, 0, H);
    const g = stairRailings({ layout, params: spiral, lowerY: 0, upperY: H })!;
    expect(path(g, 'outer').balusterStyle).toBe('TURNED');
    finite(g.mesh!);
  });
});

describe('solid emission', () => {
  it('matches the original mesh vertices for rail styles and turned balusters', async () => {
    const { railingsMesh } = await import('./stairRailings');
    const { convexSolidBounds } = await import('./stairConvexSolids');
    for (const railings of [both(), { inner: { kind: 'GLASS' as const, height: 0.9 } }, { outer: { kind: 'BAR' as const, height: 0.9 } }, { outer: { ...BAL, style: 'TURNED' as const }, newel: { at: 'START' as const, finial: 'BALL' as const } }]) {
      const g = build(base({ railings }));
      const solids: ConvexSolid[] = [];
      const mesh = railingsMesh(g.paths, g.newels, g.brackets, solids)!;
      expect(mesh.positions).toEqual(g.mesh!.positions);
      expect(solids.length).toBeGreaterThan(0);
      for (const solid of solids) {
        expect(() => convexSolidBounds(solid)).not.toThrow();
        for (const vertex of solid.vertices) {
          let found = false;
          for (let i = 0; i < mesh.positions.length; i += 3) if (Math.hypot(mesh.positions[i]! - vertex[0], mesh.positions[i + 1]! - vertex[1], mesh.positions[i + 2]! - vertex[2]) < 1e-5) { found = true; break; }
          expect(found).toBe(true);
        }
      }
    }
  });
});
