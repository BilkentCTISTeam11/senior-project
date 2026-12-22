import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MathUtils, PerspectiveCamera, Spherical, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { elevationCamera } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { CameraMode } from '../editor.store';
import { clampOrbitTarget, type CameraPose, overheadPose } from './cameraTransition';
import { type OrbitLimits, orbitModeLimits, restoreLimitsFor } from './orbitLimits';
import { topViewDistanceToFit } from './zoom';

/**
 * S1-01 §7 rig exactness: the CameraRig tests mock OrbitControls and cannot see its clamp. This one drives the REAL three-stdlib
 * `OrbitControls` (the copy drei uses; it is not a direct dependency of the web app, so it is resolved through drei) the way the rig
 * does: limits relaxed, the pose applied, the restore limits set, then the per-frame `update()` calls drei makes.
 */
interface Controls {
  target: Vector3;
  minDistance: number;
  maxDistance: number;
  minPolarAngle: number;
  maxPolarAngle: number;
  enableDamping: boolean;
  dampingFactor: number;
  update(): boolean;
  addEventListener(type: 'change', listener: () => void): void;
}
let OrbitControls: new (camera: PerspectiveCamera) => Controls;
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const drei = require.resolve('@react-three/drei');
  const stdlib = dirname(createRequire(drei).resolve('three-stdlib'));
  ({ OrbitControls } = (await import(/* @vite-ignore */ pathToFileURL(join(stdlib, 'controls/OrbitControls.js')).href)) as {
    OrbitControls: typeof OrbitControls;
  });
});

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const SPAN = 6;
const BOX = { minX: 0, maxX: 6, minZ: 0, maxZ: 4, ceilingHeight: 2.7 };

/** The rig's mode limits for `mode` at this aspect, with or without the lighting sheet open (its frame distance assumed inside 4.5 spans). */
const modeLimits = (mode: CameraMode, aspect: number, lighting = false): OrbitLimits =>
  orbitModeLimits({
    mode,
    span: SPAN,
    lightingDistance: lighting ? SPAN * 2 : null,
    top3dDistance: room.ceilingHeight + topViewDistanceToFit(SPAN, aspect),
    elevationMinDistance: elevationCamera(room, 0, aspect).minDistance,
  });

/** A pose at `distance` from `target`, `polarDeg` from straight down, `azimuthDeg` around +Y (OrbitControls' frame). */
const poseAt = (target: [number, number, number], distance: number, polarDeg: number, azimuthDeg = 35): CameraPose => {
  const offset = new Vector3().setFromSpherical(new Spherical(distance, MathUtils.degToRad(polarDeg), MathUtils.degToRad(azimuthDeg)));
  return { position: [target[0] + offset.x, target[1] + offset.y, target[2] + offset.z], target, fov: 50 };
};

/** The rig's restore: relaxed limits, `applyPose` (one update), then `limits` and `frames` damped updates. */
function settle(pose: CameraPose, limits: OrbitLimits, aspect: number, frames = 8) {
  const camera = new PerspectiveCamera(pose.fov, aspect);
  const controls = new OrbitControls(camera);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  // relaxControls(), widened for the pose
  controls.minDistance = Math.min(0.2, limits.minDistance);
  controls.maxDistance = Math.max(SPAN * 10, limits.maxDistance);
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI;
  camera.position.set(...pose.position);
  controls.target.set(...pose.target);
  controls.update();
  const rigTarget = controls.target.clone();
  controls.minDistance = limits.minDistance;
  controls.maxDistance = limits.maxDistance;
  controls.minPolarAngle = limits.minPolar;
  controls.maxPolarAngle = limits.maxPolar;
  let changes = 0;
  controls.addEventListener('change', () => {
    changes++;
  });
  for (let i = 0; i < frames; i++) {
    controls.update();
    // The rig's onChange pan clamp keeps the rig's own target reachable.
    clampOrbitTarget(controls.target, BOX, rigTarget);
  }
  return { camera, controls, changes };
}

