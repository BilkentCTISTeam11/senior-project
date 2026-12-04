/**
 * Owner decision (CV3-09 bug fix): a hinged leaf whose hinge edge stands at a wall must not swing into it. The hinge side is kept;
 * such a leaf opens to 85° only, and its pivot moves inward (along the leaf plane) just far enough that, open, nothing of it
 * (panel or handle) is beyond its hinge edge. The closed pose is unchanged (the geometry is pivot-local).
 * Openings (door and window casings, the shut room door and its handle, the window sill, a fitted door or window product) are
 * obstacles too: a leaf whose swing would meet one follows the same rule, opening to the largest whole degree (85° at most) that
 * stays clear all the way, with the pivot moved inward for that angle. A leaf with free space keeps 95° and its pivot.
 * Pure; view only (the open state is never validated, §7.4 I1). Units: 0.1 mm for parts, metres for the world.
 */
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from '../extrude';
import { convexPolygonsOverlap, OPENING_FRAME_DEPTH, WINDOW_SILL_CENTER_INSET, WINDOW_SILL_DEPTH, WINDOW_SILL_HEIGHT, WINDOW_SILL_WIDTH_OVERHANG, windowHasSillLedge } from '../geometry';
import { OPENING_FRAME_WIDTH } from '../openingCasters';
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
  const corners: [number, number][] = []; // (u inward, v in front) of every part's plan corners
  for (const e of own.map(extentOf))
    for (const x of e[0]!)
      for (const z of e[2]!) {
        const d: Vec2 = [x - g.pivot![0], z - g.pivot![1]];
        const u = d[0] * inward[0] + d[1] * inward[1];
        const v = d[0] * front[0] + d[1] * front[1];
        width = Math.max(width, u);
        depth = Math.max(depth, v);
        corners.push([u, v]);
      }
    // The least inward pivot shift that keeps every corner on the leaf's side of the hinge edge at `angle`:
  // a corner ends at `shift + (u - shift) cos - v sin` inward.
  const shiftAt = (angle: number) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return Math.max(0, ...corners.map(([u, v]) => (v * s - u * c) / (1 - c)));
  };
  return { own, inward, front, width, depth, shiftAt };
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

/** Kept between a leaf and an opening's parts (metres). */
export const OPENING_CLEARANCE = 0.005;
/** Below this the leaf cannot usefully open: the module itself stands in the opening's way. */
const MIN_USEFUL_DEGREES = 30;
/** What `OpeningMesh` draws of a shut room door: the leaf's face (panels included) and its handle's, from the wall face. */
const DOOR_LEAF_FRONT = 0.052;
const DOOR_HANDLE = { front: 0.0825, halfLength: 0.065, halfHeight: 0.01, maxHeight: 1, along: 0.8 };
const WINDOW_GLAZING_FRONT = 0.04;

/** A box standing on a wall's inner face, as a world plan quad and a height band. */
export interface OpeningObstacle {
  quad: Vec2[];
  y: [number, number];
}

/** The size of a fitted door or window product (metres); `slideDepth` for a sliding one that stands in front of the wall. */
export interface FittedOpeningSize {
  width: number;
  depth: number;
  slideDepth?: number;
}

type HingeRoom = Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'structures' | 'openings'>>;

/** The solid parts of the room's wall openings, as drawn (`OpeningMesh`, or the fitted product's envelope), grown by the clearance. */
export function openingObstacles(room: HingeRoom, fitted: ReadonlyMap<string, FittedOpeningSize> = new Map()): OpeningObstacle[] {
  const walls = wallsOf(room.floorPolygon);
  const out: OpeningObstacle[] = [];
  for (const o of room.openings ?? []) {
    const wall = walls[o.wallIndex];
    if (!wall) continue;
    const g = OPENING_CLEARANCE;
    const at = (along: number, out_: number): Vec2 => [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * out_, wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * out_];
    const mid = o.offset + o.width / 2;
    const [w, h, y0, F] = [o.width, o.height, o.sillHeight, OPENING_FRAME_WIDTH];
    /** x relative to the opening's centre (along the wall), y above its sill, `front` into the room. */
    const box = (x0: number, x1: number, b: number, t: number, front: number) =>
      out.push({ quad: [at(mid + x0 - g, 0), at(mid + x1 + g, 0), at(mid + x1 + g, front + g), at(mid + x0 - g, front + g)], y: [y0 + b - g, y0 + t + g] });
    const product = fitted.get(o.id);
    if (product) {
      // A product model is centred in the wall's thickness; a sliding leaf stands in front of the wall.
      const front = Math.max(product.slideDepth ?? 0, (product.depth - WALL_THICKNESS) / 2);
      const half = Math.max(w, product.width) / 2;
      if (front > 0) box(-half, half, 0, h, front);
      continue;
    }
    box(-w / 2, -w / 2 + F, 0, h, OPENING_FRAME_DEPTH);
    box(w / 2 - F, w / 2, 0, h, OPENING_FRAME_DEPTH);
    box(-w / 2, w / 2, h - F, h, OPENING_FRAME_DEPTH);
    if (o.type === 'DOOR') {
      box(-w / 2 + F, w / 2 - F, 0, h - F, DOOR_LEAF_FRONT);
      const handleY = Math.min(DOOR_HANDLE.maxHeight, h * 0.5);
      // The handle is at the free edge, opposite the hinge.
      const x = (o.swing?.endsWith('RIGHT') ? -1 : 1) * (w / 2 - F) * DOOR_HANDLE.along;
      box(x - DOOR_HANDLE.halfLength, x + DOOR_HANDLE.halfLength, handleY - DOOR_HANDLE.halfHeight, handleY + DOOR_HANDLE.halfHeight, DOOR_HANDLE.front);
    } else if (o.type === 'WINDOW') {
      box(-w / 2, w / 2, 0, F, OPENING_FRAME_DEPTH);
      box(-w / 2 + F, w / 2 - F, F, h - F, WINDOW_GLAZING_FRONT);
      if (windowHasSillLedge(o)) {
        const half = (w + WINDOW_SILL_WIDTH_OVERHANG) / 2;
        box(-half, half, -WINDOW_SILL_HEIGHT, 0, WINDOW_SILL_CENTER_INSET + WINDOW_SILL_DEPTH / 2);
      }
    }
  }
  return out;
}

