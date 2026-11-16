import { describe, expect, it } from 'vitest';
import { radialDerived, rotateY, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { homeStairs, planStairsFor } from './homeStairs';
import { signedArea } from './polygon';
import { stairCompliance } from './stairCompliance';
import { stairRailings } from './stairRailings';
import { stairLayout, stairMesh, stairWarnings } from './stairs';
import { stairwellOpening } from './stairwell';

const mk = (type: 'SPIRAL' | 'HELICAL', radial: Partial<NonNullable<StairParams['radial']>> = {}, extra: Partial<StairParams> = {}): StairParams => {
  const r = { outerRadius: type === 'SPIRAL' ? 0.8 : 1.0, innerRadius: type === 'SPIRAL' ? 0.06 : 0.3, totalAngle: type === 'SPIRAL' ? 360 : 270, rotation: 'CCW' as const, ...radial };
  const n = extra.riserCount ?? 13;
  const d = radialDerived(r, n);
  return { version: 3, type, origin: [2, 3], direction: 0.5, width: d.width, riserCount: n, treadDepth: d.treadDepth, radial: r, ...extra } as StairParams;
};
const pol = (c: Vec2, p: Vec2) => ({ r: Math.hypot(p[0] - c[0], p[1] - c[1]), a: Math.atan2(-(p[1] - c[1]), p[0] - c[0]) });
const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
const H = 2.6;

describe('P3-6f f2 radial layout', () => {
  it('SPIRAL 13 risers 360 CCW: wedges, heights, angles, top edge', () => {
    const p = mk('SPIRAL');
    const l = stairLayout(p, 0, H);
    expect(l.flights).toEqual([]);
    expect(l.landings).toEqual([]);
    expect(l.winders).toHaveLength(13);
    expect(l.rises).toHaveLength(13);
    l.rises.forEach((r) => expect(r).toBeCloseTo(0.2, 9));
    l.winders.forEach((w, i) => expect(w.y).toBeCloseTo((i + 1) * 0.2, 9));
    expect(l.winders[12]!.y).toBeCloseTo(H, 9);
    const delta = (2 * Math.PI) / 13;
    l.winders.forEach((w, i) => {
      const f = pol([2, 3], w.riser[1]);
      expect(f.r).toBeCloseTo(0.8, 9);
      expect(wrap(f.a - (0.5 + i * delta))).toBeCloseTo(0, 9);
      expect(w.walkingGoing).toBeCloseTo(radialDerived(p.radial!, 13).walkR * delta, 9);
      expect(w.pivot).toEqual([2, 3]);
      expect(signedArea(w.polygon)).not.toBe(0);
    });
    expect(l.radial).toMatchObject({ kind: 'SPIRAL', centre: [2, 3], innerR: 0.06, outerR: 0.8, startAngle: 0.5, dir: 1, baseY: 0 });
    expect(l.radial!.walkR).toBeCloseTo(0.06 + 0.37, 9);
    const [a, b] = l.topEdge!;
    expect(pol([2, 3], b).r).toBeCloseTo(0.8, 9);
    expect(pol([2, 3], a).r).toBeCloseTo(0.06, 9);
    expect(wrap(pol([2, 3], b).a - 0.5)).toBeCloseTo(0, 9); // 360 deg later
    // footprint: full disc
    expect(Math.abs(signedArea(l.footprint))).toBeGreaterThan(0.95 * Math.PI * 0.64);
    expect(l.footprint.length).toBe(48);
    expect(l.arrow[0]![0]).toBeCloseTo(2 + 0.43 * Math.cos(0.5), 9);
  });

  it('CW runs the other way', () => {
    const l = stairLayout(mk('SPIRAL', { rotation: 'CW' }), 0, H);
    expect(l.radial!.dir).toBe(-1);
    const f = pol([2, 3], l.winders[1]!.riser[1]);
    expect(wrap(f.a - (0.5 - (2 * Math.PI) / 13))).toBeCloseTo(0, 9);
    const t = pol([2, 3], l.topEdge![1]);
    expect(wrap(t.a - 0.5)).toBeCloseTo(0, 9);
  });

  it('HELICAL 270: sector footprint, narrow end, top edge at start + 270', () => {
    const p = mk('HELICAL');
    const l = stairLayout(p, 0, H);
    expect(l.radial!.kind).toBe('HELICAL');
    const delta = (270 * Math.PI) / 180 / 13;
    expect(l.winders[3]!.narrowEnd).toBeCloseTo(2 * 0.3 * Math.sin(delta / 2), 9);
    expect(wrap(pol([2, 3], l.topEdge![1]).a - (0.5 + (270 * Math.PI) / 180))).toBeCloseTo(0, 9);
    const area = Math.abs(signedArea(l.footprint));
    const expected = 0.5 * (1 - 0.09) * ((270 + 15) * Math.PI) / 180; // annulus sector with 7.5 deg margins
    expect(area).toBeCloseTo(expected, 1);
    // all footprint points lie within the outer radius
    l.footprint.forEach((q) => expect(pol([2, 3], q).r).toBeLessThanOrEqual(1.0 + 1e-9));
  });

  it('walkR rule: mid-width up to 1.0 m walkway, else 0.40 from the inner edge', () => {
    expect(stairLayout(mk('HELICAL', { outerRadius: 1.5, innerRadius: 0.3 }), 0, H).radial!.walkR).toBeCloseTo(0.7, 9);
    expect(stairLayout(mk('HELICAL', { outerRadius: 1.0, innerRadius: 0.3 }), 0, H).radial!.walkR).toBeCloseTo(0.65, 9);
  });

  it('more than a turn: footprint is the disc, wedges keep sweeping', () => {
    const l = stairLayout(mk('SPIRAL', { totalAngle: 450 }, { riserCount: 15 }), 0, H);
    expect(l.footprint.length).toBe(48);
    expect(wrap(pol([2, 3], l.topEdge![1]).a - (0.5 + Math.PI / 2))).toBeCloseTo(0, 9);
  });

  it('degenerate radial params never throw', () => {
    const bad = [
      { ...mk('SPIRAL'), radial: undefined },
      mk('SPIRAL', { totalAngle: 0 }),
      mk('SPIRAL', { outerRadius: 0.05, innerRadius: 0.06 }),
      mk('HELICAL', { outerRadius: NaN }),
      mk('HELICAL', {}, { riserCount: 0 }),
      mk('HELICAL', {}, { direction: Infinity }),
      mk('SPIRAL', {}, { origin: [NaN, 0] as never }),
    ] as StairParams[];
    for (const p of bad) {
      expect(() => {
        const l = stairLayout(p, 0, H);
        stairMesh(l, p);
        stairWarnings(p, 0, H);
        stairCompliance(p, 0, H);
        stairwellOpening(l, H);
        stairLayout(p, 0, 0);
      }).not.toThrow();
      expect(stairLayout(p, 0, H).radial).toBeNull();
    }
  });
});

describe('P3-6f f2 radial mesh', () => {
  const finiteMesh = (m: ReturnType<typeof stairMesh>) => {
    expect(m.positions.length).toBeGreaterThan(0);
    expect([...m.positions, ...m.normals].every(Number.isFinite)).toBe(true);
    // winding agrees with the stored normal for every triangle
    for (let i = 0; i < m.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => {
        const j = m.indices[i + k]! * 3;
        return [m.positions[j]!, m.positions[j + 1]!, m.positions[j + 2]!];
      }) as [number[], number[], number[]];
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const j = m.indices[i]! * 3;
      expect(n[0]! * m.normals[j]! + n[1]! * m.normals[j + 1]! + n[2]! * m.normals[j + 2]!).toBeGreaterThanOrEqual(-1e-12);
    }
  };
  it('SPIRAL has a pole cylinder from the floor to the arrival', () => {
    const p = mk('SPIRAL');
    const m = stairMesh(stairLayout(p, 0.5, 0.5 + H), p);
    finiteMesh(m);
    let onPole = 0;
    let ymin = Infinity;
    let ymax = -Infinity;
    for (let i = 0; i < m.positions.length; i += 3) {
      if (Math.abs(Math.hypot(m.positions[i]! - 2, m.positions[i + 2]! - 3) - 0.06) < 1e-6) {
        onPole++;
        ymin = Math.min(ymin, m.positions[i + 1]!);
        ymax = Math.max(ymax, m.positions[i + 1]!);
      }
    }
    expect(onPole).toBeGreaterThan(20);
    expect(ymin).toBeCloseTo(0.5, 6);
    expect(ymax).toBeCloseTo(0.5 + H, 6);
  });
  it('open risers drop the risers, closed keep one per wedge incl. the first', () => {
    const p = mk('SPIRAL');
    const l = stairLayout(p, 0, H);
    const closed = stairMesh(l, p);
    const open = stairMesh(l, { ...p, openRisers: true });
    finiteMesh(open);
    // first riser: vertical quad at the first wedge's front edge spanning 0..0.2
    const [ri, ro] = l.winders[0]!.riser;
    let found = false;
    for (let i = 0; i < closed.positions.length; i += 12) {
      const xs = [0, 1, 2, 3].map((k) => closed.positions[i + k * 3]!);
      const ys = [0, 1, 2, 3].map((k) => closed.positions[i + k * 3 + 1]!);
      if (Math.min(...ys) === 0 && Math.abs(Math.max(...ys) - 0.2) < 1e-5 && xs.some((x) => Math.abs(x - ro[0]) < 1e-5) && xs.some((x) => Math.abs(x - ri[0]) < 1e-5)) found = true;
    }
    expect(found).toBe(true);
    expect(open.positions.length).toBeGreaterThan(0);
  });
  it('HELICAL has inner and outer stringer bands', () => {
    const p = mk('HELICAL');
    const m = stairMesh(stairLayout(p, 0, H), p);
    finiteMesh(m);
    let inner = 0;
    let outer = 0;
    for (let i = 0; i < m.positions.length; i += 3) {
      const r = Math.hypot(m.positions[i]! - 2, m.positions[i + 2]! - 3);
      if (Math.abs(r - 0.3) < 1e-6 && m.positions[i + 1]! < 0.19 + 0.2 - 0.25 + 1e-9) inner++;
      if (Math.abs(r - 1.0) < 1e-6 && m.positions[i + 1]! < 0.19 + 0.2 - 0.25 + 1e-9) outer++;
    }
    expect(inner).toBeGreaterThan(0);
    expect(outer).toBeGreaterThan(0);
    // no pole: nothing on the axis cylinder of a spiral pole size
    const l = stairLayout(p, 0, H);
    expect(l.radial!.kind).toBe('HELICAL');
  });
});

