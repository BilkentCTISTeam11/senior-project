import { useEffect, useMemo, useRef, useState } from 'react';
import { EMPTY_ROOM_STAIR_VIEW, roomPolygonKey, roomStairView, type RoomStairView } from '@keyif/scene-engine';
import { useHome, type HomeDetail } from '../rooms/homes.api';
import { useRoom } from './editor.api';
import { useEditorStore } from './editor.store';

/**
 * P3-6i: the home's stairs as seen from the room being edited (read-only; nothing of it reaches the design document).
 *
 * - Never blocks or breaks the editor: the home is fetched only once the editor has loaded, without retries; no home,
 *   a failed fetch or a throwing engine all mean `EMPTY_ROOM_STAIR_VIEW` (the same frozen object, compare by identity).
 * - The view is computed AFTER the first paint (a timer, cancelled on change) and memoised on the home's `updatedAt` plus
 *   the space id, so a refetch that changed nothing recomputes nothing.
 * - Stale-frame rule: the view is returned only while the polygon the HOME stores for this room equals the editor's live
 *   `floorPolygon` (rounded key, as the camera rig keys it); while a room edit is not yet in the home, no stairs and no cut.
 */
export function useEditorHomeStairs(): RoomStairView {
  const roomId = useEditorStore((s) => s.roomId);
  const livePolygon = useEditorStore((s) => s.room?.floorPolygon ?? null);
  const room = useRoom(roomId ?? undefined);
  const homeId = room.data?.homeId ?? undefined;
  const spaceId = room.data?.spaceId ?? undefined;
  const home = useHome(homeId, livePolygon !== null && Boolean(spaceId), { retry: false });
  const data: HomeDetail | undefined = home.isError ? undefined : home.data;

  const latest = useRef<HomeDetail | undefined>(data);
  useEffect(() => {
    latest.current = data;
  }, [data]);
  const [computed, setComputed] = useState<{ spaceId: string; view: RoomStairView }>({ spaceId: '', view: EMPTY_ROOM_STAIR_VIEW });
  const key = data && spaceId ? `${data.updatedAt}|${spaceId}` : '';
  useEffect(() => {
    if (!key || !spaceId) return;
    const timer = setTimeout(() => {
      let view = EMPTY_ROOM_STAIR_VIEW;
      try {
        if (latest.current) view = roomStairView(latest.current, spaceId);
      } catch {
        view = EMPTY_ROOM_STAIR_VIEW;
      }
      setComputed({ spaceId, view });
    }, 0);
    return () => clearTimeout(timer);
  }, [key, spaceId]);

  const liveKey = useMemo(() => (livePolygon ? roomPolygonKey(livePolygon) : null), [livePolygon]);
  // While a refetch recomputes, the previous view of the SAME space stays (no flicker); the stale-frame rule guards the rest.
  const view = key && computed.spaceId === spaceId ? computed.view : EMPTY_ROOM_STAIR_VIEW;
  return view !== EMPTY_ROOM_STAIR_VIEW && liveKey !== null && view.homePolygonKey === liveKey ? view : EMPTY_ROOM_STAIR_VIEW;
}
