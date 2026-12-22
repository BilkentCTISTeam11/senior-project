import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { disposeLightLines, LINE_FACE_DROP, lightLineGeometry, lightLineStats, showShell, type LineMesh } from './lightLineMeshes';
import { WALL_LED_SURFACE_LIFT } from './wallTreatmentMeshes';
import { LIP, ZONES, lineRoom, lit } from './lightLineTestKit';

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
