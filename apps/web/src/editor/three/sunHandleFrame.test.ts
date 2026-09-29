import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { sunHandleRadius, sunVector } from '@keyif/scene-engine';
import { sunHandleFrame } from './sunHandleFrame';

describe('lighting handle framing', () => {
  it.each([
    [3, 3],
    [8, 6],
  ])('keeps a %i × %i m room and its handle on screen at 5°, 45° and 90°', (width, depth) => {
    const ceilingHeight = 2.7;
    const bounds = { cx: width / 2, cz: depth / 2, maxX: width, maxZ: depth, span: Math.max(width, depth, ceilingHeight) };
    const radius = sunHandleRadius(Math.max(width, depth));
    for (const mode of ['ORBIT', 'DOLLHOUSE'] as const) {
      const pose = sunHandleFrame(bounds, ceilingHeight, mode);
      const camera = new PerspectiveCamera(50, 1.2, 0.05, 200);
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
          expect(Math.abs(point.x), `${mode} ${azimuth}°/${elevation}° x`).toBeLessThan(0.95);
          expect(Math.abs(point.y), `${mode} ${azimuth}°/${elevation}° y`).toBeLessThan(0.95);
        }
      }
      for (const x of [0, width]) for (const y of [0, ceilingHeight]) for (const z of [0, depth]) {
        const corner = new Vector3(x, y, z).project(camera);
        expect(Math.abs(corner.x), `${mode} room x`).toBeLessThan(0.95);
        expect(Math.abs(corner.y), `${mode} room y`).toBeLessThan(0.95);
      }
    }
  });
});
