import { describe, expect, it } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { carcassLayout, type Part } from '../carcass/parts';
import { HINGE_MAX_ANGLE, storageMotion, type MotionGroup } from './motion';
import { limitHinges, wallBlockedHinges, WALL_HINGE_MAX_ANGLE } from './wallHinge';
import { CORNER_PRESET, extent, storageInput } from './storageLine.testkit';

const U = 10_000;
const build = (...args: Parameters<typeof storageInput>) => {
  const input = storageInput(...args);
  const layout = carcassLayout(input);
  expect(layout.issues).toEqual([]);
  return { input, parts: layout.parts, groups: storageMotion(layout, input.interior) };
};

/** Module-local plan bounds of a group opened to its maxAngle (the web's `applyPose`: rotation.y about the pivot). */
function openBounds(g: MotionGroup, parts: Part[]) {
  const a = g.sign! * g.maxAngle!;
  const xs: number[] = [];
  const zs: number[] = [];
  const closedPivot = g.pivot!;
  for (const p of parts.filter((q) => g.partKeys.includes(q.key) && q.visible))
    for (const x of extent(p)[0]!)
      for (const z of extent(p)[2]!) {
        const [dx, dz] = [x - closedPivot[0], z - closedPivot[1]];
        xs.push(closedPivot[0] + dx * Math.cos(a) + dz * Math.sin(a));
        zs.push(closedPivot[1] - dx * Math.sin(a) + dz * Math.cos(a));
      }
  return { x: [Math.min(...xs) / U, Math.max(...xs) / U], z: [Math.min(...zs) / U, Math.max(...zs) / U] } as const;
}

const room = (x0: number, x1: number, z0: number, z1: number): Pick<RoomDocument, 'floorPolygon' | 'structures'> => ({ floorPolygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] });
const origin = { position: { x: 0, y: 0, z: 0 }, rotationY: 0 };

describe('a hinge at a wall opens to 90° with its pivot moved inward', () => {
  const { parts, groups } = build('STORAGE', { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] }, { size: { width: 0.9, height: 2.2, depth: 0.6 } });
  const [left, right] = groups as [MotionGroup, MotionGroup];

  it.each([
    ['L', left, room(-0.45, 3, -0.3, 3)],
    ['R', right, room(-3, 0.45, -0.3, 3)],
  ] as const)('hinge %s flush against a side wall', (side, g, walls) => {
    const wallX = side === 'L' ? -0.45 : 0.45;
    const beyond = (b: ReturnType<typeof openBounds>) => (side === 'L' ? wallX - b.x[0] : b.x[1] - wallX);
    expect(beyond(openBounds(g, parts))).toBeGreaterThan(0.03); // the bug
    expect(wallBlockedHinges(groups, parts, origin, walls)).toEqual([g.key]);
    const limited = limitHinges(groups, parts, [g.key]);
    const fixed = limited.find((x) => x.key === g.key)!;
    expect(fixed.maxAngle).toBe(WALL_HINGE_MAX_ANGLE);
    expect(beyond(openBounds(fixed, parts))).toBeLessThanOrEqual(1e-9);
    expect((fixed.pivot![0] - g.pivot![0]) * (side === 'L' ? 1 : -1)).toBeGreaterThan(0);
    expect(fixed.pivot![1]).toBe(g.pivot![1]);
    expect(limited.find((x) => x.key !== g.key)).toBe(groups.find((x) => x.key !== g.key));
  });

  it('keeps 95° and the pivot away from walls, and follows the pose', () => {
    expect(wallBlockedHinges(groups, parts, origin, room(-3, 3, -0.3, 3))).toEqual([]);
    expect(limitHinges(groups, parts, [])).toBe(groups);
    expect(left.maxAngle).toBe(HINGE_MAX_ANGLE);
    // Turned half round against the wall behind: the module's left end is now at +x.
    const turned = { position: { x: 0, y: 0, z: 0 }, rotationY: Math.PI };
    expect(wallBlockedHinges(groups, parts, turned, room(-3, 0.45, -3, 0.3))).toEqual([left.key]);
    // Moved off the wall by more than the overswing.
    expect(wallBlockedHinges(groups, parts, { position: { x: 0.3, y: 0, z: 0 }, rotationY: 0 }, room(-0.45, 3, -0.3, 3))).toEqual([]);
  });

  it('an interior wall counts as well', () => {
    const structures = [{ id: 's', kind: 'WALL', x: -0.5, z: 0.5, width: 0.1, depth: 1.6, rotationY: 0 }] as unknown as RoomDocument['structures'];
    expect(wallBlockedHinges(groups, parts, origin, { ...room(-3, 3, -0.3, 3), structures })).toEqual([left.key]);
  });

  it('the corner leg on an X plane, both hinge sides', () => {
    const corner = build('STORAGE_CORNER', CORNER_PRESET.door, { size: CORNER_PRESET.size, options: CORNER_PRESET.options });
    const leg = corner.groups.find((g) => g.kind === 'HINGE' && corner.parts.find((p) => p.key === g.partKeys.find((k) => k.startsWith('door')))!.thicknessAxis === 'x')!;
    expect(leg).toBeDefined();
    // As generated (L, hinged at the front end) and mirrored to R (hinged at the other end of the same leaf).
    const door = corner.parts.filter((p) => leg.partKeys.includes(p.key) && p.role === 'DOOR');
    const zs = door.flatMap((p) => extent(p)[2]!);
    const mirrored: MotionGroup = { ...leg, sign: 1, pivot: [leg.pivot![0], Math.min(...zs)] };
    for (const [g, out] of [[leg, 1], [mirrored, -1]] as const) {
      const wallZ = g.pivot![1] / U;
      const walls = out === 1 ? room(-3, 3, -3, wallZ) : room(-3, 3, wallZ, 3);
      expect(wallBlockedHinges([g], corner.parts, origin, walls)).toEqual([g.key]);
      const fixed = limitHinges([g], corner.parts, [g.key])[0]!;
      const b = openBounds(fixed, corner.parts);
      expect(out === 1 ? b.z[1] - wallZ : wallZ - b.z[0]).toBeLessThanOrEqual(1e-9);
    }
  });
});
