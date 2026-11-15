import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { capturedBoxBackPoint, wallForCapturedBox } from './capturedBoxWall';
import { wallsOf } from './polygon';

const square: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
const walls = wallsOf(square);
const yawOf = (wallIndex: number) => Math.atan2(walls[wallIndex]!.inwardNormal[0], walls[wallIndex]!.inwardNormal[1]);

describe('wallForCapturedBox', () => {
  it('picks the nearest wall and reports the clamped and raw projection', () => {
    const pick = wallForCapturedBox(walls, [1, 0.3], yawOf(0))!;
    expect(pick.wall.index).toBe(0);
    expect(pick.along).toBeCloseTo(1, 9);
    expect(pick.rawAlong).toBeCloseTo(1, 9);
    expect(pick.distance).toBeCloseTo(0.3, 9);
    expect(pick.angularDistance).toBeCloseTo(0, 9);
  });

  it('clamps along to the wall but keeps the raw projection', () => {
    const pick = wallForCapturedBox(walls, [4.1, -0.3], yawOf(0))!;
    expect(pick.along).toBe(4);
    expect(pick.rawAlong).toBeCloseTo(4.1, 9);
  });

  it('breaks a distance tie by the yaw: a corner point takes the wall the box faces', () => {
    // Equidistant (0.1) from wall 0 and wall 3 in the corner.
    expect(wallForCapturedBox(walls, [0.1, 0.1], yawOf(0))!.wall.index).toBe(0);
    expect(wallForCapturedBox(walls, [0.1, 0.1], yawOf(3))!.wall.index).toBe(3);
  });

  it('keeps the first wall when distance and yaw both tie, and honours a restricted candidate list', () => {
    expect(wallForCapturedBox(walls, [0.1, 0.1], Math.PI / 4)!.wall.index).toBe(0);
    expect(wallForCapturedBox([walls[2]!], [1, 0.3], yawOf(0))!.wall.index).toBe(2);
    expect(wallForCapturedBox([], [1, 1], 0)).toBeUndefined();
  });

  it('matches the nearest-wall rule of buildPlacedItem (pose path) over a grid of points and yaws', () => {
    // buildPlacedItem: candidates = walls.map(project clamped); chosen = reduce(nearer by > 1e-9, or tie within 1e-9 and smaller angle).
    const reference = (point: Vec2, rotationY: number) => {
      const candidates = walls.map((wall) => {
        const along = Math.max(0, Math.min(wall.length, (point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1]));
        const x = wall.start[0] + wall.dir[0] * along;
        const z = wall.start[1] + wall.dir[1] * along;
        const angle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
        const angularDistance = Math.abs(Math.atan2(Math.sin(rotationY - angle), Math.cos(rotationY - angle)));
        return { wall, along, distance: Math.hypot(point[0] - x, point[1] - z), angularDistance };
      });
      return candidates.reduce((best, next) => {
        if (next.distance < best.distance - 1e-9) return next;
        if (Math.abs(next.distance - best.distance) <= 1e-9 && next.angularDistance < best.angularDistance) return next;
        return best;
      });
    };
    for (let x = -0.5; x <= 4.5; x += 0.25) {
      for (let z = -0.5; z <= 4.5; z += 0.25) {
        for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.3]) {
          const got = wallForCapturedBox(walls, [x, z], yaw)!;
          const want = reference([x, z], yaw);
          expect([got.wall.index, got.along, got.distance]).toEqual([want.wall.index, want.along, want.distance]);
        }
      }
    }
  });
});

describe('capturedBoxBackPoint', () => {
  it('is the box centre moved half a depth against its facing', () => {
    for (let i = 0; i < 4; i++) {
      const wall = walls[i]!;
      const centre: Vec2 = [wall.start[0] + wall.dir[0] * 2 + (wall.inwardNormal[0] * 0.3) / 2, wall.start[1] + wall.dir[1] * 2 + (wall.inwardNormal[1] * 0.3) / 2];
      const back = capturedBoxBackPoint({ x: centre[0], z: centre[1], depth: 0.3, rotationY: yawOf(i) });
      expect(back[0]).toBeCloseTo(wall.start[0] + wall.dir[0] * 2, 9);
      expect(back[1]).toBeCloseTo(wall.start[1] + wall.dir[1] * 2, 9);
    }
  });
});
