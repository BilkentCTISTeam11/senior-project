import { pointInPolygon, pointInRegion, polygonArea, regionTriangles, type AreaRegion } from '@keyif/scene-engine';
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

/**
 * LV-8b: a plan label point for a ring (outline minus holes): the outline's label point when it belongs to the region, else the
 * centre of the region's largest triangle (always inside the area, never in a hole). Without holes it is `labelPoint(outline)`.
 */
export function regionLabelPoint(region: AreaRegion): Vec2 {
  const point = labelPoint(region.outline);
  if (region.holes.length === 0 || pointInRegion(point, region)) return point;
  let best: Vec2[] | null = null;
  let bestArea = -1;
  for (const t of regionTriangles(region)) {
    const a = polygonArea(t);
    if (a > bestArea) {
      bestArea = a;
      best = t;
    }
  }
  return best ? [(best[0]![0] + best[1]![0] + best[2]![0]) / 3, (best[0]![1] + best[1]![1] + best[2]![1]) / 3] : point;
}
