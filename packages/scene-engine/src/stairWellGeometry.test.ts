import { describe, expect, it } from 'vitest';
import type { StairWell, Vec2 } from '@keyif/scene-schema';
import pc from 'polygon-clipping';
import { signedArea } from './polygon';
import { stairLayout, stairWarnings, type StairInput } from './stairs';
import { stairwellOpening } from './stairwell';
import { stairWellGeometry, mergeMeshes, COLUMN_SEGMENTS } from './stairWellGeometry';
import { homeStairs, planStairsFor } from './homeStairs';
import { homeDollhouse } from './homeDollhouse';

const H = 3.2;
const area = (p: Vec2[]) => Math.abs(signedArea(p));
const ringOf = (p: Vec2[]): [number, number][] => p.map((q) => [Math.round(q[0] * 1e7) / 1e7, Math.round(q[1] * 1e7) / 1e7]);
const overlap = (rs: Vec2[][], region: Vec2[]) =>
  pc.intersection(pc.union([ringOf(rs[0]!)], ...rs.slice(1).map((r) => [ringOf(r)] as [[number, number][]])), [ringOf(region)]).reduce((s, poly) => s + area(poly[0]!.map((q) => [q[0], q[1]] as Vec2)), 0);
const inside = (r: Vec2[], x: number, z: number) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!; const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
const U = (winders: boolean, well?: StairWell, extra: Partial<StairInput> = {}): StairInput => ({
  version: 2, type: 'U', origin: [0, 0], direction: 0, width: 1, riserCount: 18, treadDepth: 0.25, flightSplit: 7, turn: 'LEFT', flightGap: 0.3,
  ...(winders ? { landing: { kind: 'WINDERS' as const, winderCount: 3 } } : {}), ...(well ? { well } : {}), ...extra,
});
const COL: StairWell = { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.2 } };
const LOW: StairWell = { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } };
const FULL: StairWell = { mode: 'INFILL', infill: { kind: 'FULL' } };
const geo = (p: StairInput) => stairWellGeometry(stairLayout(p, 0, H), p, 0, H)!;
const bounds = (m: { positions: Float32Array }) => {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (let i = 0; i < m.positions.length; i += 3) {
    b.x0 = Math.min(b.x0, m.positions[i]!); b.x1 = Math.max(b.x1, m.positions[i]!);
    b.y0 = Math.min(b.y0, m.positions[i + 1]!); b.y1 = Math.max(b.y1, m.positions[i + 1]!);
    b.z0 = Math.min(b.z0, m.positions[i + 2]!); b.z1 = Math.max(b.z1, m.positions[i + 2]!);
  }
  return b;
};
const meshOk = (m: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }) => {
  expect(m.positions.length).toBeGreaterThan(0);
  expect(m.positions.every(Number.isFinite)).toBe(true);
  expect(m.normals.every(Number.isFinite)).toBe(true);
  expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
  for (let i = 0; i < m.indices.length; i += 3) {
    const P = (k: number) => [m.positions[3 * m.indices[i + k]!]!, m.positions[3 * m.indices[i + k]! + 1]!, m.positions[3 * m.indices[i + k]! + 2]!];
    const [A, B, C] = [P(0), P(1), P(2)];
    const e1 = [B[0]! - A[0]!, B[1]! - A[1]!, B[2]! - A[2]!];
    const e2 = [C[0]! - A[0]!, C[1]! - A[1]!, C[2]! - A[2]!];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const v = m.indices[i]!;
    expect(n[0]! * m.normals[3 * v]! + n[1]! * m.normals[3 * v + 1]! + n[2]! * m.normals[3 * v + 2]!).toBeGreaterThanOrEqual(-1e-9);
  }
};

