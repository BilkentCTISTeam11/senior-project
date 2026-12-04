/**
 * Owner decision (CV3-09 bug fix): a hinged leaf whose hinge edge stands at a wall must not swing into it. The hinge side is kept;
 * such a leaf opens to 85° only, and its pivot moves inward (along the leaf plane) just far enough that, open, nothing of it
 * (panel or handle) is beyond its hinge edge. The closed pose is unchanged (the geometry is pivot-local).
 * Pure; view only (the open state is never validated, §7.4 I1). Units: 0.1 mm for parts, metres for the world.
 */
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type Part, type PartAxis } from '../carcass/partFormat';
import { segmentsIntersect, wallsOf } from '../polygon';
import { isHangingWall, structureCorners } from '../structures';
import type { ShelfHostPose } from './cells';
import type { MotionGroup } from './motion';

export const WALL_HINGE_MAX_ANGLE = (85 * Math.PI) / 180;
const U = 10_000;
/** The probe starts this far inside the hinge edge, so a module flush with (or a hair inside) the wall is still found. */
const PROBE_INSET = 0.02;

const extentOf = (p: Part): [number, number][] => {
  const ext: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, i) => [p.positionMm[i]! - ext[a] / 2, p.positionMm[i]! + ext[a] / 2]);
};

/** A hinged leaf in its own plan axes: `inward` runs from the hinge edge across the leaf, `front` is the way it faces. */
function leafOf(g: MotionGroup, parts: readonly Part[]) {
  const own = parts.filter((p) => g.partKeys.includes(p.key) && p.visible);
  const xPlane = own.find((p) => p.role === 'DOOR')?.thicknessAxis === 'x';
  const side = g.sign === -1 ? 1 : -1; // +1 = hinge L
  const inward: Vec2 = xPlane ? [0, -side] : [side, 0];
  const front: Vec2 = xPlane ? [1, 0] : [0, 1];
  let width = 0;
  let depth = 0;
  // The least inward pivot shift that keeps every corner on the leaf's side of the hinge edge at `WALL_HINGE_MAX_ANGLE`:
  // a corner at (u inward, v in front) ends at `shift + (u - shift) cos - v sin` inward.
  const c = Math.cos(WALL_HINGE_MAX_ANGLE);
  const s = Math.sin(WALL_HINGE_MAX_ANGLE);
  let shift = 0;
  for (const e of own.map(extentOf))
    for (const x of e[0]!)
      for (const z of e[2]!) {
        const d: Vec2 = [x - g.pivot![0], z - g.pivot![1]];
        const u = d[0] * inward[0] + d[1] * inward[1];
        const v = d[0] * front[0] + d[1] * front[1];
        width = Math.max(width, u);
        depth = Math.max(depth, v);
        shift = Math.max(shift, (v * s - u * c) / (1 - c));
      }
  return { inward, front, width, depth, shift };
}

/**
 * The keys of the hinged groups of a placed module whose hinge edge is at, or within the leaf's overswing distance (how far past
 * that edge it reaches at its normal `maxAngle`) of, a room wall or a standing interior wall or column.
 */
export function wallBlockedHinges(
  groups: readonly MotionGroup[],
  parts: readonly Part[],
  pose: ShelfHostPose,
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'structures'>>,
): string[] {
  const outlines = [room.floorPolygon, ...(room.structures ?? []).filter((s) => !isHangingWall(s)).map((s) => structureCorners(s))];
  const walls = outlines.flatMap((outline) => wallsOf(outline));
  const c = Math.cos(pose.rotationY);
  const s = Math.sin(pose.rotationY);
  const world = (x: number, z: number): Vec2 => [pose.position.x + x * c + z * s, pose.position.z - x * s + z * c];
  return groups
    .filter((g) => {
      if (g.kind !== 'HINGE' || !g.pivot) return false;
      const { inward, front, width, depth } = leafOf(g, parts);
      const angle = g.maxAngle ?? 0;
      const overswing = Math.max(0, (depth * Math.sin(angle) - width * Math.cos(angle)) / U);
      // Probes across the leaf plane at several distances in front of it (the area the leaf sweeps).
      return [0, depth, width / 2, width].some((v) => {
        const at = (along: number) => world(g.pivot![0] / U + (front[0] * v) / U + inward[0] * along, g.pivot![1] / U + (front[1] * v) / U + inward[1] * along);
        const from = at(PROBE_INSET);
        const to = at(-overswing);
        return walls.some((w) => segmentsIntersect(from, to, w.start, w.end));
      });
    })
    .map((g) => g.key);
}

/** `groups` with the `blocked` hinges at 85° with their pivot moved inward; the same array when none is blocked. */
export function limitHinges(groups: readonly MotionGroup[], parts: readonly Part[], blocked: readonly string[]): readonly MotionGroup[] {
  if (!blocked.length) return groups;
  return groups.map((g) => {
    if (!blocked.includes(g.key) || g.kind !== 'HINGE' || !g.pivot) return g;
    const { inward, shift } = leafOf(g, parts);
    return { ...g, maxAngle: WALL_HINGE_MAX_ANGLE, pivot: [g.pivot[0] + inward[0] * shift, g.pivot[1] + inward[1] * shift] as [number, number] };
  });
}
