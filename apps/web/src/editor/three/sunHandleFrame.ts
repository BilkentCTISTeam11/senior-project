import { PerspectiveCamera, Vector3 } from 'three';
import { sunHandleRadius, sunVector } from '@keyif/scene-engine';

/** How much of the visible window (each half-extent) the framed points may use. */
const FRAME_MARGIN = 0.9;

/**
 * The part of the viewport the open panel leaves visible, as fractions of its width and height
 * from the top-left corner. Defaults to the whole viewport.
 */
export interface VisibleWindow {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Default camera pose while the lighting panel shows the draggable sun or moon. It frames the
 * room **and** every position the handle can take: the upper half of the handle's sphere
 * (`sunHandleRadius` round the room's centre at half its height, as `SunHandle` draws it). The
 * camera looks from the mode's usual direction, as close as fits the viewport's `aspect` (54-F).
 * The old fixed `span × 3.3` distance left a lot of empty space round both.
 */
export function sunHandleFrame(
  bounds: { cx: number; cz: number; minX?: number; minZ?: number; maxX: number; maxZ: number; span: number },
  ceilingHeight: number,
  mode: 'ORBIT' | 'DOLLHOUSE',
  aspect = 1.2,
  fov = 50,
  visible: VisibleWindow = { left: 0, right: 1, top: 0, bottom: 1 },
): { position: [number, number, number]; target: [number, number, number] } {
  const minX = bounds.minX ?? 2 * bounds.cx - bounds.maxX;
  const minZ = bounds.minZ ?? 2 * bounds.cz - bounds.maxZ;
  const radius = sunHandleRadius(Math.max(bounds.maxX - minX, bounds.maxZ - minZ));
  const centre = new Vector3(bounds.cx, ceilingHeight / 2, bounds.cz);
  // What must stay on screen: the room's corners and the handle's reachable hemisphere.
  const points: Vector3[] = [];
  for (const x of [minX, bounds.maxX])
    for (const y of [0, ceilingHeight])
      for (const z of [minZ, bounds.maxZ]) points.push(new Vector3(x, y, z));
  for (let elevation = 0; elevation <= 90; elevation += 5)
    for (let azimuth = 0; azimuth < 360; azimuth += 5)
      points.push(centre.clone().addScaledVector(new Vector3(...sunVector(azimuth, elevation)), radius));
  const target = new Vector3(bounds.cx, ceilingHeight / 2 + radius * 0.35, bounds.cz);
  const direction = (
    mode === 'DOLLHOUSE' ? new Vector3(0.6, 0.55, 0.6) : new Vector3(0.55, 0.35, 0.85)
  ).normalize();
  const camera = new PerspectiveCamera(fov, aspect, 0.05, 500);
  // The visible window in normalised device coordinates: its centre, and its half-extents.
  const centreX = visible.left + visible.right - 1;
  const centreY = 1 - (visible.top + visible.bottom);
  const halfX = (visible.right - visible.left) * FRAME_MARGIN;
  const halfY = (visible.bottom - visible.top) * FRAME_MARGIN;
  const tanY = Math.tan((fov * Math.PI) / 360);
  const tanX = tanY * aspect;
  // At `distance`, the camera looks along `direction` and is slid sideways and up so that what is
  // at the target's depth lands in the window's centre, not the viewport's.
  const place = (distance: number) => {
    camera.position.copy(target).addScaledVector(direction, distance);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const shift = right
      .multiplyScalar(-centreX * tanX * distance)
      .addScaledVector(up, -centreY * tanY * distance);
    camera.position.add(shift);
    camera.updateMatrixWorld();
    return shift;
  };
  const fits = (distance: number) => {
    place(distance);
    return points.every((p) => {
      const q = p.clone().project(camera);
      return q.z < 1 && Math.abs(q.x - centreX) <= halfX && Math.abs(q.y - centreY) <= halfY;
    });
  };
  // The smallest distance that fits; fitting only gets easier further away.
  let near = radius * 0.5;
  let far = radius * 40;
  for (let i = 0; i < 32; i++) {
    const mid = (near + far) / 2;
    if (fits(mid)) far = mid;
    else near = mid;
  }
  const shift = place(far);
  return {
    position: camera.position.toArray(),
    target: target.clone().add(shift).toArray(),
  };
}
