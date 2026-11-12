import { pointInPolygon, polygonArea } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/**
 * A point inside `polygon` for a plan label: the area centroid when it lies inside, else the middle of the widest
 * stretch of the polygon along the centroid's horizontal line (concave shapes), else the vertex mean.
 */
export function labelPoint(polygon: readonly Vec2[]): Vec2 {
  const n = polygon.length;
  const mean: Vec2 = [polygon.reduce((s, [x]) => s + x, 0) / n, polygon.reduce((s, [, z]) => s + z, 0) / n];
  let a2 = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = polygon[i]!;
    const [x1, z1] = polygon[(i + 1) % n]!;
    const cross = x0 * z1 - x1 * z0;
    a2 += cross;
    cx += (x0 + x1) * cross;
    cz += (z0 + z1) * cross;
  }
  if (Math.abs(a2) < 1e-9 || polygonArea(polygon) <= 0) return mean;
  const centroid: Vec2 = [cx / (3 * a2), cz / (3 * a2)];
  if (pointInPolygon(centroid, polygon)) return centroid;
  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x0, z0] = polygon[i]!;
    const [x1, z1] = polygon[(i + 1) % n]!;
    if (z0 > centroid[1] !== z1 > centroid[1]) xs.push(x0 + ((centroid[1] - z0) / (z1 - z0)) * (x1 - x0));
  }
  xs.sort((p, q) => p - q);
  let best: Vec2 | null = null;
  let widest = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const width = xs[i + 1]! - xs[i]!;
    if (width > widest) {
      widest = width;
      best = [(xs[i]! + xs[i + 1]!) / 2, centroid[1]];
    }
  }
  return best ?? (pointInPolygon(mean, polygon) ? mean : polygon[0]!);
}
