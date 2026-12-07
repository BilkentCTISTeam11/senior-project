/**
 * CV3-09c §4.9 — `storageMotion` (groups read from the Part list) and `slidingPose`, for every storage variant.
 */
import { describe, expect, it } from 'vitest';
import { carcassLayout, type Part } from '../carcass/parts';
import { type StorageInterior } from '@keyif/scene-schema';
import { HINGE_MAX_ANGLE, slidingPose, storageMotion, type MotionGroup } from './motion';
import { CORNER_PRESET, SLIDING_PRESET, STORAGE_LINE, STORAGE_PRESETS, extent, storageInput } from './storageLine.testkit';

const motionOf = (moduleType: Parameters<typeof storageInput>[0], interior: StorageInterior, over: Parameters<typeof storageInput>[2] = {}) => {
  const input = storageInput(moduleType, interior, over);
  const layout = carcassLayout(input);
  expect(layout.issues).toEqual([]);
  return { layout, input, groups: storageMotion(layout, input.interior) };
};
const slidingOf = (panels: 2 | 3 | 4, width: number) => motionOf('STORAGE_SLIDING', SLIDING_PRESET.interior, { size: { width, height: 2.4, depth: 0.65 }, options: { panels } });

/** Where the free edge of a leaf goes under `rotation.y = sign * angle` (about the pivot), as seen in the module frame. */
const swing = (g: MotionGroup, parts: Part[], angle: number) => {
  const doors = parts.filter((p) => g.partKeys.includes(p.key) && p.role === 'DOOR');
  const xPlane = doors[0]!.thicknessAxis === 'x';
  const xs = doors.flatMap((p) => extent(p)[0]!);
  const zs = doors.flatMap((p) => extent(p)[2]!);
  const [px, pz] = g.pivot!;
  // The free edge: the end of the leaf away from the pivot, at the leaf's back face.
  const free: [number, number] = xPlane ? [Math.min(...xs), Math.abs(Math.min(...zs) - pz) > Math.abs(Math.max(...zs) - pz) ? Math.min(...zs) : Math.max(...zs)] : [Math.abs(Math.min(...xs) - px) > Math.abs(Math.max(...xs) - px) ? Math.min(...xs) : Math.max(...xs), Math.min(...zs)];
  const a = g.sign! * angle;
  const [dx, dz] = [free[0] - px, free[1] - pz];
  // Three.js rotation about +Y: x' = x cos + z sin, z' = -x sin + z cos.
  return { dx, dz, x: dx * Math.cos(a) + dz * Math.sin(a), z: -dx * Math.sin(a) + dz * Math.cos(a), xPlane };
};

describe('storageMotion: kinds, order, parts', () => {
  it('a hinged wardrobe: one HINGE group per leaf, one PULL group per drawer, in Part order (bays left to right), with its parts and the zones its door set uncovers', () => {
    const { groups, layout } = motionOf('STORAGE', STORAGE_PRESETS.wardrobe.interior, { size: STORAGE_PRESETS.wardrobe.size });
    expect(groups.map((g) => [g.key, g.kind])).toEqual([['door-b1-1', 'HINGE'], ['drawer-b1z1-1', 'PULL'], ['drawer-b1z1-2', 'PULL'], ['door-b2-1', 'HINGE']]);
    const door = groups.find((g) => g.key === 'door-b1-1')!;
    expect(door.zones).toEqual(['b1z1', 'b1z2']); // the door set spans both zones of the bay
    expect(door.partKeys).toEqual(layout.parts.filter((p) => p.group === 'door-b1-1').map((p) => p.key));
    expect(door.maxAngle).toBe(HINGE_MAX_ANGLE);
    expect(Math.round((HINGE_MAX_ANGLE * 180) / Math.PI)).toBe(95);
  });

  it('PULL travel: three quarters of the drawer box depth, at most 0.40 m', () => {
    const { groups, layout } = motionOf('STORAGE', { bays: [{ zones: [{ kind: 'DRAWERS', n: 2, front: 'OPEN' }] }] }, { size: { width: 0.6, height: 0.7, depth: 0.5 } });
    const pulls = groups.filter((g) => g.kind === 'PULL');
    expect(pulls).toHaveLength(2);
    const box = layout.parts.find((p) => p.key === 'drawer-b1z1-1-side-l')!;
    for (const g of pulls) {
      expect(g.travel).toBe(Math.round(box.sizeMm[1] * 0.75));
      expect(g.travel!).toBeLessThanOrEqual(4000);
    }
    const deep = motionOf('STORAGE', { bays: [{ zones: [{ kind: 'DRAWERS', n: 2, front: 'OPEN' }] }] }, { size: { width: 0.6, height: 0.7, depth: 0.9 } });
    expect(deep.groups.filter((g) => g.kind === 'PULL').every((g) => g.travel === 4000 || g.travel! < 4000)).toBe(true);
  });

  it('[] for a filler, an end panel and a module whose fronts are all open', () => {
    for (const moduleType of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const) {
      const layout = carcassLayout({ moduleType, width: 0.08, height: 2.4, depth: 0.6, options: {}, line: STORAGE_LINE, handle: 'bar', inRun: true });
      expect(storageMotion(layout)).toEqual([]);
    }
    expect(motionOf('STORAGE', STORAGE_PRESETS.tv.interior, { size: STORAGE_PRESETS.tv.size, options: {} }).groups.every((g) => g.kind === 'PULL')).toBe(true);
    expect(motionOf('STORAGE_CORNER', CORNER_PRESET.open, { size: CORNER_PRESET.size, options: CORNER_PRESET.options }).groups).toEqual([]);
  });
});

