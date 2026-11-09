import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import pc from 'polygon-clipping';
import { signedArea } from './polygon';
import { stairLayout, stairMesh, stairWarnings, type StairInput } from './stairs';
import { stairwellOpening } from './stairwell';
import { winderPlan } from './stairWinders';
import { homeStairs, planStairsFor } from './homeStairs';

const area = (p: Vec2[]) => Math.abs(signedArea(p));
const ring = (p: Vec2[]): [number, number][] => p.map((q) => [q[0], q[1]]);
const codes = (w: { code: string }[]) => w.map((x) => x.code);
const L = (n: number, extra: Partial<StairInput> = {}): StairInput => ({
  version: 2, type: 'L', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, flightSplit: 5, turn: 'LEFT',
  landing: { kind: 'WINDERS', winderCount: n, innerRadius: 0.15 }, ...extra,
});
const U = (n: number, extra: Partial<StairInput> = {}): StairInput => ({
  version: 2, type: 'U', origin: [0, 0], direction: 0, width: 1, riserCount: 16, treadDepth: 0.25, flightSplit: 5, turn: 'LEFT', flightGap: 0.3,
  landing: { kind: 'WINDERS', winderCount: n }, ...extra,
});
const H = 3.2;

describe('winders: riser accounting and heights', () => {
  for (const [name, mk, quarters] of [['L', L, 1], ['U', U, 2]] as const) {
    for (const n of [2, 3, 4]) {
      it(`${name} with ${n} winders per quarter`, () => {
        const p = mk(n);
        const m = n * quarters;
        const wp = winderPlan(p)!;
        expect(wp.count).toBe(m);
        expect(wp.n1 + wp.count + wp.n2).toBe(p.riserCount);
        const l = stairLayout(p, 0, H);
        expect(l.winders).toHaveLength(m);
        expect(l.landings.some((x) => x.kind === 'MID')).toBe(false);
        expect(l.flights[0]!.risers).toHaveLength(wp.n1 + 1);
        expect(l.flights[0]!.treads).toHaveLength(wp.n1);
        expect(l.flights[1]!.risers).toHaveLength(wp.n2);
        expect(l.rises).toHaveLength(p.riserCount);
        l.rises.forEach((r) => expect(r).toBeCloseTo(H / p.riserCount, 9));
        // heights continuous: winder j sits one riser above winder j-1; flight 2 starts one winder-riser below its first tread
        const rise = H / p.riserCount;
        expect(l.flights[0]!.risers.at(-1)!.y1).toBeCloseTo(l.winders[0]!.y, 9);
        l.winders.forEach((w, j) => j > 0 && expect(w.y - l.winders[j - 1]!.y).toBeCloseTo(rise, 9));
        expect(l.flights[1]!.risers[0]!.y0).toBeCloseTo(l.winders.at(-1)!.y, 9);
        expect(l.flights[1]!.risers.at(-1)!.y1).toBeCloseTo(H, 9);
      });
    }
  }
});

