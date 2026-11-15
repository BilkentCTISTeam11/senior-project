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

  // `apps/web` `buildPlacedItem` calls this function (M9-7b S1a-3); its behaviour is pinned there (buildPlacedItem.test.ts), so no copy of its old rule lives here.
  it('is a pure function of its inputs: nearest wall by a straight distance, along clamped, a grid with no tie', () => {
    let checked = 0;
    for (let x = -0.5; x <= 4.5; x += 0.25) {
      for (let z = -0.5; z <= 4.5; z += 0.25) {
        const ranked = walls.map((w) => {
          const along = Math.max(0, Math.min(w.length, (x - w.start[0]) * w.dir[0] + (z - w.start[1]) * w.dir[1]));
          return { index: w.index, along, d: Math.hypot(x - (w.start[0] + w.dir[0] * along), z - (w.start[1] + w.dir[1] * along)) };
        }).sort((a, b) => a.d - b.d);
        if (ranked[1]!.d - ranked[0]!.d < 1e-6) continue;
        const got = wallForCapturedBox(walls, [x, z], 0.3)!;
        expect([got.wall.index, got.along, got.distance]).toEqual([ranked[0]!.index, ranked[0]!.along, ranked[0]!.d]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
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