describe('storageMotion: hinge axes', () => {
  it('a Z-plane leaf hinges on the side edge at its back face, and `sign` swings the free edge to the front', () => {
    const { groups, layout } = motionOf('STORAGE', { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] }, { size: { width: 0.9, height: 2.2, depth: 0.6 } });
    const [left, right] = groups as [MotionGroup, MotionGroup];
    const doorL = layout.parts.find((p) => p.key === 'door-b1-1')!;
    const doorR = layout.parts.find((p) => p.key === 'door-b1-2')!;
    expect(left.pivot).toEqual([extent(doorL)[0]![0], extent(doorL)[2]![0]]);
    expect(right.pivot).toEqual([extent(doorR)[0]![1], extent(doorR)[2]![0]]);
    expect([left.sign, right.sign]).toEqual([-1, 1]);
    for (const g of [left, right]) {
      const s = swing(g, layout.parts, Math.PI / 2);
      expect(s.z).toBeGreaterThan(Math.abs(s.dx) * 0.99); // a quarter turn puts the free edge as far in front as the leaf is wide
      expect(Math.abs(s.x)).toBeLessThan(2);
    }
  });

  it('the top box leaves hinge too, and a bay hinge R puts the pivot on the right', () => {
    const { groups } = motionOf('STORAGE', { bays: [{ hinge: 'R', zones: [{ kind: 'HANG', front: 'DOOR' }] }] }, { size: { width: 0.6, height: 2.6, depth: 0.6 }, options: { topBox: 300 } });
    expect(groups.map((g) => [g.key, g.sign])).toEqual([['door-b1-1', 1], ['top-b1-1', 1]]);
    expect(groups.every((g) => g.pivot![0] > 0)).toBe(true);
  });

  it('corner leaves: leaf A pivots at its outer end, leaf B at its front end on the X plane; both swing out of the cabinet', () => {
    const { groups, layout } = motionOf('STORAGE_CORNER', CORNER_PRESET.door, { size: CORNER_PRESET.size, options: CORNER_PRESET.options });
    const [a, b] = groups as [MotionGroup, MotionGroup];
    expect([a.key, b.key]).toEqual(['door-b1-1', 'door-b2-1']);
    const doorA = layout.parts.find((p) => p.key === 'door-b1-1')!;
    const doorB = layout.parts.find((p) => p.key === 'door-b2-1')!;
    expect(a.pivot).toEqual([extent(doorA)[0]![1], extent(doorA)[2]![0]]);
    expect(b.pivot).toEqual([extent(doorB)[0]![0], extent(doorB)[2]![1]]);
    const sa = swing(a, layout.parts, Math.PI / 2);
    expect(sa.z).toBeGreaterThan(0); // leaf A's free edge goes to +z (in front of leg A)
    const sb = swing(b, layout.parts, Math.PI / 2);
    expect(sb.xPlane).toBe(true);
    expect(sb.x).toBeGreaterThan(0); // leaf B's free edge goes to +x (in front of leg B)
  });
});