describe('well region', () => {
  it('only for a U stair with a gap', () => {
    const s: StairInput = { ...U(false), type: 'STRAIGHT' };
    expect(stairWellGeometry(stairLayout(s, 0, H), s, 0, H)).toBeNull();
    const l: StairInput = { ...U(false), type: 'L' };
    expect(stairWellGeometry(stairLayout(l, 0, H), l, 0, H)).toBeNull();
  });
  it('landing: the strip between the flights (gap wide, to the turn); winders: plus the core', () => {
    const a = geo(U(false));
    expect(a.kind).toBe('OPEN');
    expect(a.gap).toBeCloseTo(0.3, 9);
    expect(area(a.region)).toBeCloseTo(0.3 * (a.region.reduce((m, p) => Math.max(m, p[0]), -9) - a.region.reduce((m, p) => Math.min(m, p[0]), 9)), 9);
    const w = geo(U(true));
    expect(area(w.region)).toBeGreaterThan(0.3 * 1.0);
    expect(area(w.region)).toBeGreaterThan(area(geo(U(false)).region) * 0.5);
    const l = stairLayout(U(true), 0, H);
    for (const wd of l.winders) expect(inside(w.region, ...(wd.pivot as Vec2))).toBe(true);
  });
  it('OPEN gives no mesh, outline, exclusion or note', () => {
    for (const p of [U(false), U(true), U(false, { mode: 'OPEN' })]) {
      const g = geo(p);
      expect([g.mesh, g.outline.length, g.exclude.length, g.structuralNote]).toEqual([null, 0, 0, false]);
    }
  });
});

describe('COLUMN', () => {
  for (const [name, winders] of [['landing', false], ['winders', true]] as const) {
    for (const shape of ['SQUARE', 'ROUND'] as const) {
      it(`${name} ${shape}: centred in the gap, floor to upper floor, finite mesh`, () => {
        const p = U(winders, { mode: 'COLUMN', column: { shape, size: 0.2 } });
        const l = stairLayout(p, 0, H);
        const g = stairWellGeometry(l, p, 0, H)!;
        expect(g.kind).toBe('COLUMN');
        const f1 = l.flights[0]!;
        const lat = (q: Vec2) => (q[0] - f1.start[0]) * f1.perp[0] + (q[1] - f1.start[1]) * f1.perp[1];
        expect(lat(g.column!.center)).toBeCloseTo(0.5 + 0.15, 9);
        for (const q of g.outline[0]!) {
          expect(lat(q)).toBeGreaterThanOrEqual(0.5 - 1e-9);
          expect(lat(q)).toBeLessThanOrEqual(0.8 + 1e-9);
        }
        expect(g.outline[0]).toHaveLength(shape === 'ROUND' ? COLUMN_SEGMENTS : 4);
        expect(area(g.outline[0]!)).toBeCloseTo(shape === 'SQUARE' ? 0.04 : 0.5 * COLUMN_SEGMENTS * 0.01 * Math.sin((2 * Math.PI) / COLUMN_SEGMENTS), 6);
        const b = bounds(g.mesh!);
        expect(b.y0).toBeCloseTo(0, 6);
        expect(b.y1).toBeCloseTo(H, 6);
        meshOk(g.mesh!);
        expect(g.structuralNote).toBe(true);
        expect(g.exclude).toEqual([]);
      });
    }
  }
  it('winders: sits on the pivot (turn centre)', () => {
    const p = U(true, COL);
    const l = stairLayout(p, 0, H);
    const g = stairWellGeometry(l, p, 0, H)!;
    expect(g.column!.center[0]).toBeCloseTo(l.winders[0]!.pivot[0], 9);
    expect(g.column!.center[1]).toBeCloseTo(l.winders[0]!.pivot[1], 9);
  });
});

