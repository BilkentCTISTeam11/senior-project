/**
 * CV3-09 §4.9 — motion groups of a storage module, read from its Part list (the generators tag `Part.group` and `Part.motion`,
 * so geometry and motion never disagree). Pure; 09g animates them, nothing here depends on an open state (§7.4 I1).
 *
 * `storageMotion(layout, interior?)` lists the groups left to right, bottom to top (the Part order): `[]` for a filler, an end
 * panel or an all-open module. With the resolved `interior` a group knows every zone it uncovers (a door set spans zones; a
 * sliding panel covers the bays it is in front of).
 *
 * Units are 0.1 mm like the Part list. Differences from the §4.9 sketch (recorded in the spec): offsets and travel are in units
 * (not mm), and `slidingPose` returns the offset of every panel (0 = at rest) instead of 0 | 1, because the displacement
 * depends on the exposed bay.
 */
import { type CarcassLayout } from '../carcass/parts';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type Part, type PartAxis } from '../carcass/partFormat';
import { frontSetsOf } from './parts';
import { type ResolvedInterior } from './interior';

export type MotionKind = 'HINGE' | 'SLIDE' | 'PULL';

/** Default opening angle of a hinged leaf. */
export const HINGE_MAX_ANGLE = (95 * Math.PI) / 180;
/** A drawer opens by 0.75 of its box depth, at most 0.40 m. */
export const PULL_TRAVEL_FACTOR = 0.75;
export const PULL_TRAVEL_MAX = 4000;

export interface MotionGroup {
  /** The group key of the parts: `door-b1-1`, `top-b2-1`, `drawer-b1z1-2`, `panel-2`. */
  key: string;
  kind: MotionKind;
  /** The Parts that move with it: front, handle, glass, hidden drawer box. */
  partKeys: string[];
  /** Zone keys this group uncovers. */
  zones: string[];
  /** HINGE: the vertical hinge axis (x, z) in module units: the `side` edge of the leaf, at its back face. */
  pivot?: [number, number];
  /** HINGE: `rotation.y = sign * angle` swings the free edge out to the front of the leaf. */
  sign?: 1 | -1;
  /** HINGE: radians. */
  maxAngle?: number;
  /** PULL: along +Z. */
  travel?: number;
  /** SLIDE: the track (0 = front, 1 = rear), the allowed offsets along X (`min <= 0 <= max`) and the distances to the left and right neighbour's position (null at the ends). */
  track?: 0 | 1;
  /** SLIDE: the 1-based bays whose centre this panel is the front-most panel over (empty without the resolved interior). */
  bays?: number[];
  range?: [number, number];
  strideLeft?: number | null;
  strideRight?: number | null;
}

const extentOf = (p: Part): [number, number][] => {
  const ext: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, i) => [p.positionMm[i]! - ext[a] / 2, p.positionMm[i]! + ext[a] / 2]);
};
const hull = (parts: Part[], axis: 0 | 1 | 2): [number, number] => [Math.min(...parts.map((p) => extentOf(p)[axis]![0])), Math.max(...parts.map((p) => extentOf(p)[axis]![1]))];

const PANEL_ROLES: ReadonlySet<Part['role']> = new Set(['SLIDING_PANEL', 'MIRROR', 'GLASS_PANE']);