describe('slidingPose', () => {
  it.each([[2, 1.2], [3, 3.0], [4, 3.6]] as const)('%i panels: one SLIDE group each on alternating tracks; bays are assigned to the front-most panel', (n, width) => {
    const { groups } = slidingOf(n, width);
    const slides = groups.filter((g) => g.kind === 'SLIDE');
    expect(slides.map((g) => [g.key, g.track])).toEqual(Array.from({ length: n }, (_, i) => [`panel-${i + 1}`, i % 2]));
    expect(slides.every((g) => g.range![0] <= 0 && g.range![1] >= 0)).toBe(true);
    // Strides: neighbours exist on the sides that have one; the ends have none.
    expect(slides[0]!.strideLeft).toBeNull();
    expect(slides[n - 1]!.strideRight).toBeNull();
    // Every bay's first zone belongs to exactly one panel.
    for (const bay of [1, 2, 3]) expect(slides.filter((g) => g.zones.includes(`b${bay}z1`))).toHaveLength(1);
  });

  it('exposing a bay moves the panel in front of it towards its right neighbour (else the left one) as far as its own track allows; the others stay; null closes all', () => {
    const { groups: all } = slidingOf(3, 3.0);
    const groups = all.filter((g) => g.kind === 'SLIDE');
    const closed = slidingPose(groups, null);
    expect(Object.keys(closed)).toEqual(['panel-1', 'panel-2', 'panel-3']);
    expect(Object.values(closed).every((v) => v === 0)).toBe(true);
    // 3 bays under 3 panels: bay 1 is in front of panel 1 (front track), bay 2 behind panel 2's centre (rear, uncovered in front), bay 3 in front of panel 3.
    const front = (bay: number) => groups.find((g) => g.zones.includes(`b${bay}z1`))!;
    expect(front(1).key).toBe('panel-1');
    expect(front(3).key).toBe('panel-3');
    const p1 = slidingPose(groups, 1);
    // Panel 3 is on panel 1's track: panel 1 stops against it, one overlap short of panel 2's position.
    expect(p1['panel-1']).toBe(groups[0]!.range![1]);
    expect(p1['panel-1']).toBe(groups[0]!.strideRight! - 250);
    expect(p1['panel-2']).toBe(0);
    expect(p1['panel-3']).toBe(0);
    // Panel 3 has no right neighbour: it moves left, again stopped by panel 1.
    const p3 = slidingPose(groups, 3);
    expect(p3['panel-3']).toBe(groups[2]!.range![0]);
    expect(p3['panel-3']).toBe(-groups[2]!.strideLeft! + 250);
    // A bay that does not exist changes nothing.
    expect(Object.values(slidingPose(groups, 9)).every((v) => v === 0)).toBe(true);
  });

  it('the pose and the bay assignment read structured data: no zone-key naming and no `side-l` part name (09c review MINOR)', () => {
    const { layout, input } = slidingOf(3, 3.0);
    const reference = storageMotion(layout, input.interior).filter((g) => g.kind === 'SLIDE');
    // Rename every part (the sides included) and every zone key: the groups and the poses must not change.
    const rename = (key: string) => `x-${key}`;
    const renamed = {
      parts: layout.parts.map((p) => ({ ...p, key: p.role === 'SIDE' ? rename(p.key) : p.key, ...(p.zone ? { zone: `zone-${p.zone}` } : {}) })),
    };
    const interior = { ...input.interior!, bays: input.interior!.bays.map((bay) => ({ ...bay, zones: bay.zones.map((z) => ({ ...z, key: `zone-${z.key}` })) })) };
    const groups = storageMotion(renamed, interior).filter((g) => g.kind === 'SLIDE');
    expect(groups.map((g) => g.bays)).toEqual(reference.map((g) => g.bays));
    expect(reference.flatMap((g) => g.bays!).sort()).toEqual([1, 2, 3]);
    for (const bay of [null, 1, 2, 3]) expect(slidingPose(groups, bay)).toEqual(slidingPose(reference, bay));
    expect(slidingPose(groups, 1)['panel-1']).not.toBe(0);
  });

  it('every pose stays inside the group ranges (the travel never pulls a panel out of the carcass), for every bay and panel count', () => {
    for (const [n, width] of [[2, 1.2], [3, 3.0], [4, 3.6]] as const) {
      const { groups } = slidingOf(n, width);
      for (const bay of [null, 1, 2, 3]) {
        const pose = slidingPose(groups, bay);
        for (const g of groups.filter((q) => q.kind === 'SLIDE')) {
          expect(pose[g.key]!).toBeGreaterThanOrEqual(g.range![0]);
          expect(pose[g.key]!).toBeLessThanOrEqual(g.range![1]);
        }
      }
    }
  });

  it('a pose target lands the panel exactly on its neighbour with 2 panels, and against the next panel on its own track with 4', () => {
    const body = (layout: { parts: readonly Part[] }, g: MotionGroup) => layout.parts.filter((p) => p.group === g.key && p.role !== 'HANDLE').map((p) => extent(p)[0]!);
    const x0 = (layout: { parts: readonly Part[] }, g: MotionGroup) => Math.min(...body(layout, g).map((e) => e[0]));
    const x1 = (layout: { parts: readonly Part[] }, g: MotionGroup) => Math.max(...body(layout, g).map((e) => e[1]));
    const two = slidingOf(2, 1.2);
    const [a1, a2] = two.groups.filter((g) => g.kind === 'SLIDE') as [MotionGroup, MotionGroup];
    expect(x0(two.layout, a1) + slidingPose(two.groups, 1)['panel-1']!).toBe(x0(two.layout, a2));
    const four = slidingOf(4, 3.6);
    const [g1, , g3] = four.groups.filter((g) => g.kind === 'SLIDE') as [MotionGroup, MotionGroup, MotionGroup];
    expect(x1(four.layout, g1) + slidingPose(four.groups, 1)['panel-1']!).toBe(x0(four.layout, g3));
  });
});