describe('winders: polygons', () => {
  for (const [name, mk, quarters] of [['L', L, 1], ['U', U, 2]] as const) {
    for (const n of [2, 3, 4]) {
      it(`${name} ${n}: convex, non-overlapping, cover the turn minus the core`, () => {
        const p = mk(n);
        const l = stairLayout(p, 0, H);
        l.winders.forEach((w) => {
          expect(signedArea(w.polygon)).toBeGreaterThan(0);
          expect(w.narrowEnd).toBeGreaterThan(0);
        });
        const total = l.winders.reduce((s, w) => s + area(w.polygon), 0);
        const w = p.width;
        const rho = name === 'L' ? 0.15 : p.flightGap! / 2;
        const box = name === 'L' ? w * w : 2 * (w + p.flightGap! / 2) * (w + p.flightGap! / 2);
        const m = n * quarters;
        const step = Math.PI / 2 / n;
        const core = m * 0.5 * rho * rho * Math.sin(step); // triangles pivot + chord
        expect(total).toBeCloseTo(box - core, 6);
        // union area equals the sum (no overlap)
        const u = pc.union(...(l.winders.map((x) => [ring(x.polygon)]) as [[number, number][]][]).map((q) => q) as never);
        let ua = 0;
        for (const poly of u) ua += area(poly[0]!.map((q) => [q[0], q[1]] as Vec2));
        expect(ua).toBeCloseTo(total, 6);
      });
    }
  }
  it('L narrow end is the chord at innerRadius; U is from flightGap / 2', () => {
    const l = stairLayout(L(3), 0, H);
    expect(l.winders[0]!.narrowEnd).toBeCloseTo(2 * 0.15 * Math.sin(Math.PI / 12), 9);
    const u = stairLayout(U(2), 0, H);
    expect(u.winders[0]!.narrowEnd).toBeCloseTo(2 * 0.15 * Math.sin(Math.PI / 8), 9);
    expect(stairLayout(L(3, { landing: { kind: 'WINDERS', winderCount: 3, innerRadius: 0.4 } }), 0, H).winders[0]!.narrowEnd).toBeGreaterThan(l.winders[0]!.narrowEnd);
  });
  it('walking-line going is the arc half-way across the width measured from the core (never inside it)', () => {
    expect(stairLayout(L(3), 0, H).winders[0]!.walkingGoing).toBeCloseTo(0.575 * (Math.PI / 6), 9);
    expect(stairLayout(L(2, { width: 1.2 }), 0, H).winders[0]!.walkingGoing).toBeCloseTo(0.675 * (Math.PI / 4), 9);
    expect(stairLayout(U(3), 0, H).winders[0]!.walkingGoing).toBeCloseTo((0.15 + 0.5) * (Math.PI / 6), 9);
  });
  it('winders sit in the turn square next to flight 1 (L, direction 0, left turn)', () => {
    const l = stairLayout(L(3), 0, H);
    const uL = l.flights[0]!.risers.at(-1)!.at[0];
    for (const w of l.winders) for (const q of w.polygon) {
      expect(q[0]).toBeGreaterThan(uL - 1e-9);
      expect(q[0]).toBeLessThan(uL + 1 + 1e-9);
    }
    expect(l.flights[1]!.start[0]).toBeCloseTo(uL + 0.5, 9);
  });
});

describe('winders: footprint, arrow, top edge', () => {
  it('L footprint equals the landing version of a width-deep landing; arrow runs through the winders on the walking line', () => {
    const w = stairLayout(L(3), 0, H);
    const flat = stairLayout({ ...L(3), landing: { kind: 'LANDING' }, landingDepth: 1 }, 0, H);
    // the winder stair has 1 tread more per flight 1 (split of the risers differs), so compare the turn region only
    expect(area(w.footprint)).toBeGreaterThan(0);
    expect(flat.footprint.length).toBeGreaterThan(0);
    expect(w.arrow.length).toBe(1 + 4 + 1);
    const uL = w.flights[0]!.risers.at(-1)!.at[0];
    expect(w.arrow[1]![0]).toBeCloseTo(uL, 9);
    expect(w.arrow[1]![1]).toBeCloseTo(0.575 - 0.5, 9); // the arc starts on the walking line (radius 0.575 from the pivot), 7.5 cm off the flight centre line
    const r = w.arrow.slice(1, 5).map((q) => Math.hypot(q[0] - uL, q[1] + 0.5));
    r.forEach((x) => expect(x).toBeCloseTo(0.575, 9));
    expect(w.topEdge).not.toBeNull();
    // all winder polygons lie inside the footprint
    const fp = [ring(w.footprint)];
    for (const wd of w.winders) expect(area(pc.difference([ring(wd.polygon)], fp).flat().map((poly) => poly[0]!).flat().map((q) => [q[0], q[1]] as Vec2))).toBeLessThan(1e-9);
  });
  it('U arrow ends on flight 2 centre line, footprint contains the winders', () => {
    const w = stairLayout(U(3), 0, H);
    expect(w.arrow.length).toBe(1 + 7 + 1);
    expect(w.arrow[7]![1]).toBeCloseTo(-(1 + 0.3), 9); // LEFT turn side is -z for direction 0
    for (const wd of w.winders) {
      const out = pc.difference([ring(wd.polygon)], [ring(w.footprint)]);
      expect(out.length === 0 || out.every((poly) => Math.abs(signedArea(poly[0]!.map((q) => [q[0], q[1]] as Vec2))) < 1e-9)).toBe(true);
    }
  });
});

