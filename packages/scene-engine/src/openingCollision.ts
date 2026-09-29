import { convexPolygonsOverlap, footprintCorners, type Footprint } from './geometry';
import type { Vec2 } from '@keyif/scene-schema';

/** Row-major local X/Z grid. Null cells contain no triangles; heights are metres above model origin. */
export interface HeightMap {
  n: number;
  min: (number | null)[];
  max: (number | null)[];
}

export interface OpeningVolume { corners: Vec2[]; vMin: number; vMax: number }

/** Shared by validation and snapping, including the bounding-box fallback for legacy assets. */
export function footprintOverlapsOpening(
  footprint: Footprint,
  y: number,
  height: number,
  heightMap: HeightMap | null | undefined,
  volume: OpeningVolume,
): boolean {
  if (!convexPolygonsOverlap(footprintCorners(footprint), volume.corners)) return false;
  const n = heightMap?.n;
  if (!n || !Number.isInteger(n) || n < 1 || n > 64 || heightMap.min.length !== n * n || heightMap.max.length !== n * n) {
    return y + height > volume.vMin + 1e-6 && volume.vMax > y + 1e-6;
  }
  for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
    const i = row * n + col;
    const lo = heightMap.min[i], hi = heightMap.max[i];
    if (lo === null || hi === null || lo === undefined || hi === undefined) continue;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return y + height > volume.vMin + 1e-6 && volume.vMax > y + 1e-6;
    if (y + hi <= volume.vMin + 1e-6 || volume.vMax <= y + lo + 1e-6) continue;
    const cell = footprintCorners({
      ...footprint,
      cx: footprint.cx + ((col + 0.5) / n - 0.5) * footprint.width * Math.cos(footprint.rotationY)
        + ((row + 0.5) / n - 0.5) * footprint.depth * Math.sin(footprint.rotationY),
      cz: footprint.cz - ((col + 0.5) / n - 0.5) * footprint.width * Math.sin(footprint.rotationY)
        + ((row + 0.5) / n - 0.5) * footprint.depth * Math.cos(footprint.rotationY),
      width: footprint.width / n,
      depth: footprint.depth / n,
    });
    if (convexPolygonsOverlap(cell, volume.corners)) return true;
  }
  return false;
}
