/**
 * LV-8f §3.4: the one overlap test between a solid the design adds that is not a structure (`DesignObstacle`: joinery boxes and partial linings)
 * and an item, shared by placement (`resolveFloorPlacement`) and validation (`JOINERY_ITEM_OVERLAP`, `JOINERY_RUN_OVERLAP`). Pure; reads nothing
 * from the runs or compositions code.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from './geometry';

/** Heights closer than this (m) are touching, not overlapping (a wall unit sitting exactly on a box top, a box flush on the floor). */
export const OBSTACLE_Y_EPS = 1e-6;

/** The part of a `DesignObstacle` the test needs. */
export interface ObstacleShape {
  footprint: readonly Vec2[];
  baseY: number;
  topY: number;
}

/**
 * The first obstacle an item with convex footprint `corners` occupying [`bottom`, `top`] (metres above the base floor) runs into: the footprints
 * overlap AND the height ranges overlap, so a wall-hung item above a 50 cm TV unit is free. `top` may be Infinity (height unknown).
 */
export function obstacleHit<O extends ObstacleShape>(obstacles: readonly O[], corners: readonly (readonly Vec2[])[], bottom: number, top: number): O | undefined {
  return obstacles.find((o) => top - o.baseY > OBSTACLE_Y_EPS && o.topY - bottom > OBSTACLE_Y_EPS && corners.some((c) => convexPolygonsOverlap(c, o.footprint)));
}

/** Obstacles that stop a person (walkway): not higher than this above the floor (a shelf above head height leaves the passage open). E. */
export const WALKWAY_OBSTACLE_MAX_BASE_Y = 0.5;