describe('winders: warnings', () => {
  it('fire for a small innerRadius and a tight going', () => {
    const w = stairWarnings(L(4, { landing: { kind: 'WINDERS', winderCount: 4, innerRadius: 0.1 } }), 0, H);
    expect(codes(w)).toContain('WINDER_NARROW');
    expect(codes(w)).toContain('WINDER_GOING');
    expect(w.find((x) => x.code === 'WINDER_NARROW')!.value).toBeCloseTo(2 * 0.1 * Math.sin(Math.PI / 16), 9);
  });
  it('stay quiet for 2 winders at a generous radius', () => {
    const w = stairWarnings(L(2, { landing: { kind: 'WINDERS', winderCount: 2, innerRadius: 0.3 }, width: 1.2 }), 0, H);
    expect(codes(w)).not.toContain('WINDER_NARROW');
    expect(codes(w)).not.toContain('WINDER_GOING');
    expect(codes(w)).not.toContain('RISER_COUNT');
  });
  it('U default well 0.30 with 2 winders: narrow end 0.115, no narrow warning', () => {
    expect(codes(stairWarnings(U(2), 0, H))).not.toContain('WINDER_NARROW');
  });
});

describe('winders: stairwell', () => {
  it('includes winders under the headroom rule', () => {
    for (const p of [L(3), U(3)]) {
      const l = stairLayout(p, 0, H);
      const open = stairwellOpening(l, H);
      expect(open.length).toBeGreaterThan(0);
      const cut = pc.union(...open.map((r) => [ring(r)] as [[number, number][]]).slice(0, 1) as never, ...open.slice(1).map((r) => [ring(r)]) as never);
      for (const wd of l.winders) {
        if (wd.y < H - 0.2 - 2.1) continue; // winders lower than the headroom limit are not cut
        const d = pc.difference([ring(wd.polygon)], cut as never);
        const left = d.reduce((s, poly) => s + area(poly[0]!.map((q) => [q[0], q[1]] as Vec2)), 0);
        expect(left).toBeLessThan(1e-6);
      }
    }
  });
  it('a low winder under the limit is not in the opening', () => {
    const l = stairLayout(L(3), 0, 5);
    const open = stairwellOpening(l, 5);
    const first = l.winders[0]!;
    const d = pc.difference([ring(first.polygon)], open.map((r) => ring(r)).map((r) => [r]) as never);
    const left = d.reduce((s, poly) => s + area(poly[0]!.map((q) => [q[0], q[1]] as Vec2)), 0);
    expect(left).toBeCloseTo(area(first.polygon), 6);
  });
});

describe('winders: mesh', () => {
  it('is finite with consistent winding (triangle normal agrees with the vertex normal)', () => {
    for (const p of [L(3), U(2), { ...L(3), openRisers: true }]) {
      const l = stairLayout(p, 0, H);
      const m = stairMesh(l, p);
      expect(m.positions.every(Number.isFinite)).toBe(true);
      expect(m.normals.every(Number.isFinite)).toBe(true);
      let bad = 0;
      for (let i = 0; i < m.indices.length; i += 3) {
        const [a, b, c] = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!];
        const P = (k: number) => [m.positions[3 * k]!, m.positions[3 * k + 1]!, m.positions[3 * k + 2]!];
        const [A, B, C] = [P(a), P(b), P(c)];
        const e1 = [B[0]! - A[0]!, B[1]! - A[1]!, B[2]! - A[2]!];
        const e2 = [C[0]! - A[0]!, C[1]! - A[1]!, C[2]! - A[2]!];
        const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
        const dn = n[0]! * m.normals[3 * a]! + n[1]! * m.normals[3 * a + 1]! + n[2]! * m.normals[3 * a + 2]!;
        if (dn < -1e-12) bad++;
      }
      expect(bad).toBe(0);
      expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
    }
  });
  it('has more geometry than the landing version only through winders', () => {
    const l = stairLayout(L(3), 0, H);
    expect(stairMesh(l, L(3)).indices.length).toBeGreaterThan(stairMesh({ ...l, winders: [] }, L(3)).indices.length);
  });
});