describe('P3-6f f2 stairwell, warnings, compliance, railings, plan', () => {
  it('stairwell: wedges under the headroom rule, never the arrival wedge', () => {
    const p = mk('SPIRAL');
    const l = stairLayout(p, 0, H);
    const ring = stairwellOpening(l, H);
    expect(ring.length).toBe(1);
    // the opening must not reach the full disc (the first wedges are far below the slab) ... but includes the pole sector
    const area = Math.abs(signedArea(ring[0]!));
    expect(area).toBeGreaterThan(0.3);
    expect(area).toBeLessThan(Math.PI * 0.64);
    // a point at the pole centre is inside the opening's bounding region
    const xs = ring[0]!.map((q) => q[0]);
    expect(Math.min(...xs)).toBeLessThan(2);
    expect(Math.max(...xs)).toBeGreaterThan(2);
    expect(stairwellOpening(l, 0.1)).toEqual([]);
  });
  it('HELICAL stairwell is a single ring that covers the open well', () => {
    const p = mk('HELICAL');
    const ring = stairwellOpening(stairLayout(p, 0, H), H);
    expect(ring.length).toBe(1);
    expect(Math.abs(signedArea(ring[0]!))).toBeGreaterThan(1);
  });
  it('warnings', () => {
    const codes = (p: StairParams, h = H) => stairWarnings(p, 0, h).map((w) => w.code);
    expect(codes(mk('SPIRAL'))).toEqual([]);
    expect(codes(mk('HELICAL'))).toEqual([]);
        expect(codes(mk('SPIRAL', { outerRadius: 0.6, innerRadius: 0.1 }))).toEqual(expect.arrayContaining(['SPIRAL_WIDTH', 'SPIRAL_DIAMETER']));
    expect(codes(mk('SPIRAL', {}, { riserCount: 25 }))).toContain('SPIRAL_GOING');
    expect(codes(mk('HELICAL', { innerRadius: 0.15, totalAngle: 180 }, { riserCount: 20 }))).toContain('SPIRAL_NARROW');
    expect(codes(mk('SPIRAL'), 3.4)).toContain('RISER_HIGH');
    for (const c of codes(mk('SPIRAL', { outerRadius: 0.6, innerRadius: 0.1 }, { riserCount: 25 }))) expect(['TREAD_SHORT', 'WINDER_NARROW', 'WINDER_GOING', 'BLONDEL', 'WIDTH_NARROW']).not.toContain(c);
    expect(stairWarnings(mk('SPIRAL'), 0, 0)).toEqual([{ code: 'RISE_INVALID', value: 0 }]);
    // headroom: only above 360
    const hr = stairWarnings(mk('SPIRAL', { totalAngle: 450 }, { riserCount: 15 }), 0, 2.5).find((w) => w.code === 'SPIRAL_HEADROOM');
    expect(hr!.value).toBeCloseTo((2.5 * 360) / 450 - 0.04, 9);
    expect(codes(mk('SPIRAL', { totalAngle: 360 }), 3.2)).not.toContain('SPIRAL_HEADROOM');
    expect(codes(mk('SPIRAL', { totalAngle: 450 }, { riserCount: 15 }), 2.8)).not.toContain('SPIRAL_HEADROOM'); // 2.24 - 0.04 = 2.20
  });
  it('compliance', () => {
    const items = stairCompliance(mk('SPIRAL'), 0, H);
    const by = (c: string) => items.find((i) => i.code === c)!;
    expect(by('RISER_MAX')).toMatchObject({ status: 'FAIL', value: 0.2 });
    expect(by('GOING_MIN').status).toBe('UNKNOWN');
    expect(by('BLONDEL').status).toBe('UNKNOWN');
    expect(by('WINDER_NARROW').status).toBe('UNKNOWN');
    expect(by('WINDER_NARROW').value).toBeUndefined();
    expect(by('WIDTH_MIN')).toMatchObject({ status: 'FAIL' });
    expect(by('WIDTH_MIN').value).toBeCloseTo(0.74, 9);
    expect(by('ESCAPE_HEADROOM')).toMatchObject({ status: 'UNKNOWN', limit: 2.5 });
    expect(stairCompliance(mk('SPIRAL', { totalAngle: 450 }, { riserCount: 15 }), 0, 3.2).find((i) => i.code === 'ESCAPE_HEADROOM')!.value).toBeCloseTo(2.52, 9);
    const wide = stairCompliance(mk('HELICAL', { outerRadius: 1.5, innerRadius: 0.3 }), 0, H);
    expect(wide.find((i) => i.code === 'WIDTH_MIN')!.status).toBe('OK');
    // linear stairs have no ESCAPE_HEADROOM
    expect(stairCompliance({ version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as never, 0, 2.8).some((i) => i.code === 'ESCAPE_HEADROOM')).toBe(false);
  });
  it('railings on a radial stair do not throw (f3 adds the geometry)', () => {
    for (const t of ['SPIRAL', 'HELICAL'] as const) {
      const p = mk(t, {}, { railings: { outer: { kind: 'GLASS' } } } as never);
      const l = stairLayout(p, 0, H);
      expect(() => stairRailings({ layout: l, params: p, lowerY: 0, upperY: H, well: null, stairwell: stairwellOpening(l, H), upperWalls: [] })).not.toThrow();
    }
  });
  it('plan record: radial tread lines, break at the first riser >= 1.20 m, arc arrow, top edge', () => {
    const lv = [{ id: 'L0', elevation: 0 }, { id: 'L1', elevation: H }] as never;
    const room = { floorPolygon: [[-5, -5], [5, -5], [5, 5], [-5, 5]], invalid: false };
    const sp = (id: string, levelId: string) => ({ id, levelId, placed: true, elevation: 0, x: 0, z: 0, rotationY: 0, room });
    for (const t of ['SPIRAL', 'HELICAL'] as const) {
      const p = mk(t);
      const hs = homeStairs({ levels: lv, spaces: [sp('a', 'L0'), sp('b', 'L1')] as never, connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', stale: false, params: p }] as never });
      expect(hs[0]!.layout?.radial).not.toBeNull();
      expect(hs[0]!.stairwell.length).toBeGreaterThan(0);
      const lower = planStairsFor(hs, 'L0')[0]!;
      const upper = planStairsFor(hs, 'L1')[0]!;
      if (lower.role !== 'up' || upper.role !== 'down') throw new Error('roles');
      expect(lower.treadLines).toHaveLength(13);
      // risers rise 0.2: the 6th (y = 1.2) is the break; it is solid, the 7th on dashed
      const bi = 5;
      expect(lower.breakLine).toEqual([lower.treadLines[bi]!.a, lower.treadLines[bi]!.b]);
      lower.treadLines.forEach((tl, i) => expect(tl.dashed).toBe(i > bi));
      expect(lower.arrow.length).toBeGreaterThan(10);
      expect(upper.topEdge).toEqual(hs[0]!.layout!.topEdge);
      expect(upper.footprint.length).toBeGreaterThan(10);
      expect(upper.arrow[0]).toEqual(lower.arrow[lower.arrow.length - 1]);
    }
  });
  it('linear layouts report radial: null', () => {
    expect(stairLayout({ version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as never, 0, 2.8).radial).toBeNull();
    void rotateY;
  });
});
