import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { disposeLightLines, LINE_FACE_DROP, lightLineGeometry, lightLineStats, showShell, type LineMesh } from './lightLineMeshes';
import { WALL_LED_SURFACE_LIFT } from './wallTreatmentMeshes';
import { LIP, STEPS, ZONES, lineRoom, lit } from './lightLineTestKit';

const build = (zones: unknown[], over = {}) => {
  const { room, design } = lit(zones, lineRoom(over));
  expect(design.conflicts).toEqual([]);
  return lightLineGeometry(design.lightLines, { room, wallZones: design.wallZones });
};
const points = (g: BufferGeometry) => {
  const p = g.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => [p.getX(i), p.getY(i), p.getZ(i)] as const);
};
const range = (m: LineMesh, axis: 0 | 1 | 2) => {
  const v = points(m.geometry).map((p) => p[axis]);
  return [Math.min(...v), Math.max(...v)];
};
/** The two wash bands of a line between two steps: on the gap's ceiling (facing down) and on the outer step (facing the room), as x, y, z and the place in the gradient. */
const gapBands = (g: ReturnType<typeof build>) => {
  const [n, uv] = [g.wash!.geometry.getAttribute('normal'), g.wash!.geometry.getAttribute('uv')];
  const all = points(g.wash!.geometry).map((p, i) => [...p, uv.getY(i), n.getY(i)] as const);
  return { flat: all.filter((p) => p[4] === -1), riser: all.filter((p) => p[4] === 0) };
};
/** Every type at once, plus a second slot crossing the first: still one mesh set. */
const everything = [ZONES.cove, ZONES.slot, { ...ZONES.washer, host: { ...ZONES.washer.host, offset: 0.55 } }, { ...ZONES.slot, id: 'slot2', host: { kind: 'CEILING', a: [2, 0.6], b: [2, 2] } }];

