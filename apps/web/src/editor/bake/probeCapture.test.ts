import { describe, expect, it } from 'vitest';
import { BoxGeometry, DataUtils, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, WebGPUCoordinateSystem } from 'three';
import { planReflectionProbe } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { BAKED_PROBE_PARS_GLSL } from '../three/bakedProbe';
import type { EncodedLightmap } from './atlasRasterizer';
import { encodeProbeBlock, orientProbeFaceCamera, probeFaceBasis, probeObstacleBoxes, writeProbeBlock } from './probeCapture';
import { PROBE_LOG_C, PROBE_LOG_HP, decodeProbeChannel, probeBlockSize, probeTexelDirection, type Vec3 } from './probeCodec';
import { decodeProbeFaces } from './probeDecode';
import megaKernelSource from 'three-gpu-pathtracer/src/webgpu/compute/PathTracerMegaKernel.js?raw';
import logicKernelSource from 'three-gpu-pathtracer/src/webgpu/compute/wavefront/LogicKernel.js?raw';
import materialKernelSource from 'three-gpu-pathtracer/src/webgpu/compute/wavefront/MaterialKernel.js?raw';
import pathTracerSource from 'three-gpu-pathtracer/src/webgpu/WebGPUPathTracer.js?raw';
import bvhFnsSource from 'three-mesh-bvh/src/webgpu/tsl/fns.js?raw';

const P = 16;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const LOG_STEP = Math.log2(1 + PROBE_LOG_HP / PROBE_LOG_C) / 255;
/** |log-domain error| of a decoded value against the true one (the codec's own error measure). */
const logError = (decoded: number, truth: number) => Math.abs(Math.log2(1 + decoded / PROBE_LOG_C) - Math.log2(1 + truth / PROBE_LOG_C));

/**
 * The bake tracer's primary ray for readback pixel (column i, row j), as the WebGPU path tracer makes it for a camera
 * without its own ray function (`WebGPUPathTracer.setCamera`, default handle): the kernel writes pixel `indexUV` into
 * output row `H − 1 − indexUV.y` (rows top down), `uv = (indexUV + ½) / size` (jitter mean), `ndc = 2·uv − 1`, and the
 * ray goes through `camera.matrixWorld · projectionMatrixInverse` in the WebGPU coordinate system.
 */
function tracerRay(camera: PerspectiveCamera, i: number, j: number, size: number): Vec3 {
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const indexY = size - 1 - j;
  const ndcX = ((i + 0.5) / size) * 2 - 1;
  const ndcY = ((indexY + 0.5) / size) * 2 - 1;
  const near = new Vector3(ndcX, ndcY, 0).unproject(camera);
  const far = new Vector3(ndcX, ndcY, 1).unproject(camera);
  return norm([far.x - near.x, far.y - near.y, far.z - near.z]);
}