/** How one hinged group of a placed module opens when something is in its way. */
export interface HingeLimit {
  key: string;
  maxAngle: number;
  pivot: [number, number];
  /** No angle of at least 30° clears an opening: the module itself stands in its way (only the wall rule is applied). */
  obstructed?: true;
}

/** The limits of the module's hinged groups at its pose; groups that open as usual are not listed. */
export function hingeLimits(
  groups: readonly MotionGroup[],
  parts: readonly Part[],
  pose: ShelfHostPose,
  room: HingeRoom,
  fitted?: ReadonlyMap<string, FittedOpeningSize>,
): HingeLimit[] {
  const atWall = new Set(wallBlockedHinges(groups, parts, pose, room));
  const obstacles = openingObstacles(room, fitted);
  const cos = Math.cos(pose.rotationY);
  const sin = Math.sin(pose.rotationY);
  const out: HingeLimit[] = [];
  for (const g of groups) {
    if (g.kind !== 'HINGE' || !g.pivot) continue;
    const blocked = atWall.has(g.key);
    if (!blocked && !obstacles.length) continue;
    const { own, inward, shiftAt } = leafOf(g, parts);
    // The one rule for a leaf at a wall and at a casing: open less, about the pivot moved inward for that angle.
    const pivotAt = (angle: number): [number, number] => {
      const shift = shiftAt(angle);
      return [g.pivot![0] + inward[0] * shift, g.pivot![1] + inward[1] * shift];
    };
    const boxes = own.map((p) => {
      const [x, y, z] = extentOf(p) as [[number, number], [number, number], [number, number]];
      return { y: [pose.position.y + y[0] / U, pose.position.y + y[1] / U], corners: [[x[0], z[0]], [x[1], z[0]], [x[1], z[1]], [x[0], z[1]]] as Vec2[] };
    });
    /** Whether the swing from shut to `max`, about the pivot of `max`, stays clear of every opening. */
    const clear = (max: number, pivot: [number, number] = pivotAt(max)): boolean => {
      const near = obstacles.filter((o) => boxes.some((b) => Math.min(o.y[1], b.y[1]!) > Math.max(o.y[0], b.y[0]!)));
      if (!near.length) return true;
      const steps = Math.ceil((max * 180) / Math.PI - 1e-9);
      for (let i = 0; i <= steps; i++) {
        const a = (g.sign ?? 1) * Math.min(max, (i * Math.PI) / 180);
        const [c, s] = [Math.cos(a), Math.sin(a)];
        for (const b of boxes) {
          const quad = b.corners.map(([x, z]): Vec2 => {
            const [dx, dz] = [x - g.pivot![0], z - g.pivot![1]];
            const [lx, lz] = [(pivot[0] + dx * c + dz * s) / U, (pivot[1] - dx * s + dz * c) / U];
            return [pose.position.x + lx * cos + lz * sin, pose.position.z - lx * sin + lz * cos];
          });
          if (near.some((o) => Math.min(o.y[1], b.y[1]!) > Math.max(o.y[0], b.y[0]!) && convexPolygonsOverlap(quad, o.quad, 1e-6))) return false;
        }
      }
      return true;
    };
    const usual = g.maxAngle ?? 0;
    if (!blocked && clear(usual, g.pivot)) continue;
    const cap = Math.round((WALL_HINGE_MAX_ANGLE * 180) / Math.PI);
    let degrees = cap;
    while (degrees >= MIN_USEFUL_DEGREES && !clear((degrees * Math.PI) / 180)) degrees--;
    if (degrees >= MIN_USEFUL_DEGREES) out.push({ key: g.key, maxAngle: (degrees * Math.PI) / 180, pivot: pivotAt((degrees * Math.PI) / 180) });
    else out.push({ key: g.key, maxAngle: blocked ? WALL_HINGE_MAX_ANGLE : usual, pivot: blocked ? pivotAt(WALL_HINGE_MAX_ANGLE) : g.pivot, obstructed: true });
  }
  return out;
}

/** `groups` with their `limits` applied; the same array when there are none. */
export function limitHinges(groups: readonly MotionGroup[], limits: readonly HingeLimit[]): readonly MotionGroup[] {
  if (!limits.length) return groups;
  return groups.map((g) => {
    const limit = limits.find((l) => l.key === g.key);
    return limit ? { ...g, maxAngle: limit.maxAngle, pivot: limit.pivot } : g;
  });
}
