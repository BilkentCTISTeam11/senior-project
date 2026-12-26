import { electricalFace } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

/**
 * PRO-V2-12 §3: how many points stand on a wall that is longer or shorter in the next room. They keep their distance from its start, but products keep
 * their share of its length, so a socket and the cabinet beside it can have come apart. Points without a place are in the list of the panel.
 */
export function driftedPoints(now: { room: RoomDocument | null; scene: SceneDocument | null; electricalPlanEnabled: boolean }, next: RoomDocument): number {
  const { room, scene } = now;
  if (!now.electricalPlanEnabled || !room || !scene?.electrical) return 0;
  return scene.electrical.points.filter(({ on, along }) => {
    const before = electricalFace(room, scene, on)?.segment.length, after = electricalFace(next, scene, on)?.segment.length;
    return before !== undefined && after !== undefined && Math.abs(after - before) > 1e-3 && along <= after;
  }).length;
}