describe('S7-07b capture orientation, GPU-free (§8 S10)', () => {
  it('the installed path tracer still makes rays and stores rows the way `tracerRay` models (upgrade tripwire)', () => {
    // Rows top down: both kernels (mega kernel and wavefront) store pixel indexUV at row H − 1 − indexUV.y.
    expect(megaKernelSource).toContain('let colorIndex = vec2u( indexUV.x, targetDimensions.y - 1u - indexUV.y );');
    expect(logicKernelSource).toContain('let colorIndex = vec2u( indexUV.x, textureDimensions( ${ params.outputTarget } ).y - 1u - indexUV.y );');
    // uv = (indexUV + jitter in [0, 1)) / size, in both kernels.
    for (const kernel of [megaKernelSource, materialKernelSource]) {
      expect(kernel).toContain('let uv = vec2f( indexUV ) / vec2f( targetDimensions );');
      expect(kernel).toContain('let jitteredUv = uv + ${ rand2 }( ${ RNG_INDEX_RAY_JITTER } ) / vec2f( targetDimensions );');
    }
    // The default camera: ndc = 2·uv − 1 through matrixWorld · projectionMatrixInverse in WebGPU clip space.
    expect(pathTracerSource).toContain('let ndc = uv * 2.0 - vec2f( 1.0 );');
    expect(pathTracerSource).toContain('camera.coordinateSystem = WebGPUCoordinateSystem;');
    expect(pathTracerSource).toContain('invViewProjectionMatrix.value.multiplyMatrices( camera.matrixWorld, camera.projectionMatrixInverse );');
    expect(pathTracerSource).toContain('*ray = ${ ndcToCameraRay }( ndc, ${ invViewProjectionMatrix } );');
    // ndcToCameraRay: from the near plane (z 0) to the far plane (z 1).
    expect(bvhFnsSource).toContain('homogeneous = inverseModelViewProjection * vec4f( ndc, 0.0, 1.0 );');
    expect(bvhFnsSource).toContain('homogeneous = inverseModelViewProjection * vec4f( ndc, 1.0, 1.0 );');
  });

  it('every face basis is orthonormal and right-handed (a pure rotation of the three camera frame)', () => {
    for (let f = 0; f < 6; f++) {
      const { forward, right, up } = probeFaceBasis(f);
      for (const v of [forward, right, up]) expect(Math.hypot(...v)).toBeCloseTo(1, 12);
      expect(dot(forward, right)).toBeCloseTo(0, 12);
      expect(dot(forward, up)).toBeCloseTo(0, 12);
      expect(dot(right, up)).toBeCloseTo(0, 12);
      // three's camera: local X = right, local Y = up, local Z = back, and X × Y = Z.
      const back = cross(right, up);
      for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(-forward[k]!, 12);
    }
  });

  it("the bake tracer's ray for readback pixel (i, j) of face f is part 1's probeTexelDirection(f, i, j)", () => {
    const camera = new PerspectiveCamera(60, 1.7, 0.01, 100);
    for (let f = 0; f < 6; f++) {
      orientProbeFaceCamera(camera, f, [1.2, 1.5, -0.4]);
      for (const [i, j] of [
        [0, 0],
        [P - 1, 0],
        [0, P - 1],
        [P - 1, P - 1],
        [3, 11],
        [12, 2],
        [7, 8],
      ] as const) {
        const ray = tracerRay(camera, i, j, P);
        const want = probeTexelDirection(f, i, j, P);
        for (let k = 0; k < 3; k++) expect(ray[k], `face ${f} texel (${i}, ${j}) axis ${k}`).toBeCloseTo(want[k]!, 9);
      }
    }
  });

  it('end to end: a synthetic room (a colour per world axis) through capture model → encoder → part 1 decoder lands on the right texels', () => {
    // Radiance seen along world direction d: red from +X, green from +Y, blue from −Z (a window on one wall), dim elsewhere.
    const radiance = (d: Vec3): Vec3 => [0.05 + 6 * Math.max(d[0], 0) ** 4, 0.05 + 6 * Math.max(d[1], 0) ** 4, 0.05 + 30 * Math.max(-d[2], 0) ** 4];
    const camera = new PerspectiveCamera();
    const faces: Float32Array[] = [];
    for (let f = 0; f < 6; f++) {
      orientProbeFaceCamera(camera, f, [0, 1.5, 0]);
      const readback = new Float32Array(P * P * 4);
      for (let j = 0; j < P; j++)
        for (let i = 0; i < P; i++) {
          const L = radiance(tracerRay(camera, i, j, P));
          readback.set([L[0], L[1], L[2], 1], (j * P + i) * 4);
        }
      faces.push(readback);
    }
    const block = encodeProbeBlock(faces, P, 1);
    const decoded = decodeProbeFaces(block, P, { c: PROBE_LOG_C, hp: PROBE_LOG_HP });
    for (let f = 0; f < 6; f++)
      for (let j = 0; j < P; j++)
        for (let i = 0; i < P; i++) {
          // What three samples at this texel of the CubeTexture: the world direction of part 1's mapping.
          const want = radiance(probeTexelDirection(f, i, j, P));
          for (let c = 0; c < 3; c++) {
            const got = DataUtils.fromHalfFloat(decoded[f]![(j * P + i) * 4 + c]!);
            expect(logError(got, want[c]!)).toBeLessThanOrEqual(LOG_STEP / 2 + 2e-3);
          }
        }
  });

  it('a readback stored bottom-up is flipped onto the same texels (rowsBottomUp)', () => {
    const faces = Array.from({ length: 6 }, (_, f) => {
      const a = new Float32Array(P * P * 4);
      for (let j = 0; j < P; j++) for (let i = 0; i < P; i++) a.set([0.1 * (f + 1), (j + 1) / P, (i + 1) / P, 1], (j * P + i) * 4);
      return a;
    });
    const flipped = faces.map((a) => {
      const b = new Float32Array(a.length);
      for (let j = 0; j < P; j++) b.set(a.subarray(j * P * 4, (j + 1) * P * 4), (P - 1 - j) * P * 4);
      return b;
    });
    expect(Array.from(encodeProbeBlock(flipped, P, 1, undefined, undefined, true))).toEqual(Array.from(encodeProbeBlock(faces, P, 1)));
  });
});