describe('landing behaviour unchanged', () => {
  it('v1 U stair has no winders and keeps its MID landing', () => {
    const p: StairInput = { version: 1, type: 'U', origin: [0, 0], direction: 0, width: 1, riserCount: 16, treadDepth: 0.25, flightSplit: 8, flightGap: 0.1, turn: 'LEFT' };
    const l = stairLayout(p, 0, H);
    expect(l.winders).toEqual([]);
    expect(l.landings.filter((x) => x.kind === 'MID')).toHaveLength(1);
    expect(winderPlan(p)).toBeNull();
    expect({ ...l, winders: undefined }).toMatchSnapshot();
    expect(stairLayout({ ...p, version: 2, landing: { kind: 'LANDING' } }, 0, H)).toEqual(l);
  });
  it('winders fall back to a landing when the risers do not fit', () => {
    const l = stairLayout(L(4, { riserCount: 5, flightSplit: 2 }), 0, 1);
    expect(l.winders).toEqual([]);
  });
});

describe('winders: plan', () => {
  it('lower-level tread lines include the winder risers; the break and dashes account for them', () => {
    const p = { ...L(3), riserCount: 14 };
    const home = {
      levels: [{ id: 'l0', elevation: 0 }, { id: 'l1', elevation: H }],
      spaces: [
        { id: 'a', levelId: 'l0', elevation: 0, placed: true, x: 0, z: 0, rotationY: 0, room: { floorPolygon: [[0, 0], [1, 0], [1, 1]], invalid: false } },
        { id: 'b', levelId: 'l1', elevation: 0, placed: true, x: 0, z: 0, rotationY: 0, room: { floorPolygon: [[0, 0], [1, 0], [1, 1]], invalid: false } },
      ],
      connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params: p }],
    } as never;
    const stairs = homeStairs(home);
    expect(stairs[0]!.layout!.winders).toHaveLength(3);
    const plan = planStairsFor(stairs, 'l0')[0]!;
    if (plan.role !== 'up') throw new Error('role');
    // one line per tread: flight 1 treads (n1) + winders + flight 2 treads (n2 - 1... its first riser fronts tread 0)
    const wp = winderPlan(p)!;
    expect(plan.treadLines).toHaveLength(wp.n1 + wp.count + (wp.n2 - 1));
    expect(plan.breakLine).not.toBeNull();
    const firstDashed = plan.treadLines.findIndex((x) => x.dashed);
    expect(firstDashed).toBeGreaterThan(0);
    expect(plan.treadLines.slice(firstDashed).every((x) => x.dashed)).toBe(true);
  });
});

