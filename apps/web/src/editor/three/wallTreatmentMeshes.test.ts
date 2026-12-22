import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { TreatmentZone } from '@keyif/scene-engine';
import { disposeWallTreatment, WALL_LED_SURFACE_LIFT, wallTreatmentGeometry, wallTreatmentStats } from './wallTreatmentMeshes';
import { LED_WASH_REACH } from './ledLook';

// A wall along +x from the origin, room toward +z (inward normal = +z).
const wall = { start: [0, 0] as [number, number], dir: [1, 0] as [number, number], inwardNormal: [0, 1] as [number, number] };
const zone = (over: Partial<TreatmentZone> = {}): TreatmentZone => ({ zoneId: 'z', from: 0.2, to: 3.25, top: 2.6, protrusion: 0.04, panel: { style: 'SLAT' }, ...over });
const opts = { ceilingHeight: 2.6 };
const range = (g: NonNullable<ReturnType<typeof wallTreatmentGeometry>>['wash'], axis: 'x' | 'y' | 'z') => {
  const p = g!.getAttribute('position');
  const v = Array.from({ length: p.count }, (_, i) => (axis === 'x' ? p.getX(i) : axis === 'y' ? p.getY(i) : p.getZ(i)));
  return [Math.min(...v), Math.max(...v)];
};