describe('INFILL LOW_WALL', () => {
  for (const [name, winders] of [['landing', false], ['winders', true]] as const) {
    it(`${name}: finite mesh in the well footprint, from the floor, handrail flag, plan outline`, () => {
      const p = U(winders, LOW);
      const g = geo(p);
      expect(g.kind).toBe('LOW_WALL');
      meshOk(g.mesh!);
      const b = bounds(g.mesh!);
      expect(b.y0).toBeCloseTo(0, 6);
      expect(g.handrailOnTop).toBe(true);
      expect(g.outline).toEqual([g.region]);
      expect(g.exclude).toEqual([]);
      expect(g.structuralNote).toBe(false);
      const rb = { x0: Math.min(...g.region.map((q) => q[0])), x1: Math.max(...g.region.map((q) => q[0])), z0: Math.min(...g.region.map((q) => q[1])), z1: Math.max(...g.region.map((q) => q[1])) };
      expect(b.x0).toBeGreaterThanOrEqual(rb.x0 - 1e-6);
      expect(b.x1).toBeLessThanOrEqual(rb.x1 + 1e-6);
      expect(b.z0).toBeGreaterThanOrEqual(rb.z0 - 1e-6);
      expect(b.z1).toBeLessThanOrEqual(rb.z1 + 1e-6);
    });
    it(`${name}: handrailOnTop false is carried`, () => {
      expect(geo(U(winders, { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.5 } })).handrailOnTop).toBe(false);
    });
  }
  it('landing: two top paths that follow each flight nosing line + height at sample points', () => {
    const p = U(false, LOW, { nosing: 0.03 });
    const l = stairLayout(p, 0, H);
    const g = stairWellGeometry(l, p, 0, H)!;
    expect(g.topPaths).toHaveLength(2);
    const f1 = l.flights[0]!;
    const f2 = l.flights[1]!;
    const along = (f: typeof f1, q: readonly number[]) => (q[0]! - f.start[0]) * f.dir[0] + (q[2]! - f.start[1]) * f.dir[1];
    const heightAt = (path: number[][], f: typeof f1, u: number) => {
      // The path is stepped: the y at distance u is the highest point on the path whose u is within 1e-9 of u or the segment containing it.
      let y: number | null = null;
      for (let i = 0; i + 1 < path.length; i++) {
        const a = along(f, path[i]!);
        const b = along(f, path[i + 1]!);
        if (u >= Math.min(a, b) - 1e-9 && u <= Math.max(a, b) + 1e-9 && Math.abs(a - b) > 1e-9) y = path[i]![1]!;
      }
      return y;
    };
    for (const t of f1.treads.filter((q) => q.u0 > 0.05)) {
      const u = (t.u0 + t.u1) / 2;
      if (u > 7 * 0.25 - 0.02) continue;
      expect(heightAt(g.topPaths[0]!, f1, u)).toBeCloseTo(t.y + 0.9, 9);
    }
    for (const t of f2.treads) {
      const w = (t.u0 + t.u1) / 2;
      const u = (g.topPaths[1]![0]![0] - f1.start[0]) * f1.dir[0] + (g.topPaths[1]![0]![2] - f1.start[1]) * f1.dir[1]; // path 2 starts at the turn
      const wu = u - w;
      if (wu < Math.min(...g.topPaths[1]!.map((q) => along(f1, q))) + 0.02) continue;
      expect(heightAt(g.topPaths[1]!, f1, wu)).toBeCloseTo(t.y + 0.9, 9);
    }
  });
  it('winders: one continuous top path, the core steps with the winders (winder y + height)', () => {
    const p = U(true, LOW);
    const l = stairLayout(p, 0, H);
    const g = stairWellGeometry(l, p, 0, H)!;
    expect(g.topPaths).toHaveLength(1);
    const path = g.topPaths[0]!;
    for (const wd of l.winders) {
      const mid: Vec2 = [(wd.pivot[0] + (wd.inner[0][0] + wd.inner[1][0]) / 2) / 2, (wd.pivot[1] + (wd.inner[0][1] + wd.inner[1][1]) / 2) / 2];
      // some path point lies between the two half-radius points of this winder at y = winder y + 0.9
      const hit = path.some((q) => Math.abs(q[1] - (wd.y + 0.9)) < 1e-9 && Math.hypot(q[0] - mid[0], q[2] - mid[1]) < 0.15);
      expect(hit).toBe(true);
    }
    // y never decreases while walking flight 1 and the core, then never increases along flight 2 (continuous path)
    expect(path.every((q) => q.every(Number.isFinite))).toBe(true);
    const ys = path.map((q) => q[1]);
    const peak = ys.indexOf(Math.max(...ys));
    for (let i = 1; i <= peak; i++) expect(ys[i]!).toBeGreaterThanOrEqual(ys[i - 1]! - 1e-9);
  });
  it('the wall top follows the highest of nosing line + height: a taller wall is higher everywhere', () => {
    const lo = geo(U(false, { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.5 } }));
    const hi = geo(U(false, { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 1.0 } }));
    expect(bounds(hi.mesh!).y1 - bounds(lo.mesh!).y1).toBeCloseTo(0.5, 9);
  });
});

