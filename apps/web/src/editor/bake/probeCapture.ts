import { Box3, Matrix4, type Mesh, type Object3D, type PerspectiveCamera, Vector3 } from 'three';
import type { ProbeObstacleBox } from '@keyif/scene-engine';
import { capturedIdOf, placedItemIdOf, renderTagOf } from '../render/renderTags';
import { displayExposed, NEUTRAL_WHITE_BALANCE, type EncodedLightmap, type WhiteBalanceGains } from './atlasRasterizer';
import {
  DEFAULT_PROBE_ENCODING,
  encodeProbeByte,
  flipEnvMapX,
  glCubeDirection,
  probeBlockSize,
  probeFaceOrigin,
  type ProbeLogEncoding,
  type Vec3,
} from './probeCodec';

/**
 * S7-07b part 2 (§8 B3, B5, S10): the bake side of the reflection probe, the parts that need no GPU.
 *
 * Capture: six 90° perspective views per time of day, one per cube face, rendered by the bake tracer (`setView`). Each view
 * is P × P and comes back from the tracer as linear RGBA32F with rows top down: the path tracer stores pixel row
 * `H − 1 − indexUV.y` (`three-gpu-pathtracer` `PathTracerMegaKernel` / `wavefront/LogicKernel`: "store the color rows top
 * down"), so readback row 0 is the top of the picture (screen +Y), as in the Render picture. The camera of face f is
 * oriented so that readback pixel (column i, row j) looks along `probeTexelDirection(f, i, j, P)` — the world direction
 * three samples at face f's texel (i, j) of a `CubeTexture` (`probeCodec.ts`: GL face table, then `flipEnvMap = −1`). The
 * readback therefore goes into the block unchanged: face texel (i, j) = readback (i, j). The atlas camera's own Y flip
 * (`BakeAtlasCamera`) is not involved: views use the tracer's default perspective ray generator.
 */

/** Orthonormal camera basis of one cube-face view (world directions). */
export interface ProbeFaceBasis {
  /** Where the camera looks (the face centre's world direction). */
  forward: Vec3;
  /** World direction of screen +X (readback column index grows). */
  right: Vec3;
  /** World direction of screen +Y (readback row 0 is the top). */
  up: Vec3;
}

/** A non-finite readback value (a tracer NaN or Inf) counts as black, as in `recoverIrradiance`. */
const finite = (v: number): number => (Number.isFinite(v) ? v : 0);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const worldOf = (face: number, s: number, t: number): Vec3 => flipEnvMapX(glCubeDirection(face, s, t));

/**
 * The view basis of face `face` (GL order +X, −X, +Y, −Y, +Z, −Z), derived from the same tables as the live decoder. The
 * world direction of texel (s, t) is linear in (sc, tc) = (2s − 1, 2t − 1): `forward + sc · ∂/∂sc + tc · ∂/∂tc`. A pinhole
 * camera with a 90° square frustum maps NDC (x, y) to `forward + x · right + y · up`; texel column i is NDC x = sc, and
 * texel row j (rows top down) is NDC y = −tc. So `right = ∂/∂sc` and `up = −∂/∂tc`.
 */
export function probeFaceBasis(face: number): ProbeFaceBasis {
  const forward = worldOf(face, 0.5, 0.5);
  const right = sub(worldOf(face, 1, 0.5), forward);
  const up = sub(worldOf(face, 0.5, 0), forward);
  return { forward, right, up };
}

/**
 * Points `camera` (a three `PerspectiveCamera`) at face `face` from `position`: a 90° square frustum whose screen axes are
 * `probeFaceBasis(face)`. Every basis is right-handed (right × up = −forward, the three camera frame), so it is a pure
 * rotation; the test checks it for all six faces.
 */
