import type { Vec2 } from '@keyif/scene-schema';
import { footprintCorners, type Footprint } from './geometry';

export const SURFACE_OVERHANG = 0.02;
export const SURFACE_FLATNESS = 0.02;
export const SURFACE_BASE_TOLERANCE = 0.01;
export const SURFACE_NUMERIC_EPSILON = 1e-7;
const INTERSECTION_EPSILON = 1e-9;
const ROUNDING = 0.001;

export type SurfaceSupport =
  | { supported: true; topY: number; source: 'heightMap' | 'bounds' | 'seat-fraction'; range?: { min: number; max: number } }
  | { supported: false; reason: SurfaceFailureReason };

/**
 * Why a surface does not support a guest. The last seven (66-E) exist only for a guest with a drape (`drapeOf !== null`) on a soft
 * seat: `fold-fit` (not even the folded model fits), `fold-required` (the draped model does not fit but the folded one does),
 * `drape-undersize` (the cover is far smaller than the bed), `drape-host` (a drape guest on a host that is not a bed or cot) and,
 * returned by validation (E4) rather than by the support query, `drape-offset`, `drape-rotation` and `fold-invalid`.
 */
export type SurfaceFailureReason =
  | 'geometry' | 'footprint' | 'no-support' | 'hole' | 'uneven'
  | 'fold-fit' | 'fold-required' | 'drape-undersize' | 'drape-offset' | 'drape-rotation' | 'drape-host' | 'fold-invalid';

/** The seven reasons only a draped-bedding guest gets (`editor.surface.<reason>` notices); every other failure keeps its silent refusal. */
export const DRAPE_SURFACE_REASONS: ReadonlySet<SurfaceFailureReason> = new Set<SurfaceFailureReason>([
  'fold-fit', 'fold-required', 'drape-undersize', 'drape-offset', 'drape-rotation', 'drape-host', 'fold-invalid',
]);

/** Local guard for unknown support JSON. Invalid maps use bounds; valid nulls mean empty space. */
function supportMap(value: unknown, height: number) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const map = value as Record<string, unknown>;
  const { n, min, max } = map;
  if (
    typeof n !== 'number' ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > 64 ||
    !Array.isArray(min) ||
    !Array.isArray(max) ||
    min.length !== n * n ||
    max.length !== n * n
  )
    return null;
  for (let i = 0; i < n * n; i++) {
    const lo: unknown = min[i],
      hi: unknown = max[i];
    if (lo === null && hi === null) continue;
    if (
      typeof lo !== 'number' ||
      typeof hi !== 'number' ||
      !Number.isFinite(lo) ||
      !Number.isFinite(hi) ||
      lo > hi ||
      lo < -ROUNDING - SURFACE_NUMERIC_EPSILON ||
      hi < -SURFACE_NUMERIC_EPSILON ||
      hi > height + ROUNDING + SURFACE_NUMERIC_EPSILON
    )
      return null;
  }
  return { n, max: max as (number | null)[] };
}

function stablePolygon(points: readonly Vec2[]): boolean {
  if (points.some((p) => !p.every(Number.isFinite))) return false;
  const origin = points[0]!;
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!,
      b = points[(i + 1) % points.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!Number.isFinite(length) || length <= INTERSECTION_EPSILON) return false;
    area += (a[0] - origin[0]) * (b[1] - origin[1]) - (b[0] - origin[0]) * (a[1] - origin[1]);
  }
  return Number.isFinite(area) && Math.abs(area) > INTERSECTION_EPSILON ** 2;
}

/** SAT with explicit positive projection overlap, finite axes/projections and nondegenerate input. */
function positiveOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (!stablePolygon(a) || !stablePolygon(b)) return false;
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i]!,
        q = polygon[(i + 1) % polygon.length]!;
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const ax = -(q[1] - p[1]) / length,
        az = (q[0] - p[0]) / length;
      const pa = a.map(([x, z]) => x * ax + z * az),
        pb = b.map(([x, z]) => x * ax + z * az);
      if (![...pa, ...pb].every(Number.isFinite)) return false;
      const overlap =
        Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      if (!Number.isFinite(overlap) || overlap <= INTERSECTION_EPSILON) return false;
    }
  }
  return true;
}

/** Pure support query; footprints already use placedItemRotationY (including wall normals). */
export function surfaceSupport(
  host: Footprint,
  bottomY: number,
  height: number,
  heightMap: unknown,
  guest: Footprint,
): SurfaceSupport {
  const validFootprint = (f: Footprint) =>
    [f.cx, f.cz, f.width, f.depth, f.rotationY].every(Number.isFinite) &&
    f.width > 0 &&
    f.depth > 0;
  if (
    !validFootprint(host) ||
    !validFootprint(guest) ||
    !Number.isFinite(bottomY) ||
    !Number.isFinite(height) ||
    height <= 0
  )
    return { supported: false, reason: 'geometry' };
  const c = Math.cos(host.rotationY),
    s = Math.sin(host.rotationY);
  const world = footprintCorners(guest);
  // Check computed host world corners too: finite scalar inputs can still overflow/collapse.
  if (!stablePolygon(footprintCorners(host)) || !stablePolygon(world))
    return { supported: false, reason: 'geometry' };
  const local: Vec2[] = world.map(([x, z]) => {
    const dx = x - host.cx,
      dz = z - host.cz;
    return [dx * c - dz * s, dx * s + dz * c];
  });
  const rectangle = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ];
  const hw = host.width / 2,
    hd = host.depth / 2;
  const outline = rectangle(-hw, -hd, hw, hd);
  if (!stablePolygon(local)) return { supported: false, reason: 'geometry' };
  if (
    local.some(
      ([x, z]) =>
        Math.abs(x) > hw + SURFACE_OVERHANG + SURFACE_NUMERIC_EPSILON ||
        Math.abs(z) > hd + SURFACE_OVERHANG + SURFACE_NUMERIC_EPSILON,
    )
  )
    return { supported: false, reason: 'footprint' };
  if (!positiveOverlap(local, outline)) return { supported: false, reason: 'no-support' };
  const map = supportMap(heightMap, height);
  let top = height;
  if (map) {
    const covered: number[] = [];
    for (let row = 0; row < map.n; row++)
      for (let col = 0; col < map.n; col++) {
        const cell = rectangle(
          -hw + (col * host.width) / map.n,
          -hd + (row * host.depth) / map.n,
          -hw + ((col + 1) * host.width) / map.n,
          -hd + ((row + 1) * host.depth) / map.n,
        );
        if (!stablePolygon(cell)) return { supported: false, reason: 'geometry' };
        if (!positiveOverlap(local, cell)) continue;
        const max = map.max[row * map.n + col]!;
        if (max === null) return { supported: false, reason: 'hole' };
        covered.push(Math.max(0, max));
      }
    if (!covered.length) return { supported: false, reason: 'no-support' };
    top = Math.max(...covered);
    if (covered.some((value) => top - value > SURFACE_FLATNESS + SURFACE_NUMERIC_EPSILON))
      return { supported: false, reason: 'uneven' };
  }
  const topY = bottomY + top;
  return Number.isFinite(topY)
    ? { supported: true, topY, source: map ? 'heightMap' : 'bounds' }
    : { supported: false, reason: 'geometry' };
}
