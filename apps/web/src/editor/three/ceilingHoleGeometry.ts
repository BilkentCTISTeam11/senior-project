import {
  BufferGeometry,
  Float32BufferAttribute,
  ShapeUtils,
  Uint32BufferAttribute,
  Vector2,
} from 'three';
import type { CeilingHolePolygons } from '@keyif/scene-engine';

/**
 * CV2-04g §5.1: the web adapter of the pure hole feed (`ceilingHolePolygons`). three's `Shape`/`ShapeGeometry` live in the XY
 * plane and triangulate with earcut (`ShapeUtils.triangulateShape`, already inside three: no new dependency). The conventions:
 * - plane coordinates (x, z) become shape (X = x, Y = z); the triangulated positions are emitted as (x, planeY, z), so shape Y
 *   becomes world Z with no negation;
 * - that mapping flips the orientation seen from +Y, so every triangle is re-wound until its normal is -Y (the ceiling faces
 *   down, as `planeMesh(poly, y, false)` does);
 * - uv = (x, z) in metres, identical to `planeMesh`, so a paint or texture tiling does not shift.
 * The outline and inner openings come from the feed; the holes are the guests' circles. Zero holes gives the same area and
 * bounds as today's plane.
 */
export type CeilingHoleShape = Pick<CeilingHolePolygons, 'outline' | 'innerHoles'> & {
  holes: readonly { polygon: readonly (readonly [number, number])[] }[];
};

const toVectors = (ring: readonly (readonly [number, number])[]): Vector2[] =>
  ring.map(([x, z]) => new Vector2(x, z));

export function buildCeilingHoleGeometry(planeY: number, feed: CeilingHoleShape): BufferGeometry {
  const contour = toVectors(feed.outline);
  const holes = [...feed.innerHoles, ...feed.holes.map((h) => h.polygon)].map(toVectors);
  const faces = ShapeUtils.triangulateShape(contour, holes);
  // triangulateShape() drops a repeated closing vertex itself; our rings never repeat one, so the vertex order is the input order.
  const points = [contour, ...holes].flat();
  const positions = new Float32Array(points.length * 3);
  const normals = new Float32Array(points.length * 3);
  const uvs = new Float32Array(points.length * 2);
  points.forEach((p, i) => {
    positions.set([p.x, planeY, p.y], i * 3);
    normals.set([0, -1, 0], i * 3);
    uvs.set([p.x, p.y], i * 2);
  });
  const indices = new Uint32Array(faces.length * 3);
  faces.forEach(([a, b, c], i) => {
    const va = points[a!]!;
    const vb = points[b!]!;
    const vc = points[c!]!;
    // Counter-clockwise in (X, Y) = (x, z) is a -Y normal once Y becomes Z; flip the rest.
    const cross = (vb.x - va.x) * (vc.y - va.y) - (vb.y - va.y) * (vc.x - va.x);
    indices.set(cross > 0 ? [a!, b!, c!] : [a!, c!, b!], i * 3);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(new Uint32BufferAttribute(indices, 1));
  return geometry;
}

const planeGeometries = new WeakMap<object, BufferGeometry>();
/**
 * The geometry of one plane of the hole feed, built once per plane object: `selectCeilingHoles` keeps a plane's identity while
 * its content is unchanged, so a pointer move, an unrelated edit, cancel or undo reuses it. The caller disposes (GPU buffers
 * only; a disposed geometry uploads again when it is next drawn).
 */
export function ceilingPlaneGeometry(
  plane: CeilingHoleShape & { planeY: number },
  worldY: boolean,
): BufferGeometry {
  let geometry = planeGeometries.get(plane);
  if (!geometry) {
    geometry = buildCeilingHoleGeometry(worldY ? plane.planeY : 0, plane);
    planeGeometries.set(plane, geometry);
  }
  return geometry;
}