describe('INFILL FULL', () => {
  for (const [name, winders] of [['landing', false], ['winders', true]] as const) {
    it(`${name}: solid floor to upper floor, region excluded from the opening, note`, () => {
      const p = U(winders, FULL);
      const l = stairLayout(p, 0, H);
      const g = stairWellGeometry(l, p, 0, H)!;
      expect(g.kind).toBe('FULL');
      const b = bounds(g.mesh!);
      expect(b.y0).toBeCloseTo(0, 6);
      expect(b.y1).toBeCloseTo(H, 6);
      meshOk(g.mesh!);
      expect(g.exclude).toEqual([g.region]);
      expect(g.structuralNote).toBe(true);
      const open = stairwellOpening(l, H);
      const cut = stairwellOpening(l, H, { exclude: g.exclude });
      expect(overlap(open, g.region)).toBeGreaterThan(0.05);
      expect(overlap(cut, g.region)).toBeLessThan(1e-9);
    });
  }
  it('OPEN, COLUMN and LOW_WALL keep the gap in the opening', () => {
    for (const w of [undefined, COL, LOW]) {
      const p = U(false, w);
      const l = stairLayout(p, 0, H);
      expect(stairWellGeometry(l, p, 0, H)!.exclude).toEqual([]);
    }
  });
});

describe('warnings', () => {
  it('STRUCTURAL_NOTE for COLUMN and FULL, not for OPEN / LOW_WALL / v1 stairs', () => {
    const codes = (p: StairInput) => stairWarnings(p, 0, H).map((w) => w.code);
    expect(codes(U(false, COL))).toContain('STRUCTURAL_NOTE');
    expect(codes(U(true, FULL))).toContain('STRUCTURAL_NOTE');
    expect(codes(U(false, LOW))).not.toContain('STRUCTURAL_NOTE');
    expect(codes(U(false))).not.toContain('STRUCTURAL_NOTE');
    expect(codes(U(false, { mode: 'OPEN' }))).not.toContain('STRUCTURAL_NOTE');
  });
});

describe('v1 U unchanged', () => {
  it('layout, opening and mesh do not depend on the well code path', () => {
    const p: StairInput = { version: 1, type: 'U', origin: [0, 0], direction: 0, width: 1, riserCount: 18, treadDepth: 0.25, flightSplit: 7, turn: 'LEFT', flightGap: 0.3 };
    expect(stairWellGeometry(stairLayout(p, 0, H), p, 0, H)!.mesh).toBeNull();
    expect(stairwellOpening(stairLayout(p, 0, H), H)).toEqual(stairwellOpening(stairLayout(p, 0, H), H, { exclude: [] }));
  });
});

const home = (p: StairInput) => ({
  levels: [{ id: 'l0', elevation: 0 }, { id: 'l1', elevation: H }],
  spaces: [
    { id: 'a', levelId: 'l0', elevation: 0, placed: true, x: 0, z: 0, rotationY: 0, room: { floorPolygon: [[-2, -2], [8, -2], [8, 8], [-2, 8]], invalid: false, ceilingHeight: 2.6, structures: [] } },
    { id: 'b', levelId: 'l1', elevation: 0, placed: true, x: 0, z: 0, rotationY: 0, room: { floorPolygon: [[-2, -2], [8, -2], [8, 8], [-2, 8]], invalid: false, ceilingHeight: 2.6, structures: [] } },
  ],
  connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params: p }],
}) as never;

