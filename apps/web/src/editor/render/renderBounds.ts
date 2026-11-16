import { Box3, type Mesh, type Object3D, Vector3 } from 'three';

/**
 * LV-8i-1b: world-space geometry of an object from its meshes' own bounding boxes: the 8 corners of every `geometry.boundingBox`
 * (computed when missing) carried through the mesh's `matrixWorld`. Unlike a world AABB of the group this keeps a rotated body tight
 * (a curtain on a 45 degree wall does not grow into the room). `scene.updateMatrixWorld(true)` must have run.
 */
export function worldCornerPoints(object: Object3D): Vector3[] {
  const points: Vector3[] = [];
  object.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    if (!box || box.isEmpty()) return;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) points.push(new Vector3(x, y, z).applyMatrix4(mesh.matrixWorld));
  });
  return points;
}

export const boxOfPoints = (points: readonly Vector3[]): Box3 => new Box3().setFromPoints(points as Vector3[]);

/** LV-8i: whether a point lies inside the polygon (x, z), even-odd rule. */
export function insidePolygon(x: number, z: number, polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i]!;
    const [xj, zj] = polygon[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
