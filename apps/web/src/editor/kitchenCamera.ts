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
