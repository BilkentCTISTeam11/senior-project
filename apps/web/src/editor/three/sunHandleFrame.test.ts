import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { sunHandleRadius, sunVector } from '@keyif/scene-engine';
import { sunHandleFrame } from './sunHandleFrame';

describe('lighting handle framing', () => {
  it.each([
    [3, 3, 1.2],
    [8, 6, 1.2],
    [4, 3, 0.5],
  ])('keeps a %i × %i m room and its handle on screen at 5°, 45° and 90° (aspect %f)', (width, depth, aspect) => {
    const ceilingHeight = 2.7;
    const bounds = { cx: width / 2, cz: depth / 2, maxX: width, maxZ: depth, span: Math.max(width, depth, ceilingHeight) };
    const radius = sunHandleRadius(Math.max(width, depth));
    for (const mode of ['ORBIT', 'DOLLHOUSE'] as const) {
      const pose = sunHandleFrame(bounds, ceilingHeight, mode, aspect, 50);
      const camera = new PerspectiveCamera(50, aspect, 0.05, 200);
      camera.position.fromArray(pose.position);
      camera.lookAt(new Vector3(...pose.target));
      camera.updateMatrixWorld();
      for (const elevation of [5, 45, 90]) {
        for (let azimuth = 0; azimuth < 360; azimuth += 5) {
          const direction = sunVector(azimuth, elevation);
          const point = new Vector3(
            bounds.cx + direction[0] * radius,
            ceilingHeight / 2 + direction[1] * radius,
            bounds.cz + direction[2] * radius,
          ).project(camera);
          expect(Math.abs(point.x), `${mode} ${azimuth}°/${elevation}° x`).toBeLessThan(0.9);
          expect(Math.abs(point.y), `${mode} ${azimuth}°/${elevation}° y`).toBeLessThan(0.9);
        }
      }
      for (const x of [0, width]) for (const y of [0, ceilingHeight]) for (const z of [0, depth]) {
        const corner = new Vector3(x, y, z).project(camera);
        expect(Math.abs(corner.x), `${mode} room x`).toBeLessThan(0.95);
        expect(Math.abs(corner.y), `${mode} room y`).toBeLessThan(0.95);
      }
    }
  });

  it('comes closer than the old fixed span × 3.3 framing (54-F)', () => {
    const bounds = { cx: 2, cz: 1.5, maxX: 4, maxZ: 3, span: 4 };
    for (const mode of ['ORBIT', 'DOLLHOUSE'] as const) {
      const pose = sunHandleFrame(bounds, 2.7, mode, 1.6, 50);
      const distance = new Vector3(...pose.position).distanceTo(new Vector3(...pose.target));
      expect(distance).toBeLessThan(4 * 3.3);
    }
  });

  it('frames the room and handle inside the part the open panel leaves visible (54-F)', () => {
    const bounds = { cx: 2.1, cz: 1.8, maxX: 4.2, maxZ: 3.6, span: 4.2 };
    const radius = sunHandleRadius(4.2);
    for (const [aspect, visible] of [
      [1280 / 720, { left: 0, right: (1280 - 528) / 1280, top: 0.125, bottom: 1 }],
      [393 / 852, { left: 0, right: 1, top: 0.105, bottom: 0.22 }],
    ] as const) {
      const pose = sunHandleFrame(bounds, 2.7, 'ORBIT', aspect, 50, visible);
      const camera = new PerspectiveCamera(50, aspect, 0.05, 500);
      camera.position.fromArray(pose.position);
      camera.lookAt(new Vector3(...pose.target));
      camera.updateMatrixWorld();
      const inside = (p: Vector3) => {
        const q = p.project(camera);
        const x = (q.x + 1) / 2;
        const y = (1 - q.y) / 2;
        return x >= visible.left && x <= visible.right && y >= visible.top && y <= visible.bottom;
      };
      for (const elevation of [5, 45, 90])
        for (let azimuth = 0; azimuth < 360; azimuth += 15) {
          const d = sunVector(azimuth, elevation);
          expect(inside(new Vector3(2.1 + d[0] * radius, 1.35 + d[1] * radius, 1.8 + d[2] * radius))).toBe(true);
        }
      for (const x of [0, 4.2]) for (const y of [0, 2.7]) for (const z of [0, 3.6])
        expect(inside(new Vector3(x, y, z))).toBe(true);
    }
  });
});