export function orientProbeFaceCamera(camera: PerspectiveCamera, face: number, position: readonly [number, number, number]): PerspectiveCamera {
  const { forward, right, up } = probeFaceBasis(face);
  const basis = new Matrix4().makeBasis(
    new Vector3(...right),
    new Vector3(...up),
    new Vector3(-forward[0], -forward[1], -forward[2]),
  );
  camera.position.set(position[0], position[1], position[2]);
  camera.quaternion.setFromRotationMatrix(basis);
  camera.fov = 90;
  camera.aspect = 1;
  camera.zoom = 1;
  camera.filmOffset = 0;
  camera.clearViewOffset();
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

/**
 * §8 B5: six face readbacks (linear RGBA32F radiance, P × P, rows top down) to the probe block's RGBA bytes (3P × 2P,
 * `probeCodec.ts` layout): per channel `encodeProbeByte(x)` with `x = gains ⊙ (k · L)` (`displayExposed`, the lightmap's
 * transform without its shoulder), A = 255, no sRGB. Non-finite readback values encode as 0. `rowsBottomUp` reads a readback whose row 0 is the bottom (unused by
 * the WebGPU tracer; kept so the mapping is explicit and tested).
 */
export function encodeProbeBlock(
  faces: readonly Float32Array[],
  face: number,
  k: number,
  gains: WhiteBalanceGains = NEUTRAL_WHITE_BALANCE,
  encoding: Pick<ProbeLogEncoding, 'c' | 'hp'> = DEFAULT_PROBE_ENCODING,
  rowsBottomUp = false,
): Uint8ClampedArray {
  if (faces.length !== 6) throw new RangeError(`probe needs 6 faces, got ${faces.length}`);
  const { width, height } = probeBlockSize(face);
  const block = new Uint8ClampedArray(width * height * 4);
  const x: [number, number, number] = [0, 0, 0];
  for (let f = 0; f < 6; f++) {
    const src = faces[f]!;
    if (src.length < face * face * 4) throw new RangeError(`probe face ${f} readback too small`);
    const origin = probeFaceOrigin(f, face);
    for (let j = 0; j < face; j++) {
      const row = rowsBottomUp ? face - 1 - j : j;
      for (let i = 0; i < face; i++) {
        const s = (row * face + i) * 4;
        displayExposed(finite(src[s]!), finite(src[s + 1]!), finite(src[s + 2]!), k, gains, x);
        const d = ((origin.y + j) * width + origin.x + i) * 4;
        block[d] = encodeProbeByte(x[0], encoding.c, encoding.hp);
        block[d + 1] = encodeProbeByte(x[1], encoding.c, encoding.hp);
        block[d + 2] = encodeProbeByte(x[2], encoding.c, encoding.hp);
        block[d + 3] = 255;
      }
    }
  }
  return block;
}

/**
 * §8 B4: copies the block into an encoded shell atlas at (x, y), AFTER `encodeLightmap` (so its 4 px dilation never
 * touches the block), and returns the bytes it replaced (writing them back the same way restores the no-probe atlas).
 * Throws, writing nothing, when the block does not lie inside the atlas.
 */
export function writeProbeBlock(atlas: EncodedLightmap, block: Uint8ClampedArray, x: number, y: number, face: number): Uint8ClampedArray {
  const { width, height } = probeBlockSize(face);
  if (block.length !== width * height * 4) throw new RangeError('probe block size mismatch');
  if (!(x >= 0 && y >= 0 && x + width <= atlas.width && y + height <= atlas.height)) throw new RangeError('probe block outside the atlas');
  const previous = new Uint8ClampedArray(block.length);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    const at = ((y + row) * atlas.width + x) * 4;
    previous.set(atlas.srgbRgba.subarray(at, at + rowBytes), row * rowBytes);
    atlas.srgbRgba.set(block.subarray(row * rowBytes, (row + 1) * rowBytes), at);
  }
  return previous;
}

/**
 * §8 S4: the world bounds of every placed item (`placed-item-<id>`) and captured object (`captured-group-<id>`) under
 * `root`, one box per item (emitters and glass included: a pendant shade blocks the probe as much as a wardrobe). Like
 * `collectBakeReceivers`, it skips `renderTag === 'exclude'` subtrees and invisible objects (unless tagged `keep`), so
 * editor helpers do not inflate the boxes. Each mesh adds its geometry bounds in world space.
 */
export function probeObstacleBoxes(root: Object3D): ProbeObstacleBox[] {
  const boxes: ProbeObstacleBox[] = [];
  root.updateMatrixWorld(true);
  const part = new Box3();
  const skipped = (obj: Object3D) => {
    const tag = renderTagOf(obj);
    return tag === 'exclude' || (!obj.visible && tag !== 'keep');
  };
  const addMeshes = (obj: Object3D, box: Box3) => {
    if (skipped(obj)) return;
    const mesh = obj as Mesh & { isInstancedMesh?: boolean; boundingBox?: Box3 | null; computeBoundingBox?: () => void };
    if (mesh.isMesh && mesh.geometry) {
      if (mesh.isInstancedMesh && mesh.computeBoundingBox) {
        mesh.computeBoundingBox();
        if (mesh.boundingBox) box.union(part.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld));
      } else {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) box.union(part.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld));
      }
    }
    for (const child of obj.children) addMeshes(child, box);
  };
  const visit = (obj: Object3D) => {
    if (skipped(obj)) return;
    if (placedItemIdOf(obj) !== undefined || capturedIdOf(obj) !== undefined) {
      const box = new Box3();
      addMeshes(obj, box);
      if (!box.isEmpty() && [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].every(Number.isFinite)) {
        boxes.push({ min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] });
      }
      return;
    }
    for (const child of obj.children) visit(child);
  };
  visit(root);
  return boxes;
}
