/**
 * CV3-05a §6.4 (05a3): the screen direction of a run's `t`, so ◀ ▶ and ←/→ move a member the way it looks on screen.
 * The camera rig registers its camera here (the toolbar and the keyboard live outside the canvas).
 */
import { alongInterval, layoutRuns, type TemplateCatalog } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { Vector3, type Camera } from 'three';

let current: (() => Camera | null) | null = null;
export function registerKitchenCamera(get: () => Camera | null): () => void {
  current = get;
  return () => {
    if (current === get) current = null;
  };
}

/** +1 when increasing `t` of `runId` goes right on screen, −1 when it goes left (+1 without a camera). */
export function runScreenSign(room: RoomDocument, scene: SceneDocument, templates: TemplateCatalog, runId: string): 1 | -1 {
  const camera = current?.();
  const l = layoutRuns(room, scene, null, templates).runs.get(runId);
  if (!camera || !l?.frame) return 1;
  const f = l.frame;
  const point = (t: number) => {
    const [a] = alongInterval(f, t, t);
    return new Vector3(f.wall.start[0] + f.wall.dir[0] * a, 0.9, f.wall.start[1] + f.wall.dir[1] * a).project(camera);
  };
  const mid = Math.max(0, ...l.members.map((m) => m.t1)) / 2;
  return point(mid + 0.1).x - point(mid).x >= 0 ? 1 : -1;
}

/**
 * CV3-09 §7.4 (09i): `exposeZone` from the interior editor frames the module front. The editor asks, the rig (which owns the
 * camera, its flights and the limits) answers; with no rig mounted, or outside the orbit mode, nothing moves.
 */
export interface FrameRequest {
  /** World point to look at, metres. */
  target: [number, number, number];
  /** Horizontal unit direction from the target towards the camera (the front of the module), `[x, z]`. */
  normal: [number, number];
  /** The width in metres the view must hold. */
  span: number;
}
let framer: ((request: FrameRequest) => boolean) | null = null;
export function registerCameraFramer(fn: (request: FrameRequest) => boolean): () => void {
  framer = fn;
  return () => {
    if (framer === fn) framer = null;
  };
}
/** True when the camera was sent. */
export const frameCamera = (request: FrameRequest): boolean => framer?.(request) ?? false;

/** How far from the target a perspective camera of `fovDeg` (vertical) and `aspect` sits to hold `span` metres across, with a margin; kept within a room-sized range. */
export function frameDistance(span: number, fovDeg: number, aspect: number): number {
  const half = Math.tan((fovDeg * Math.PI) / 360);
  const d = (span * 0.5 * 1.25) / (half * Math.min(1, Math.max(aspect, 0.2)));
  return Math.min(Math.max(d, 1.2), 5);
}