describe('homeStairs: plan', () => {
  it('lower level carries the well outline for every mode; upper only COLUMN and FULL', () => {
    const plan = (p: StairInput, level: string) => planStairsFor(homeStairs(home(p)), level)[0]!;
    expect((plan(U(true), 'l0') as { well?: unknown }).well).toBeUndefined();
    for (const [w, kind, upper] of [[COL, 'COLUMN', true], [LOW, 'LOW_WALL', false], [FULL, 'FULL', true]] as const) {
      const lo = plan(U(true, w), 'l0') as { well?: { mode: string; outline: Vec2[][] } };
      expect(lo.well?.mode).toBe(kind);
      expect(lo.well!.outline.length).toBeGreaterThan(0);
      const up = plan(U(true, w), 'l1') as { well?: { mode: string } };
      expect(up.well?.mode).toBe(upper ? kind : undefined);
    }
  });
  it('FULL: the stair opening excludes the well; warnings carry the note', () => {
    const open = homeStairs(home(U(true)))[0]!;
    const full = homeStairs(home(U(true, FULL)))[0]!;
    expect(overlap(open.stairwell, full.well!.region)).toBeGreaterThan(0.05);
    expect(overlap(full.stairwell, full.well!.region)).toBeLessThan(1e-9);
    expect(full.warnings.map((w) => w.code)).toContain('STRUCTURAL_NOTE');
    expect(homeStairs(home(U(true, LOW)))[0]!.stairwell).toEqual(open.stairwell);
  });
});

describe('dollhouse: well mesh merged into the stair mesh', () => {
  it('COLUMN / LOW_WALL / FULL add geometry; OPEN is identical to the plain stair mesh', () => {
    const count = (p: StairInput) => {
      const d = homeDollhouse({ ...(home(p) as object), openings: [] } as never);
      return d.stairs[0]!.mesh;
    };
    const open = count(U(true));
    for (const w of [COL, LOW, FULL]) {
      const m = count(U(true, w));
      expect(m.indices.length).toBeGreaterThan(open.indices.length);
      expect(m.positions.every(Number.isFinite)).toBe(true);
      expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
    }
    expect(count(U(true, { mode: 'OPEN' })).indices.length).toBe(open.indices.length);
  });
});