describe('CV3-11 light line meshes', () => {
  it('merges every line of the room into ≤ 4 draws within the §7 triangle budget', () => {
    const g = build(everything, { ceilingFrame: LIP });
    const stats = lightLineStats(g);
    expect(stats.calls).toBe(4);
    expect(stats.tris).toBeLessThanOrEqual(4000);
    expect((g.strips!.index.length + g.profile!.index.length) / 3).toBeLessThanOrEqual(2000);
    expect(g.wash!.index.length / 3).toBeLessThanOrEqual(400);
    expect(g.faces!.index.length / 3).toBeLessThanOrEqual(200);
    expect(lightLineStats(g, false).calls).toBe(3);
    disposeLightLines(g);
  });

  it('a slot is a flush face with a reveal under the ceiling, no wash and no hidden emitter', () => {
    const g = build([ZONES.slot]);
    expect(range(g.faces!, 1)).toEqual([expect.closeTo(2.7 - LINE_FACE_DROP, 5), expect.closeTo(2.7 - LINE_FACE_DROP, 5)]);
    expect(range(g.faces!, 2)).toEqual([expect.closeTo(0.975, 5), expect.closeTo(1.025, 5)]);
    expect(range(g.profile!, 2)[1]).toBeCloseTo(1.031, 5);
    expect(g.wash).toBeNull();
    expect(g.emitters).toBeNull();
  });

  it('a cove washes the ceiling in a mitred band with no overlap, breaks at the tall window, and emits upward only in the render', () => {
    const g = build([ZONES.cove], { ceilingFrame: LIP });
    expect(g.faces).toBeNull();
    expect(g.profile).toBeNull();
    expect(g.emitters).not.toBeNull();
    expect(range(g.wash!, 1)).toEqual([expect.closeTo(2.698, 5), expect.closeTo(2.698, 5)]);
    // 3 whole walls + the window wall in two pieces.
    expect(g.wash!.index.length / 6).toBe(5);
    const n = g.emitters!.geometry.getAttribute('normal');
    expect(n.getY(0)).toBe(1);
  });

  it('GENEL-28: a line between two steps lights the ceiling of the gap and the face of the outer step, and nothing of the main ceiling', () => {
    const g = build([ZONES.between], { ceilingFrame: STEPS, openings: [] });
    expect(g.faces).toBeNull();
    expect(g.profile).toBeNull();
    // The strip against the gap's ceiling (2.65 m), behind the side of the next step (35 cm from the walls), 14 cm above its underside.
    expect(range(g.strips!, 1)).toEqual([expect.closeTo(2.642, 5), expect.closeTo(2.65, 5)]);
    expect(range(g.strips!, 0)).toEqual([expect.closeTo(0.334, 5), expect.closeTo(4.666, 5)]);
    // Two bands on each of the four walls: across the gap, and down the outer step 20 cm from the wall.
    expect(g.wash!.index.length / 6).toBe(8);
    const { flat, riser } = gapBands(g);
    expect(flat).toHaveLength(16);
    expect(flat.every((p) => Math.abs(p[1] - 2.648) < 1e-5)).toBe(true);
    expect([Math.min(...riser.map((p) => p[1])), Math.max(...riser.map((p) => p[1]))]).toEqual([expect.closeTo(2.5, 5), expect.closeTo(2.648, 5)]);
    // They meet on one line, so no light is added twice.
    expect(Math.min(...flat.map((p) => p[0]))).toBeCloseTo(Math.min(...riser.map((p) => p[0])), 5);
    // Just in front of the step's face, on the side of the room.
    expect(Math.min(...riser.map((p) => p[0]))).toBeCloseTo(0.2 + WALL_LED_SURFACE_LIFT, 5);
    // In the render the light goes toward the wall, out of the 16 mm face every strip has there, still behind the step.
    const n = g.emitters!.geometry.getAttribute('normal');
    // Wall 0 is z = 0, the room toward +z.
    expect([n.getX(0), n.getY(0), n.getZ(0)]).toEqual([0, 0, -1]);
    expect(range(g.emitters!, 1)[1]! - range(g.emitters!, 1)[0]!).toBeCloseTo(0.0155, 5);
    expect(range(g.emitters!, 1)[0]).toBeGreaterThan(2.5);
  });

  it('GENEL-28: the light of the gap reaches 35 cm, then the face of the outer step gets less of it', () => {
    const wide = (run: number) => ({ ...STEPS, profile: STEPS.profile!.map((s, k) => (k === 3 ? { ...s, run } : s)) });
    const riserTop = (run: number) => {
      const g = build([ZONES.between], { ceilingFrame: wide(run), openings: [] });
      const { flat, riser } = gapBands(g);
      const from = Math.min(...flat.map((p) => p[0]));
      return { v: riser.length ? Math.min(...riser.map((p) => p[3])) : null, reach: 0.2 + run - from };
    };
    expect(riserTop(0.15).v).toBe(0);
    const half = riserTop(0.5);
    expect(half.v).toBeCloseTo((0.5 - 0.35) / 0.35, 5);
    expect(half.reach).toBeCloseTo(0.35, 2);
    expect(riserTop(0.75).v).toBeNull();
  });

  it('GENEL-28: with the lip light it is one mesh set, and both stop at the tall window', () => {
    const both = build([ZONES.cove, ZONES.between], { ceilingFrame: STEPS });
    expect(lightLineStats(both).calls).toBe(2);
    // The lip: 5 pieces; the gap: 5 pieces on its ceiling and 5 on the step.
    expect(both.wash!.index.length / 6).toBe(15);
    // A window up to the underside of the steps (0.7 + 1.8 = 2.5 m) breaks neither the strip nor its light.
    const window = { id: 'd', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1, height: 1.8, sillHeight: 0.7, swing: 'NONE' };
    expect(build([ZONES.between], { ceilingFrame: STEPS, openings: [window] }).wash!.index.length / 6).toBe(8);
    const lip = build([ZONES.cove], { ceilingFrame: STEPS });
    expect(Array.from(both.wash!.geometry.getAttribute('position').array.slice(0, lip.wash!.geometry.getAttribute('position').array.length))).toEqual(Array.from(lip.wash!.geometry.getAttribute('position').array));
  });

  it('a shadow gap is a dark channel on the wall face with a 15 cm wash below, at 0.7 of the normal strength', () => {
    const g = build([ZONES.gap]);
    // Wall 2 is z = 4, the room toward -z.
    expect(range(g.profile!, 2)).toEqual([expect.closeTo(3.98, 5), expect.closeTo(4, 5)]);
    expect(range(g.wash!, 1)).toEqual([expect.closeTo(2.7 - 0.02 - 0.15, 5), expect.closeTo(2.68, 5)]);
    expect(range(g.wash!, 2)[0]).toBeCloseTo(4 - WALL_LED_SURFACE_LIFT, 5);
    expect(g.wash!.geometry.getAttribute('color').getW(0)).toBeCloseTo(0.7, 5);
  });

  it('a shadow gap running into the corners keeps full strength there and has no end faces', () => {
    const whole = build([{ ...ZONES.gap, host: { ...ZONES.gap.host, from: 0, to: 5 } }]);
    const inner = build([ZONES.gap]);
    // The channel loses its two end faces (4 triangles).
    expect(inner.profile!.index.length - whole.profile!.index.length).toBe(12);
    const uv = whole.wash!.geometry.getAttribute('uv');
    expect(Array.from({ length: uv.count }, (_, i) => uv.getX(i)).every((u) => u === 0.5)).toBe(true);
  });

  it('a washer reaches 1.2 m down the wall, over a lining lies on its face, and never covers an opening', () => {
    const bare = build([ZONES.washer]);
    expect(range(bare.wash!, 1)[0]).toBeCloseTo(1.5, 5);
    expect(range(bare.wash!, 0)).toEqual([expect.closeTo(WALL_LED_SURFACE_LIFT, 5), expect.closeTo(WALL_LED_SURFACE_LIFT, 5)]);
    const lambri = { id: 'z', kind: 'WALL_ZONE', wallId: 'w3', from: 0, to: 4, top: 2.7, protrusion: 0.04, panel: { style: 'SLAT' } };
    const lined = build([lambri, ZONES.washer]);
    expect(range(lined.wash!, 0)[0]).toBeCloseTo(0.04 + WALL_LED_SURFACE_LIFT, 5);
    // Over the window of wall 1 (u 1..2.5, up to y 2.7) there is nothing to light.
    const over = build([{ ...ZONES.washer, host: { ...ZONES.washer.host, wallId: 'w1', from: 1, to: 2.5 } }]);
    expect(over.wash).toBeNull();
  });

  it('hides the parts of a faded wall or ceiling without reallocating, and restores them', () => {
    const g = build([ZONES.gap, ZONES.slot]);
    const index = g.profile!.geometry.index!;
    const before = Array.from(index.array);
    expect(showShell(g.profile!, (on) => on === 'ceiling')).toBe(true);
    const part = g.profile!.parts.find((p) => p.on === 2)!;
    expect(Array.from(index.array.slice(part.start, part.start + part.count)).every((i) => i === 0)).toBe(true);
    expect(g.profile!.geometry.index).toBe(index);
    expect(showShell(g.profile!, () => false)).toBe(false);
    expect(showShell(g.profile!, () => true)).toBe(true);
    expect(Array.from(index.array)).toEqual(before);
  });
});