describe('CV3-10-2 wall treatment meshes', () => {
  it('stays inside the spec §7 budget per zone for every style at 1.2 and 3.05 m (panel 1 call ≤ 3k tris, lining 1 ≤ 1.5k, LED ≤ 2 ≤ 200)', () => {
    for (const style of ['SLAT', 'BOARD', 'FRAMED', 'FLAT'] as const)
      for (const width of [1.2, 3.05]) {
        const g = wallTreatmentGeometry(
          zone({
            to: 0.2 + width,
            protrusion: 0.15,
            panel: { style, led: 'TOP' },
            recesses: [{ id: 'r1', from: 0.4, to: 0.4 + Math.min(0.5, width / 3), bottom: 1, top: 1.6, depth: 0.12, shelves: 2, led: true }],
          }),
          wall,
          { ceilingHeight: 2.7 },
        )!;
        const s = wallTreatmentStats(g);
        expect(s.calls, `${style} ${width}`).toBe(4);
        expect(s.panel, `${style} ${width}`).toBeLessThanOrEqual(3000);
        expect(s.lining, `${style} ${width}`).toBeLessThanOrEqual(1500);
        expect(s.led, `${style} ${width}`).toBeLessThanOrEqual(200);
        disposeWallTreatment(g);
      }
  });

  it('LED off drops the wash draw; no LED = no strip, diffuser or wash', () => {
    const lit = wallTreatmentGeometry(zone({ panel: { style: 'FLAT', led: 'BOTH' } }), wall, opts)!;
    expect(wallTreatmentStats(lit, true).calls).toBe(4);
    expect(wallTreatmentStats(lit, false).calls).toBe(3);
    const dark = wallTreatmentGeometry(zone({ panel: { style: 'FLAT' } }), wall, opts)!;
    expect(dark.strips).toBeNull();
    expect(dark.diffuser).toBeNull();
    expect(dark.wash).toBeNull();
    expect(wallTreatmentStats(dark).calls).toBe(2);
  });

  it('an untreated zone draws nothing here', () => {
    expect(wallTreatmentGeometry({ zoneId: 'z', from: 0, to: 1, top: 2, protrusion: 0.05 }, wall, opts)).toBeNull();
    expect(wallTreatmentGeometry({ zoneId: 'z', from: 0, to: 1, top: 2, panel: { style: 'SLAT' } }, wall, opts)).toBeNull();
  });

  it('maps the wall frame to world: slat fronts at the protrusion, normals into the room, U along the slat height (grain)', () => {
    const g = wallTreatmentGeometry(zone({ top: 1.0, panel: { style: 'SLAT', backBoard: false } }), wall, opts)!;
    const [z0, z1] = range(g.panel, 'z');
    expect(z0).toBeGreaterThanOrEqual(0);
    expect(z1).toBeCloseTo(0.04, 6);
    const [x0, x1] = range(g.panel, 'x');
    expect(x0).toBeGreaterThanOrEqual(0.2 - 1e-6);
    expect(x1).toBeLessThanOrEqual(3.25 + 1e-6);
    // Winding agrees with the normal on every triangle (front faces seen from where the normal points).
    for (const geo of [g.panel!, g.lining!]) {
      const p = geo.getAttribute('position');
      const n = geo.getAttribute('normal');
      const idx = geo.index!;
      for (let t = 0; t < idx.count; t += 3) {
        const [a, b, c] = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)].map((i) => new Vector3().fromBufferAttribute(p, i));
        const face = new Vector3().subVectors(b!, a!).cross(new Vector3().subVectors(c!, a!));
        expect(face.dot(new Vector3().fromBufferAttribute(n, idx.getX(t)))).toBeGreaterThan(0);
      }
    }
    // A slat front (normal +z, tall and narrow): U runs along y.
    const p = g.panel!.getAttribute('position');
    const uv = g.panel!.getAttribute('uv');
    expect(uv.getX(2) - uv.getX(0)).toBeCloseTo(p.getY(2) - p.getY(0), 6);
    expect(g.panel!.getAttribute('aEdge').itemSize).toBe(4);
  });

  it('a recess is a hole in the lining face with a cavity back at protrusion − depth; the panel is cut around it', () => {
    const recess = { id: 'r', from: 1, to: 1.6, bottom: 0.8, top: 1.4, depth: 0.1, shelves: 1 };
    const g = wallTreatmentGeometry(zone({ protrusion: 0.15, panel: { style: 'FLAT' }, recesses: [recess] }), wall, opts)!;
    // No panel vertex inside the recess opening (cut with a 1 cm reveal).
    const p = g.panel!.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const inside = p.getX(i) > 1 + 1e-4 && p.getX(i) < 1.6 - 1e-4 && p.getY(i) > 0.8 + 1e-4 && p.getY(i) < 1.4 - 1e-4;
      expect(inside).toBe(false);
    }
    const lp = g.lining!.getAttribute('position');
    const zs = Array.from({ length: lp.count }, (_, i) => lp.getZ(i)).filter((z) => z > 1e-6);
    expect(Math.min(...zs)).toBeCloseTo(0.15 - 0.1, 6);
  });

  it('a backFinish back is its own geometry (one per finish)', () => {
    const finish = { key: 'wall/paint-white', colorHex: '#223344' };
    const g = wallTreatmentGeometry(
      zone({ protrusion: 0.15, panel: undefined, recesses: [{ id: 'a', from: 0.5, to: 1, bottom: 1, top: 1.5, depth: 0.1, backFinish: finish }, { id: 'b', from: 1.5, to: 2, bottom: 1, top: 1.5, depth: 0.1, backFinish: finish }] }),
      wall,
      { ...opts, finishKey: (f) => f.colorHex ?? f.key },
    )!;
    expect(g.panel).toBeNull();
    expect(g.recessBacks).toHaveLength(1);
    expect(wallTreatmentStats(g).calls).toBe(2);
  });

  it('washes: TOP on the wall above a half-height lining, on the ceiling over a full one; BOTTOM on the floor; a recess on its back', () => {
    const half = wallTreatmentGeometry(zone({ top: 1.0, panel: { style: 'FLAT', led: 'TOP' } }), wall, opts)!;
    // The wall above, and a fainter spill on the panel face under the strip.
    expect(range(half.wash, 'y')).toEqual([expect.closeTo(1.0 - 0.22, 6), expect.closeTo(1.0 + LED_WASH_REACH, 6)]);
    expect(range(half.wash, 'z')).toEqual([expect.closeTo(WALL_LED_SURFACE_LIFT, 6), expect.closeTo(0.04 + WALL_LED_SURFACE_LIFT, 6)]);
    const full = wallTreatmentGeometry(zone({ panel: { style: 'FLAT', led: 'TOP' } }), wall, opts)!;
    expect(range(full.wash, 'y')[1]).toBeCloseTo(2.6 - WALL_LED_SURFACE_LIFT, 6);
    expect(range(full.wash, 'z')[1]).toBeCloseTo(0.04 + LED_WASH_REACH, 6);
    const floor = wallTreatmentGeometry(zone({ panel: { style: 'FLAT', led: 'BOTTOM' } }), wall, opts)!;
    expect(range(floor.wash, 'y')[0]).toBeCloseTo(WALL_LED_SURFACE_LIFT, 6);
    const niche = wallTreatmentGeometry(zone({ protrusion: 0.15, panel: undefined, recesses: [{ id: 'r', from: 1, to: 1.6, bottom: 0.8, top: 1.4, depth: 0.1, led: true }] }), wall, opts)!;
    // Back, both sides, top and floor of the recess, all inside it.
    expect(range(niche.wash, 'z')).toEqual([expect.closeTo(0.05, 6), expect.closeTo(0.15, 6)]);
    expect(range(niche.wash, 'x')).toEqual([expect.closeTo(1, 6), expect.closeTo(1.6, 6)]);
    expect(range(niche.wash, 'y')[0]).toBeCloseTo(1.4 - LED_WASH_REACH, 6);
    expect(range(niche.wash, 'y')[1]).toBeCloseTo(1.4, 6);
    expect(wallTreatmentStats(niche).triangles - wallTreatmentStats(niche, false).triangles).toBeLessThanOrEqual(100);
    // The wash fades at both ends of the strip (u = 0 / 1 there).
    const uv = niche.wash!.getAttribute('uv');
    const us = Array.from({ length: uv.count }, (_, i) => uv.getX(i));
    expect([Math.min(...us), Math.max(...us)]).toEqual([0, 1]);
    // The diffuser of a recess strip faces down, under the strip.
    const dn = niche.diffuser!.getAttribute('normal');
    expect(dn.getY(0)).toBe(-1);
  });
});

