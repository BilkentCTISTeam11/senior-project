import { findFreeOffsetOnWall, openingsOverlap, wallsOf } from '@keyif/scene-engine';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { RoomView } from '../rooms/rooms.api';
import { homeKey } from '../rooms/homes.api';
import { useEditorStore } from './editor.store';

/** Refresh saved truth while keeping a pending opening on its surviving wall. Returns cancellation. */
export async function refreshRoom(qc: QueryClient, roomId: string): Promise<boolean> {
  const result = await api<RoomView>(`/rooms/${roomId}`);
  qc.setQueryData(['room', roomId], result);
  // P3-6i: the room's home (stairs, stairwell) follows the saved room; the editor draws them only while the polygons agree.
  if (result.homeId) void qc.invalidateQueries({ queryKey: homeKey(result.homeId) });
  const store = useEditorStore.getState();
  const oldRoom = store.room;
  const draft = oldRoom?.openings.find((o) => o.id === store.draftOpeningId);
  let document = result.document;
  let cancelled = false;
  if (draft && oldRoom) {
    const polygon = document.floorPolygon;
    const oldPolygon = oldRoom.floorPolygon;
    // Match an unchanged wall even if a different wall was removed/reordered. A pure resize
    // keeps indices only when every wall retains its direction (the room has no stable wall ids).
    const oldWalls = wallsOf(oldPolygon);
    const newWalls = wallsOf(polygon);
    const exact = polygon.findIndex(
      (start, i) =>
        JSON.stringify([start, polygon[(i + 1) % polygon.length]]) ===
        JSON.stringify([
          oldPolygon[draft.wallIndex],
          oldPolygon[(draft.wallIndex + 1) % oldPolygon.length],
        ]),
    );
    const resize =
      oldWalls.length === newWalls.length &&
      oldWalls.every(
        (wall, i) =>
          Math.abs(wall.dir[0] - newWalls[i]!.dir[0]) < 1e-6 &&
          Math.abs(wall.dir[1] - newWalls[i]!.dir[1]) < 1e-6,
      );
    const index = exact >= 0 ? exact : resize ? draft.wallIndex : -1;
    const wall = newWalls[index];
    const siblings = document.openings.filter((opening) => opening.wallIndex === index);
    const fits = wall && draft.offset >= 0 && draft.offset + draft.width <= wall.length + 1e-6 &&
      findFreeOffsetOnWall(siblings, wall.length, draft.width, 0) !== null &&
      siblings.every((opening) => !openingsOverlap(opening, draft));
    if (fits) {
      document = { ...document, openings: [...document.openings, { ...draft, wallIndex: index }] };
    } else {
      store.cancelOpeningDraft();
      cancelled = true;
    }
  }
  store.setRoom(document);
  return cancelled;
}
