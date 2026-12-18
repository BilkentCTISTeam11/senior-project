import { type MapCopy, readMap, texelAt } from '../three/mappedColour';
import {
  type Box3,
  type BufferGeometry,
  Color,
  type InstancedMesh,
  type Intersection,
  type Material,
  Matrix3,
  Matrix4,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
  Raycaster,
  type Texture,
  Vector2,
  Vector3,
} from 'three';
import { collectBakeReceivers, isEmissiveGlowMesh, isTransmissiveMesh } from '../bake/bakeReceivers';
import { KEY_SAMPLE_GLOSSY, KEY_SAMPLE_SHELL, type KeySampleGrid, type KeySamples, keyGridPixel } from './exposure';

/**
 * S7-07c Part B (architect S1 / S2 / S3 / S5): the night key rays, cast on the render hand-over scene after the tracer's
 * `build`. Pure three (no GPU, no BVH import: the tracer chunk injects three-mesh-bvh's `acceleratedRaycast` as `raycast`,
 * called per mesh on the per-geometry `MeshBVH` the path tracer built; no prototype is patched). Tested under jsdom with
 * three's own `Mesh.raycast`.
 *
 * - One ray per grid cell through the output pixel at its centre (`keyGridPixel`, row 0 = top), from the camera.
 * - First hit over every visible mesh, close to how the tracer sees the scene: furniture in front of a wall occludes it, a
 *   hidden shell surface (outer wall, cap) occludes but gives no sample, an invisible object is skipped (the tracer skips it
 *   too). Instanced meshes (storage fills: books, boxes) are cast per instance with three's own `InstancedMesh.raycast`, and
 *   skinned meshes with three's own skinned raycast, never through the injected BVH raycast (it ignores instance matrices and
 *   bones). Known differences from the tracer, kept as limits: alpha cutouts (`alphaTest`, a mapped alpha) and opacity-0
 *   surfaces still occlude here; vertex colours and `instanceColor` are not in the albedo; metalness 0.1–0.5 counts as diffuse.
 * - A first hit on glass, a shade or other transmissive surface, or on an emitter (lamp glow, LED diffuser), gives no sample.
 * - Kept: room-facing shell receivers (`collectBakeReceivers`, class `room`; flag `KEY_SAMPLE_SHELL`) and furniture receivers
 *   (no flag; the second fallback source). `KEY_SAMPLE_GLOSSY` marks metalness > 0.5, roughness < 0.25 or clearcoat > 0.5.
 * - Albedo: the material colour times the map at the hit UV, read from a downsampled copy (at most `KEY_MAP_SIZE`², texture
 *   transform, wrapping and flipY honoured, sRGB maps linearised). A map that cannot be read (compressed, half float, no 2D
 *   canvas, cross-origin) counts as white: the material colour alone.
 * - Weight: the world area the sample stands for, `t² · cos³α / max(|cos θ|, KEY_INCIDENCE_FLOOR)` (α off the view axis, θ the
 *   incidence); capped later against the median of the samples in use (`cappedKeyWeights`).
 */

export { KEY_MAP_SIZE } from '../three/mappedColour';
/** The incidence floor of the area weight: grazing samples do not dominate (S5). */
export const KEY_INCIDENCE_FLOOR = 0.2;

export type MeshRaycast = (mesh: Mesh, raycaster: Raycaster, out: Intersection[]) => void;

export interface KeySampleOptions {
  /** Raycasts one mesh (default: `mesh.raycast`). The tracer passes three-mesh-bvh's `acceleratedRaycast`. */
  raycast?: MeshRaycast;
}

type SurfaceMaterial = Material & {
  color?: Color;
  map?: Texture | null;
  metalness?: number;
  roughness?: number;
  clearcoat?: number;
};

const materialAt = (mesh: Mesh, hit: Intersection): SurfaceMaterial | undefined => {
  const material = mesh.material as Material | Material[];
  return (Array.isArray(material) ? material[hit.face?.materialIndex ?? 0] : material) as SurfaceMaterial | undefined;
};

export const isGlossyMaterial = (m: SurfaceMaterial | undefined): boolean =>
  !!m && ((m.metalness ?? 0) > 0.5 || (m.roughness ?? 1) < 0.25 || (m.clearcoat ?? 0) > 0.5);

