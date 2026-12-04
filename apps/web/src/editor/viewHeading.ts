/**
 * S1.2: the direction the user is looking at the room from, as the floor angle the layout engine uses for `PlacedItem.rotationY`
 * (forward = (sin θ, cos θ) in room x / z). It is sent with a chat placement / rearrange request so "move it to the left" can be
 * resolved against what the user sees. When there is no meaningful view direction nothing is returned and nothing is sent: the server
 * then reports a view-relative command as unsupported instead of guessing.
 *
 * - A 3D camera (orbit, top, dollhouse, elevation, walkthrough): the floor projection of its look direction. When it looks (nearly)
 *   straight down that projection vanishes, so the floor projection of the camera's own up vector (screen up = "away from me") is used;
 *   the two agree continuously on the way down.
 * - The 2D plan is a fixed north-up drawing (screen up is room -z, no rotation), so its heading is that screen-up direction (π).
 * - No camera registered (canvas not mounted, e.g. unit tests or a read-only embed): undefined.
 */
import { Quaternion, Vector3, type Camera } from 'three';
import { useEditorStore } from './editor.store';

let current: (() => Camera | null) | null = null;
/** The viewport's camera rig registers its live camera (the chat hook lives outside the canvas). */
export function registerViewCamera(get: () => Camera | null): () => void {
  current = get;
  return () => {
    if (current === get) current = null;
  };
}

/** Screen up of the north-up floor plan: room -z, i.e. forward (0, -1) = (sin π, cos π). */
export const PLAN_HEADING_RAD = Math.PI;
/** Below this horizontal share of the look vector (pitch beyond ~75° down) the camera's up vector decides the heading. */
const STEEP = 0.26;
/** Headings are rounded (≈0.06°) so a camera that has not really moved gives the same request body, hence the same key. */
const PRECISION = 1000;

export function cameraHeadingRad(camera: Camera): number | undefined {
  const look = camera.getWorldDirection(new Vector3());
  let x = look.x;
  let z = look.z;
  if (Math.hypot(x, z) < STEEP) {
    const up = new Vector3(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
    x = up.x;
    z = up.z;
  }
  if (!Number.isFinite(x) || !Number.isFinite(z) || Math.hypot(x, z) < 1e-3) return undefined;
  const heading = Math.round(Math.atan2(x, z) * PRECISION) / PRECISION;
  return Object.is(heading, -0) ? 0 : heading;
}

/** The heading to send now, or undefined when the view has no usable direction. */
export function currentViewHeadingRad(): number | undefined {
  if (useEditorStore.getState().cameraMode === 'FLOOR_PLAN') return PLAN_HEADING_RAD;
  const camera = current?.();
  return camera ? cameraHeadingRad(camera) : undefined;
}