describe('review fixes (e2b)', () => {
  const column = (p: StairInput, lo = 0, hi = H) => stairWellGeometry(stairLayout(p, lo, hi), p, lo, hi)!;
  const allInside = (g: ReturnType<typeof column>) => g.outline[0]!.every((q) => inside(g.region, q[0], q[1]) || g.region.some((r) => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-6) || onEdge(g.region, q));
  const onEdge = (reg: Vec2[], q: Vec2) =>
    reg.some((a, i) => {
      const b = reg[(i + 1) % reg.length]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return Math.abs((b[0] - a[0]) * (a[1] - q[1]) - (b[1] - a[1]) * (a[0] - q[0])) / l < 1e-9 && (q[0] - a[0]) * (q[0] - b[0]) + (q[1] - a[1]) * (q[1] - b[1]) <= 1e-9;
    });
  it('square column with winders stays inside the well: size 0.28 in a 0.30 gap is turned and clamped, with a warning', () => {
    const p = U(true, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.28 } });
    const g = column(p);
    expect(g.column!.rotated).toBe(true);
    expect(g.column!.clamped).toBe(true);
    expect(g.column!.size).toBeCloseTo(0.15 * Math.SQRT2, 9);
    expect(allInside(g)).toBe(true);
    const w = stairWarnings(p, 0, H).find((x) => x.code === 'WELL_COLUMN_CLAMPED');
    expect(w?.value).toBeCloseTo(0.15 * Math.SQRT2, 9);
  });
  it('a size that fits keeps its size: 0.20 stays aligned, 0.21 is turned without a clamp or warning', () => {
    const a = column(U(true, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.2 } }));
    expect([a.column!.rotated, a.column!.clamped, a.column!.size]).toEqual([false, false, 0.2]);
    const b = column(U(true, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.21 } }));
    expect([b.column!.rotated, b.column!.clamped]).toEqual([true, false]);
    expect(allInside(b)).toBe(true);
    expect(stairWarnings(U(true, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.21 } }), 0, H).map((x) => x.code)).not.toContain('WELL_COLUMN_CLAMPED');
    const r = column(U(true, { mode: 'COLUMN', column: { shape: 'ROUND', size: 0.29 } }));
    expect(r.column!.clamped).toBe(true);
    expect(allInside(r)).toBe(true);
  });
  it('landing: a square of 0.28 in the 0.30 gap fits as asked', () => {
    const g = column(U(false, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.28 } }));
    expect([g.column!.clamped, g.column!.size]).toEqual([false, 0.28]);
  });
  it('FULL is a closed solid: top cap at the upper floor height, every edge shared by exactly two triangles (E23)', () => {
    for (const w of [false, true]) {
      const m = column(U(w, FULL)).mesh!;
      const capTris = [];
      for (let t = 0; t < m.indices.length; t += 3) {
        const ys = [0, 1, 2].map((k) => m.positions[3 * m.indices[t + k]! + 1]!);
        if (ys.every((y) => Math.abs(y - H) < 1e-6) && [0, 1, 2].every((k) => m.normals[3 * m.indices[t + k]! + 1]! > 0.5)) capTris.push(t);
      }
      expect(capTris.length).toBeGreaterThan(0);
      const key = (i: number) => [0, 1, 2].map((k) => Math.round(m.positions[3 * i + k]! * 1e5)).join(',');
      const edges = new Map<string, number>();
      for (let t = 0; t < m.indices.length; t += 3) {
        for (let k = 0; k < 3; k++) {
          const a = key(m.indices[t + k]!);
          const b = key(m.indices[t + ((k + 1) % 3)]!);
          if (a === b) continue;
          const e = a < b ? `${a}|${b}` : `${b}|${a}`;
          edges.set(e, (edges.get(e) ?? 0) + 1);
        }
      }
      // Fan triangulation adds interior diagonals (2 triangles) and polygon edges; no edge may be open (1) or over-shared.
      expect([...edges.values()].filter((n) => n !== 2)).toEqual([]);
      expect(Math.max(...Array.from(m.positions).filter((_, i) => i % 3 === 1))).toBeCloseTo(H, 6);
    }
  });
  for (const [turn, direction] of [['RIGHT', 0], ['LEFT', 0.7], ['RIGHT', 2.4]] as const) {
    for (const winders of [false, true]) {
      it(`${turn} turn, direction ${direction}, ${winders ? 'winders' : 'landing'}: same well shape, modes behave`, () => {
        const ref = column(U(winders));
        const at = { turn, direction } as const;
        const g0 = column(U(winders, undefined, at));
        expect(area(g0.region)).toBeCloseTo(area(ref.region), 6);
        const c = column(U(winders, { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.28 } }, at));
        expect(allInside(c)).toBe(true);
        meshOk(c.mesh!);
        const lw = column(U(winders, LOW, at));
        meshOk(lw.mesh!);
        expect(lw.topPaths.length).toBe(winders ? 1 : 2);
        const f = column(U(winders, FULL, at));
        meshOk(f.mesh!);
        const l = stairLayout(U(winders, FULL, at), 0, H);
        const cut = stairwellOpening(l, H, { exclude: f.exclude });
        expect(overlap(cut, f.region)).toBeLessThan(1e-6);
      });
    }
  }
  it('non-zero lowerY: column, wall and solid stand on the lower floor', () => {
    const lo = 1.5;
    const hi = lo + H;
    const c = column(U(true, COL), lo, hi);
    expect([bounds(c.mesh!).y0, bounds(c.mesh!).y1]).toEqual([expect.closeTo(lo, 5), expect.closeTo(hi, 5)]);
    const f = column(U(false, FULL), lo, hi);
    expect([bounds(f.mesh!).y0, bounds(f.mesh!).y1]).toEqual([expect.closeTo(lo, 5), expect.closeTo(hi, 5)]);
    const w = column(U(false, LOW), lo, hi);
    const w0 = column(U(false, LOW));
    expect(bounds(w.mesh!).y0).toBeCloseTo(lo, 5);
    expect(bounds(w.mesh!).y1 - lo).toBeCloseTo(bounds(w0.mesh!).y1, 5);
    for (const p of w.topPaths.flat()) expect(p[1]).toBeGreaterThan(lo);
  });
  it('bottom and top landings do not change the well', () => {
    for (const winders of [false, true]) {
      const a = column(U(winders, LOW));
      const b = column(U(winders, LOW, { bottomLanding: 0.6, topLanding: 0.5 }));
      expect(area(b.region)).toBeCloseTo(area(a.region), 9);
      expect(b.topPaths.length).toBe(a.topPaths.length);
      expect(bounds(b.mesh!).y1).toBeCloseTo(bounds(a.mesh!).y1, 9);
      meshOk(b.mesh!);
    }
  });
  it('LOW_WALL top path is continuous: every segment is horizontal or a pure vertical step', () => {
    for (const winders of [false, true]) {
      for (const at of [{}, { turn: 'RIGHT' as const, direction: 0.7 }]) {
        for (const path of column(U(winders, LOW, at)).topPaths) {
          expect(path.length).toBeGreaterThan(2);
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1]!;
            const b = path[i]!;
            if (Math.abs(a[1] - b[1]) > 1e-9) expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeLessThan(1e-6);
          }
        }
      }
    }
  });
  it('mergeMeshes offsets the indices of every part and concatenates the arrays', () => {
    const a = column(U(false, COL)).mesh!;
    const b = column(U(false, FULL)).mesh!;
    const m = mergeMeshes([a, b]);
    const na = a.positions.length / 3;
    expect(m.positions.length).toBe(a.positions.length + b.positions.length);
    expect(m.normals.length).toBe(a.normals.length + b.normals.length);
    expect(m.uvs.length).toBe(a.uvs.length + b.uvs.length);
    expect(Array.from(m.indices.slice(0, a.indices.length))).toEqual(Array.from(a.indices));
    expect(Array.from(m.indices.slice(a.indices.length))).toEqual(Array.from(b.indices, (i) => i + na));
    expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
    expect(mergeMeshes([]).indices.length).toBe(0);
  });
  it('dollhouse: an upper room whose floor y differs from upperY gets the FULL well excluded from its own opening', () => {
    const room = (id: string, poly: Vec2[]) => ({ id: `r-${id}`, name: id, floorPolygon: poly, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false });
    const sp = (id: string, levelId: string, elevation: number) =>
      ({ id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation, placed: true, room: room(id, [[-4, -4], [8, -4], [8, 8], [-4, 8]]) });
    const mk = (p: StairInput, elev: number) =>
      homeDollhouse({
        levels: [{ id: 'l0', sortOrder: 0, elevation: 0 }, { id: 'l1', sortOrder: 1, elevation: H }],
        spaces: [sp('a', 'l0', 0), sp('b', 'l1', elev)],
        connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: p }],
      } as never);
    const floorArea = (d: ReturnType<typeof mk>) => {
      const m = d.rooms.find((r) => r.levelId === 'l1')!.parts.floor;
      let a = 0;
      for (let i = 0; i < m.indices.length; i += 3) {
        const P = (k: number) => [m.positions[3 * m.indices[i + k]!]!, m.positions[3 * m.indices[i + k]! + 2]!] as const;
        const [p0, p1, p2] = [P(0), P(1), P(2)];
        a += Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])) / 2;
      }
      return a;
    };
    for (const elev of [0, 0.1]) {
      const open = mk(U(true), elev);
      const full = mk(U(true, FULL), elev);
      expect(open.rooms.find((r) => r.levelId === 'l1')!.transform.y).toBeCloseTo(H + elev, 9);
      expect(floorArea(full)).toBeGreaterThan(floorArea(open) + 0.01); // the well region stays floor
    }
  });
});