const visibleChain = (object: Object3D): boolean => {
  for (let o: Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
};

/**
 * Casts the key rays (one per grid cell) from `camera` into `scene` and returns the kept first hits as typed arrays. Same scene,
 * camera and grid give identical arrays (deterministic order: rows top down, then columns).
 */
export function castKeySamples(scene: Object3D, camera: PerspectiveCamera, grid: KeySampleGrid, options: KeySampleOptions = {}): KeySamples {
  const raycast: MeshRaycast = options.raycast ?? ((mesh, raycaster, out) => mesh.raycast(raycaster, out));
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld();

  const receivers = collectBakeReceivers(scene);
  const shell = new Set<Object3D>(receivers.shellMeshes.filter((e) => e.lightmapClass === 'room').map((e) => e.mesh));
  const items = new Set<Object3D>(receivers.itemMeshes.map((e) => e.mesh));

  // Every visible mesh, with its world box, is a possible first hit (an occluder at least). The bounds are recomputed, never
  // trusted: a hand-over clone copies its source's box and sphere, which may be stale. Instanced meshes are bounded over their
  // instances (`InstancedMesh.computeBoundingBox`); skinned meshes get no box pre-test (bones move them off the bind pose).
  const meshes: { mesh: Mesh; box: Box3 | null; own: boolean }[] = [];
  scene.traverse((object) => {
    const mesh = object as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean; count?: number };
    if (!mesh.isMesh || !mesh.geometry || !visibleChain(mesh)) return;
    const geometry = mesh.geometry as BufferGeometry;
    if (!geometry.getAttribute('position')) return;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    if (mesh.isSkinnedMesh) {
      meshes.push({ mesh, box: null, own: true });
      return;
    }
    if (mesh.isInstancedMesh) {
      const instanced = mesh as unknown as InstancedMesh;
      if (!(instanced.count > 0)) return;
      instanced.computeBoundingBox();
      instanced.computeBoundingSphere();
      if (!instanced.boundingBox || instanced.boundingBox.isEmpty()) return;
      meshes.push({ mesh, box: instanced.boundingBox.clone().applyMatrix4(mesh.matrixWorld), own: true });
      return;
    }
    if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) return;
    meshes.push({ mesh, box: geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld), own: false });
  });

  const raycaster = new Raycaster();
  (raycaster as Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
  const forward = camera.getWorldDirection(new Vector3());
  const ndc = new Vector2();
  const entry = new Vector3();
  const normal = new Vector3();
  const normalMatrix = new Matrix3();
  const instanceMatrix = new Matrix4();
  const uvMatrix = new Matrix3();
  const albedo = new Color();
  const texel = new Color();
  const maps = new Map<Texture, MapCopy | null>();
  const found: Intersection[] = [];

  const pixel: number[] = [];
  const rgb: number[] = [];
  const weight: number[] = [];
  const flags: number[] = [];

  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const { x, y } = keyGridPixel(grid, col, row);
      ndc.set(((x + 0.5) / grid.width) * 2 - 1, 1 - ((y + 0.5) / grid.height) * 2);
      raycaster.setFromCamera(ndc, camera);
      raycaster.near = 0;
      let best: Intersection | null = null;
      let bestDistance = Infinity;
      for (const { mesh, box, own } of meshes) {
        // A box the ray misses, or enters beyond the nearest hit so far, cannot hold a nearer hit (from inside a box the
        // entry point is the exit: never skipped then).
        if (box) {
          const at = raycaster.ray.intersectBox(box, entry);
          if (!at) continue;
          if (!box.containsPoint(raycaster.ray.origin) && raycaster.ray.origin.distanceTo(at) > bestDistance) continue;
        }
        raycaster.far = bestDistance;
        found.length = 0;
        // Instanced and skinned meshes: three's own raycast (per instance / with the bones); the rest: the injected one.
        if (own) mesh.raycast(raycaster, found);
        else raycast(mesh, raycaster, found);
        for (const hit of found) {
          if (hit.distance < bestDistance && hit.object === mesh) {
            bestDistance = hit.distance;
            best = hit;
          }
        }
      }
      if (!best) continue;
      const mesh = best.object as Mesh;
      // Kept as a guard although `collectBakeReceivers` already leaves transmissive and emitting meshes out of both sets: it
      // states the rule at the hit, and keeps holding if the receiver rules ever change.
      if (isTransmissiveMesh(mesh) || isEmissiveGlowMesh(mesh)) continue;
      const isShell = shell.has(mesh);
      if (!isShell && !items.has(mesh)) continue; // a hidden shell surface or anything that is not a receiver: occludes only
      const material = materialAt(mesh, best);

      albedo.setRGB(1, 1, 1);
      if (material?.color) albedo.copy(material.color);
      const map = material?.map ?? null;
      const uv = map ? (map.channel === 1 ? best.uv1 : best.uv) : undefined;
      if (map && uv) {
        if (!maps.has(map)) maps.set(map, readMap(map));
        const copy = maps.get(map);
        if (copy) albedo.multiply(texelAt(map, copy, uv, uvMatrix, texel));
      }

      const direction = raycaster.ray.direction;
      const cosAlpha = Math.max(0, direction.dot(forward));
      let cosTheta = 1;
      if (best.face) {
        // An instance's face normal is in the instance's space: world = matrixWorld · instanceMatrix.
        const instanced = mesh as unknown as InstancedMesh & { isInstancedMesh?: boolean };
        if (instanced.isInstancedMesh && best.instanceId !== undefined) {
          instanced.getMatrixAt(best.instanceId, instanceMatrix);
          instanceMatrix.premultiply(mesh.matrixWorld);
        } else instanceMatrix.copy(mesh.matrixWorld);
        normal.copy(best.face.normal).applyMatrix3(normalMatrix.getNormalMatrix(instanceMatrix)).normalize();
        cosTheta = Math.abs(direction.dot(normal));
      }
      const w = (best.distance * best.distance * cosAlpha * cosAlpha * cosAlpha) / Math.max(cosTheta, KEY_INCIDENCE_FLOOR);

      pixel.push(y * grid.width + x);
      rgb.push(albedo.r, albedo.g, albedo.b);
      weight.push(w);
      flags.push((isShell ? KEY_SAMPLE_SHELL : 0) | (isGlossyMaterial(material) ? KEY_SAMPLE_GLOSSY : 0));
    }
  }

  return {
    count: pixel.length,
    rays: grid.rows * grid.cols,
    pixel: Uint32Array.from(pixel),
    albedo: Float32Array.from(rgb),
    weight: Float32Array.from(weight),
    flags: Uint8Array.from(flags),
  };
}