function expectExact(pose: CameraPose, settled: ReturnType<typeof settle>) {
  settled.camera.position.toArray().forEach((v, i) => expect(v).toBeCloseTo(pose.position[i]!, 9));
  settled.controls.target.toArray().forEach((v, i) => expect(v).toBeCloseTo(pose.target[i]!, 9));
  expect(settled.camera.fov).toBe(pose.fov);
  // No change event: the rig would read one as a user move and drop the restore limits.
  expect(settled.changes).toBe(0);
}
const moved = (pose: CameraPose, settled: ReturnType<typeof settle>) =>
  new Vector3(...pose.position).distanceTo(settled.camera.position) > 1e-3;

describe('a restored pose stays exact under the real OrbitControls', () => {
  it.each([
    ['ORBIT at its maximum polar (88°)', 'ORBIT', 88],
    ['ORBIT at its minimum polar (10°)', 'ORBIT', 10],
    ['DOLLHOUSE at its maximum polar (60°)', 'DOLLHOUSE', 60],
    ['ELEVATION at the horizon (90°)', 'ELEVATION', 90],
  ] as const)('%s', (_label, mode, polar) => {
    const pose = poseAt([3, 0.945, 2], 5, polar);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, modeLimits(mode, 1.6)), 1.6));
  });

  it('a TOP_3D overhead pose (polar almost 0)', () => {
    const pose = overheadPose([3, 2], room.ceilingHeight + topViewDistanceToFit(SPAN, 1.6), 50);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, modeLimits('TOP_3D', 1.6)), 1.6));
  });

  it('a target panned to the edge of the pan clamp (and outside the room box) is kept', () => {
    const pose = poseAt([6.9, 0.2, -0.8], 4, 60);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, modeLimits('ORBIT', 1.6)), 1.6));
  });

  it('saved with the lighting sheet open (farther than the closed maximum), restored with it closed', () => {
    const open = modeLimits('ORBIT', 1.6, true);
    const closed = modeLimits('ORBIT', 1.6);
    const pose = poseAt([3, 0.945, 2], SPAN * 4, 70);
    expect(SPAN * 4).toBeGreaterThan(closed.maxDistance);
    expect(SPAN * 4).toBeLessThanOrEqual(open.maxDistance);
    // Negative control: the closed sheet's own limits pull the camera in.
    expect(moved(pose, settle(pose, closed, 1.6))).toBe(true);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, closed), 1.6));
  });

  it('TOP_3D saved on a narrow canvas (farther top fit), restored on a wide one', () => {
    const narrow = modeLimits('TOP_3D', 0.5);
    const wide = modeLimits('TOP_3D', 2);
    const pose = overheadPose([3, 2], narrow.maxDistance, 50);
    expect(narrow.maxDistance).toBeGreaterThan(wide.maxDistance);
    expect(moved(pose, settle(pose, wide, 2))).toBe(true);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, wide), 2));
  });

  it('ELEVATION saved at one aspect (its fitted fov) and restored at another', () => {
    const saved = elevationCamera(room, 1, 0.6);
    const pose: CameraPose = { position: saved.position, target: saved.target, fov: saved.fov };
    expect(elevationCamera(room, 1, 2.2).fov).not.toBe(saved.fov);
    expectExact(pose, settle(pose, restoreLimitsFor(pose, modeLimits('ELEVATION', 2.2)), 2.2));
  });

  it('restore limits only widen the mode limits', () => {
    const mode = modeLimits('DOLLHOUSE', 1.6);
    const pose = poseAt([3, 0.945, 2], 40, 80);
    const limits = restoreLimitsFor(pose, mode);
    expect(limits.minDistance).toBe(mode.minDistance);
    expect(limits.maxDistance).toBeGreaterThan(40);
    expect(limits.minPolar).toBe(mode.minPolar);
    expect(limits.maxPolar).toBeGreaterThan(MathUtils.degToRad(80));
    expect(restoreLimitsFor(poseAt([3, 1, 2], 5, 40), mode)).toEqual(mode);
  });
});