describe('CV3-11 recess lighting extras', () => {
  const recess = { id: 'r', from: 1, to: 2, bottom: 0.8, top: 1.8, depth: 0.12, shelves: 1 };
  const flat = (over: object) => wallTreatmentGeometry(zone({ top: 2.6, protrusion: 0.15, panel: { style: 'FLAT' }, recesses: [{ ...recess, ...over }] }), wall, opts)!;

  it('side strips stand at the sides, face into the niche and wash the back from both sides without meeting', () => {
    const g = flat({ ledSides: true });
    expect(g.runs.map((r) => r.kind)).toEqual(['RECESS_SIDE', 'RECESS_SIDE']);
    const n = g.diffuser!.getAttribute('normal');
    expect([n.getX(0), n.getX(4), n.getY(0)]).toEqual([1, -1, 0]);
    // Only the back is washed (one depth), from the sides to the middle, over the strips' height.
    expect(range(g.wash, 'z')).toEqual([expect.closeTo(0.03 + WALL_LED_SURFACE_LIFT, 5), expect.closeTo(0.03 + WALL_LED_SURFACE_LIFT, 5)]);
    expect(range(g.wash, 'x')).toEqual([expect.closeTo(1, 5), expect.closeTo(2, 5)]);
    const x = g.wash!.getAttribute('position');
    for (let i = 0; i < x.count; i += 4) expect(x.getX(i) >= 1.5 - 1e-5 || x.getX(i + 1) <= 1.5 + 1e-5).toBe(true);
    expect(wallTreatmentStats(g).calls).toBe(4);
  });

  it('a shelf strip faces down and washes the back below its shelf, not a top strip', () => {
    const g = flat({ ledShelves: true });
    expect(g.runs.map((r) => r.kind)).toEqual(['RECESS_SHELF']);
    expect(g.diffuser!.getAttribute('normal').getY(0)).toBe(-1);
    const [lo, hi] = range(g.wash, 'y');
    expect(hi).toBeLessThan(1.3);
    expect(lo).toBeCloseTo(Math.max(0.8, hi! - LED_WASH_REACH), 5);
    expect(range(g.wash, 'z')[1]).toBeCloseTo(0.03 + WALL_LED_SURFACE_LIFT, 5);
  });

  it('back glow moves the back into the strips draw at half glow, with its own hidden emitter; no extra call', () => {
    const plain = flat({ led: true });
    const g = flat({ led: true, backGlow: true });
    const colors = g.strips!.getAttribute('color');
    expect([colors.getX(0), colors.getX(colors.count - 1)]).toEqual([1, 0.5]);
    expect(g.backDiffuser!.index!.count).toBe(6);
    expect(g.lining!.index!.count).toBe(plain.lining!.index!.count - 6);
    expect(wallTreatmentStats(g).calls).toBe(wallTreatmentStats(plain).calls);
    // A back with its own finish is never lit.
    const finished = flat({ led: true, backGlow: true, backFinish: { key: 'paint.white' } });
    expect(finished.backDiffuser).toBeNull();
  });
});