describe('S7-07b probe encoding (§8 B5)', () => {
  it('stores x = gains ⊙ (k · L) per channel in the log code, A = 255; the part 1 decoder returns it within half a log step', () => {
    const k = 0.0037;
    const gains = [0.92, 1.0, 1.21] as const;
    const values = [0, 1e-3, 0.4, 3, 40, 900, 5000, 20000];
    const faces = Array.from({ length: 6 }, (_, f) => {
      const a = new Float32Array(P * P * 4);
      for (let t = 0; t < P * P; t++) {
        const L = values[(t + f) % values.length]!;
        a.set([L, L * 0.5, L * 2, 1], t * 4);
      }
      return a;
    });
    const block = encodeProbeBlock(faces, P, k, gains);
    const { width } = probeBlockSize(P);
    for (let i = 3; i < block.length; i += 4) expect(block[i]).toBe(255);
    const decoded = decodeProbeFaces(block, P, { c: PROBE_LOG_C, hp: PROBE_LOG_HP });
    for (let f = 0; f < 6; f++)
      for (let t = 0; t < P * P; t++) {
        const L = values[(t + f) % values.length]!;
        const truth = [gains[0] * k * L, gains[1] * k * L * 0.5, gains[2] * k * L * 2].map((x) => Math.min(x, PROBE_LOG_HP));
        for (let c = 0; c < 3; c++) {
          const got = DataUtils.fromHalfFloat(decoded[f]![t * 4 + c]!);
          // Half-float storage adds ≈ 1e-3 relative on top of the byte step.
          expect(logError(got, truth[c]!)).toBeLessThanOrEqual(LOG_STEP / 2 + 2e-3);
        }
      }
    // The first texel is L = 0 → byte 0, and the 900 lux-ish texel is the log byte of its display value (no sRGB).
    expect(block[0]).toBe(0);
    expect(decodeProbeChannel(block[(0 * width + 5) * 4]! / 255)).toBeCloseTo(Math.min(PROBE_LOG_HP, gains[0] * k * 900), 0);
  });

  it('non-finite and negative radiance encode as 0; wrong inputs throw', () => {
    const faces = Array.from({ length: 6 }, () => new Float32Array(P * P * 4).fill(Number.NaN));
    faces[0]![0] = -5;
    faces[0]![1] = Number.POSITIVE_INFINITY;
    const block = encodeProbeBlock(faces, P, 1);
    expect(block[0]).toBe(0);
    expect(block[1]).toBe(0);
    expect(block[2]).toBe(0);
    expect(() => encodeProbeBlock(faces.slice(0, 5), P, 1)).toThrow(RangeError);
    expect(() => encodeProbeBlock([...faces.slice(0, 5), new Float32Array(4)], P, 1)).toThrow(RangeError);
  });

  it('writes the block at (x, y) of the encoded shell atlas and nowhere else; refuses a block outside it', () => {
    const atlas: EncodedLightmap = { srgbRgba: new Uint8ClampedArray(128 * 64 * 4).fill(7), width: 128, height: 64 };
    const { width, height } = probeBlockSize(P);
    const block = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < block.length; i++) block[i] = (i % 251) + 1;
    writeProbeBlock(atlas, block, 30, 10, P);
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 128; x++) {
        const inside = x >= 30 && x < 30 + width && y >= 10 && y < 10 + height;
        const at = (y * 128 + x) * 4;
        if (inside) expect(atlas.srgbRgba[at]).toBe(block[((y - 10) * width + (x - 30)) * 4]);
        else expect(atlas.srgbRgba[at]).toBe(7);
      }
    expect(() => writeProbeBlock(atlas, block, 128 - width + 1, 0, P)).toThrow(RangeError);
    expect(() => writeProbeBlock(atlas, block, 0, 64 - height + 1, P)).toThrow(RangeError);
    expect(() => writeProbeBlock(atlas, block.subarray(4), 0, 0, P)).toThrow(RangeError);
  });
});