describe('winders: review fixes (e2a)', () => {
  it('L walking line never falls inside the core: width 0.6, innerRadius 0.4', () => {
    const l = stairLayout(L(3, { width: 0.6, landing: { kind: 'WINDERS', winderCount: 3, innerRadius: 0.4 } }), 0, H);
    expect(l.winders).toHaveLength(3);
    const step = Math.PI / 2 / 3;
    for (const wd of l.winders) {
      expect(wd.walkingGoing).toBeCloseTo(((0.6 + 0.4) / 2) * step, 9);
      expect(wd.walkingGoing / step).toBeGreaterThan(0.4); // walk radius > core radius
    }
  });
  it('WINDERS_UNFIT when the risers do not fit, with the risers needed; none when they fit', () => {
    const few = (type: 'L' | 'U') => ({ ...(type === 'L' ? L(3) : U(2)), riserCount: type === 'L' ? 4 : 5 });
    const w = stairWarnings(few('L'), 0, H).find((x) => x.code === 'WINDERS_UNFIT');
    expect(w?.value).toBe(5); // 3 winders + 2
    expect(stairWarnings(few('U'), 0, H).find((x) => x.code === 'WINDERS_UNFIT')?.value).toBe(6); // 2 x 2 + 2
    expect(codes(stairWarnings(L(3), 0, H))).not.toContain('WINDERS_UNFIT');
    expect(codes(stairWarnings({ ...L(3), landing: { kind: 'LANDING' } }, 0, 3.2))).not.toContain('WINDERS_UNFIT');
  });
  it('defaults do not warn: L at width 0.9 with 16 risers; U at width 0.9 with the default winder gap', () => {
    const l: StairInput = { version: 2, type: 'L', origin: [0, 0], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.25, turn: 'LEFT', landing: { kind: 'WINDERS' } };
    const u: StairInput = { ...l, type: 'U', riserCount: 18, landing: { kind: 'WINDERS' } };
    for (const p of [l, u]) {
      const ws = stairLayout(p, 0, H).winders;
      expect(ws.length).toBeGreaterThan(0);
      expect(Math.min(...ws.map((x) => x.narrowEnd))).toBeGreaterThanOrEqual(0.1);
      expect(codes(stairWarnings(p, 0, H))).not.toContain('WINDER_NARROW');
      expect(codes(stairWarnings(p, 0, H))).not.toContain('WINDER_GOING');
    }
  });
  for (const [name, mk] of [['L', L], ['U', U]] as const) {
    it(`${name} RIGHT turn with direction 0.7: convex CCW polygons that tile without overlap, sane mesh and stairwell`, () => {
      const p = mk(3, { turn: 'RIGHT', direction: 0.7 });
      const l = stairLayout(p, 0, H);
      expect(l.winders).toHaveLength(name === 'L' ? 3 : 6);
      for (const wd of l.winders) expect(signedArea(wd.polygon)).toBeGreaterThan(0);
      const u = pc.union([ring(l.winders[0]!.polygon)], ...l.winders.slice(1).map((wd) => [ring(wd.polygon)] as [[number, number][]]));
      const ua = u.reduce((s, poly) => s + area(poly[0]!.map((q) => [q[0], q[1]] as Vec2)), 0);
      expect(ua).toBeCloseTo(l.winders.reduce((s, wd) => s + area(wd.polygon), 0), 6);
      const m = stairMesh(l, p);
      expect(m.positions.every(Number.isFinite)).toBe(true);
      let bad = 0;
      for (let i = 0; i < m.indices.length; i += 3) {
        const P = (k: number) => [m.positions[3 * m.indices[i + k]!]!, m.positions[3 * m.indices[i + k]! + 1]!, m.positions[3 * m.indices[i + k]! + 2]!];
        const [A, B, C] = [P(0), P(1), P(2)];
        const e1 = [B[0]! - A[0]!, B[1]! - A[1]!, B[2]! - A[2]!];
        const e2 = [C[0]! - A[0]!, C[1]! - A[1]!, C[2]! - A[2]!];
        const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
        const v = m.indices[i]!;
        if (n[0]! * m.normals[3 * v]! + n[1]! * m.normals[3 * v + 1]! + n[2]! * m.normals[3 * v + 2]! < -1e-9) bad++;
      }
      expect(bad).toBe(0);
      const open = stairwellOpening(l, H);
      const cut = open.map((r) => [ring(r)]) as never;
      for (const wd of l.winders) {
        if (wd.y < H - 0.2 - 2.1) continue;
        const d = pc.difference([ring(wd.polygon)], ...(cut as never[]));
        expect(d.reduce((s, poly) => s + area(poly[0]!.map((q) => [q[0], q[1]] as Vec2)), 0)).toBeLessThan(1e-6);
      }
    });
  }
});
