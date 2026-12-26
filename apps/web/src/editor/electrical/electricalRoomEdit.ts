import { electricalFace } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

/**
 * PRO-V2-12 §3: what the next room does to the points. `drifted`: how many stand on a room wall that is longer or shorter in it. They keep their distance
 * from its start, but products keep their share of its length, so a socket and the cabinet beside it can have come apart. With another number of
 * room walls products go to the nearest wall (`reprojectWallItems`), so nothing is said about a share then,
 * and they never follow an interior wall. `lost`: how many had a place and have none.
 */
export function pointsAfterRoomEdit(now: { room: RoomDocument | null; scene: SceneDocument | null; electricalPlanEnabled: boolean }, next: RoomDocument): { drifted: number; lost: number } {
  const { room, scene } = now, result = { drifted: 0, lost: 0 };
  if (!now.electricalPlanEnabled || !room || !scene?.electrical) return result;
  const sameWalls = room.floorPolygon.length === next.floorPolygon.length;
  for (const { on, along } of scene.electrical.points) {
    const before = electricalFace(room, scene, on)?.segment.length, after = electricalFace(next, scene, on)?.segment.length;
    if (before === undefined || along > before + 1e-6) continue;
    if (after === undefined || along > after + 1e-6) result.lost++;
    else if (Math.abs(after - before) > 1e-3 && sameWalls && 'wallId' in on) result.drifted++;
  }
  return result;
}