describe('S7-07b probe box against the live shader (§8 S4)', () => {
  it("the shader's box frame is the one the bake fits: rotated room corners land on ±halfExtents", () => {
    // Pin the GLSL this test ports, so a shader change cannot silently break the agreement.
    expect(BAKED_PROBE_PARS_GLSL).toContain('return vec3( c * v.x + s * v.z, v.y, - s * v.x + c * v.z );');
    expect(BAKED_PROBE_PARS_GLSL).toContain('float c = cos( bakedProbeYaw );');
    expect(BAKED_PROBE_PARS_GLSL).toContain('float s = sin( bakedProbeYaw );');
    const toBox = (v: Vec3, c: number, s: number): Vec3 => [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
    const a = (25 * Math.PI) / 180;
    const room: Vec2[] = (
      [
        [0, 0],
        [5, 0],
        [5, 4],
        [0, 4],
      ] as Vec2[]
    ).map(([x, z]) => [x * Math.cos(a) - z * Math.sin(a) + 2, x * Math.sin(a) + z * Math.cos(a) - 1]);
    const probe = planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7 })!;
    const { center, halfExtents, yaw } = probe.box;
    expect(yaw).toBeCloseTo(a, 9);
    for (const [x, z] of room) {
      const local = toBox([x - center[0], 2.7 - center[1], z - center[2]], Math.cos(yaw), Math.sin(yaw));
      for (let k = 0; k < 3; k++) expect(Math.abs(local[k]!)).toBeCloseTo(halfExtents[k]!, 9);
    }
    // The capture point is inside the room box.
    const p = toBox([probe.position[0] - center[0], probe.position[1] - center[1], probe.position[2] - center[2]], Math.cos(yaw), Math.sin(yaw));
    for (let k = 0; k < 3; k++) expect(Math.abs(p[k]!)).toBeLessThan(halfExtents[k]!);
  });
});

describe('S7-07b probe obstacles', () => {
  it('one world box per placed item and captured object, descendants not counted twice, hidden and excluded parts skipped', () => {
    const scene = new Scene();
    const item = new Group();
    item.name = 'placed-item-a';
    item.position.set(1, 0, 2);
    const body = new Mesh(new BoxGeometry(1, 2, 0.5), new MeshStandardMaterial());
    body.position.y = 1;
    const inner = new Group();
    inner.name = 'placed-item-nested';
    inner.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial()));
    item.add(body, inner);
    const captured = new Group();
    captured.name = 'captured-group-c1';
    captured.add(new Mesh(new BoxGeometry(2, 1, 1), new MeshStandardMaterial()));
    const wall = new Mesh(new BoxGeometry(4, 2.7, 0.2), new MeshStandardMaterial());
    // Helpers that must not inflate the boxes: an invisible selection box, an excluded gizmo subtree.
    const hiddenHelper = new Mesh(new BoxGeometry(9, 9, 9), new MeshStandardMaterial());
    hiddenHelper.visible = false;
    const gizmo = new Group();
    gizmo.userData.render = 'exclude';
    gizmo.add(new Mesh(new BoxGeometry(7, 7, 7), new MeshStandardMaterial()));
    item.add(hiddenHelper, gizmo);
    // A hidden item and an excluded item are no obstacles at all.
    const hiddenItem = new Group();
    hiddenItem.name = 'placed-item-hidden';
    hiddenItem.visible = false;
    hiddenItem.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    const excludedItem = new Group();
    excludedItem.name = 'placed-item-excluded';
    excludedItem.userData.render = 'exclude';
    excludedItem.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    scene.add(item, captured, wall, hiddenItem, excludedItem);
    const boxes = probeObstacleBoxes(scene);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.min.map((v) => +v.toFixed(6))).toEqual([0.5, -0.05, 1.75]); // the nested 0.1 m box at the item origin reaches below the floor
    expect(boxes[0]!.max.map((v) => +v.toFixed(6))).toEqual([1.5, 2, 2.25]);
    expect(boxes[1]!.min.map((v) => +v.toFixed(6))).toEqual([-1, -0.5, -0.5]);
  });
});