export function storageMotion(layout: Pick<CarcassLayout, 'parts'>, interior?: ResolvedInterior): MotionGroup[] {
  const byGroup = new Map<string, Part[]>();
  for (const p of layout.parts) if (p.group !== undefined) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
  const groups: MotionGroup[] = [];
  const panels: { group: MotionGroup; x: [number, number] }[] = [];
  for (const [key, parts] of byGroup) {
    const motion = parts.find((p) => p.motion)?.motion;
    if (!motion) continue;
    const base = { key, partKeys: parts.map((p) => p.key), zones: [...new Set(parts.flatMap((p) => (p.zone ? [p.zone] : [])))] };
    if (motion.kind === 'slide') {
      groups.push({ ...base, kind: 'PULL', travel: Math.min(Math.round(motion.travel * PULL_TRAVEL_FACTOR), PULL_TRAVEL_MAX) });
    } else if (motion.kind === 'hinge') {
      const doors = parts.filter((p) => p.role === 'DOOR');
      const xPlane = doors[0]?.thicknessAxis === 'x';
      const [x0, x1] = hull(doors, 0);
      const [z0, z1] = hull(doors, 2);
      // A leaf on a Z plane hinges at its left or right end; a leaf on an X plane (the second leg of a corner) at its front (L) or back (R) end.
      const pivot: [number, number] = xPlane ? [x0, motion.side === 'L' ? z1 : z0] : [motion.side === 'L' ? x0 : x1, z0];
      // The top box's doors cover the `top` zone; a door set of the zones below covers every zone of its front set.
      const topBox = parts.some((p) => p.zone === 'top');
      const set = interior && !topBox ? interior.bays.flatMap(frontSetsOf).find((s) => s.zones[0] === parts[0]?.zone && s.zones.length > 0) : undefined;
      groups.push({ ...base, zones: set ? set.zones : base.zones, kind: 'HINGE', pivot, sign: motion.side === 'L' ? -1 : 1, maxAngle: HINGE_MAX_ANGLE });
    } else {
      const group: MotionGroup = { ...base, kind: 'SLIDE', track: motion.track, bays: [], range: [motion.min, motion.max] };
      groups.push(group);
      panels.push({ group, x: hull(parts.filter((p) => PANEL_ROLES.has(p.role)), 0) });
    }
  }
  panels.sort((a, b) => a.x[0] - b.x[0]);
  panels.forEach((p, i) => {
    p.group.strideLeft = i > 0 ? p.x[0] - panels[i - 1]!.x[0] : null;
    p.group.strideRight = i < panels.length - 1 ? panels[i + 1]!.x[0] - p.x[0] : null;
  });
  // The bays a sliding panel uncovers: those whose centre it is in front of (the front-most panel over that x). The interior's x is
  // relative to the inner face of the left side, the SIDE part with the lowest x (read by role, not by name).
  // Shell parts are the ones with no zone and no group (as the fill reads them): drawer boxes carry SIDE parts too.
  const sides = layout.parts.filter((p) => p.role === 'SIDE' && p.zone === undefined && p.group === undefined);
  if (interior && sides.length && panels.length) {
    const left = sides.reduce((a, b) => (extentOf(b)[0]![0] < extentOf(a)[0]![0] ? b : a));
    const ox = extentOf(left)[0]![1];
    for (const bay of interior.bays) {
      const centre = ox + (bay.x0 + bay.x1) / 2;
      const covering = panels.filter((p) => p.x[0] <= centre && centre <= p.x[1]).sort((a, b) => (a.group.track ?? 0) - (b.group.track ?? 0));
      if (covering[0]) {
        covering[0].group.bays!.push(bay.index);
        covering[0].group.zones.push(...bay.zones.map((z) => z.key));
      }
    }
  }
  return groups;
}

/**
 * The pose of the sliding panels that exposes `exposedBay` (1-based; null = all closed): the panel in front of it moves towards
 * its neighbour on the other track, the right one first, else the left one, by one stride or as far as its `range` allows (the
 * next panel on its own track stops it `SLIDING_OVERLAP` short); every other panel stays. Returns the X offset of every sliding
 * group in units (0 = at rest). Always within the group's `range`.
 */
export function slidingPose(groups: readonly MotionGroup[], exposedBay: number | null): Record<string, number> {
  const pose: Record<string, number> = Object.fromEntries(groups.filter((g) => g.kind === 'SLIDE').map((g) => [g.key, 0]));
  if (exposedBay === null) return pose;
  const front = groups.find((g) => g.kind === 'SLIDE' && g.bays?.includes(exposedBay));
  if (!front) return pose;
  const [min, max] = front.range ?? [0, 0];
  if (front.strideRight != null && max > 0) pose[front.key] = Math.min(front.strideRight, max);
  else if (front.strideLeft != null && min < 0) pose[front.key] = Math.max(-front.strideLeft, min);
  return pose;
}
