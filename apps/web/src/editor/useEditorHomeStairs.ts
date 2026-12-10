import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { EMPTY_ROOM_STAIR_VIEW, roomPolygonKey, roomStairView, type LightStair, type RoomStairView } from '@keyif/scene-engine';
import { homeRetry, useHome, type HomeDetail } from '../rooms/homes.api';
import { useRoom } from './editor.api';
import { useEditorStore } from './editor.store';
import { registerEditorHome } from './designWallOpenings/sharedWallIds';

/**
 * Module-level memory of the last computed view per home + space. The hook state used to be per component, so every 2D/3D
 * toggle (a new mount) recomputed and showed no stairs for a tick, and every room PATCH (which bumps the home's `updatedAt`)
 * produced a new view object and rebuilt every stair and cut geometry although nothing stair-related changed.
 *
 * An entry keeps the view with a structural signature of it; a recompute that yields an equal signature keeps the PREVIOUS
 * object (same identity), so memo and dispose effects downstream do not run. Bounded (least recently used goes first).
 */
const CACHE_MAX = 8;
const viewCache = new Map<string, { sig: string; view: RoomStairView }>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const cachedView = (cacheKey: string): RoomStairView | undefined => viewCache.get(cacheKey)?.view;

/** FNV-1a over the raw 32-bit words of a typed array (floats are hashed by their bits). */
function hashWords(h: number, words: Uint32Array): number {
  let x = h;
  for (let i = 0; i < words.length; i++) x = Math.imul(x ^ words[i]!, 16777619) >>> 0;
  return x;
}
function meshSignature(mesh: { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array }): string {
  const bits = (a: Float32Array) => new Uint32Array(a.buffer, a.byteOffset, a.length);
  let h = 2166136261;
  for (const a of [mesh.positions, mesh.normals, mesh.uvs]) h = hashWords(h, bits(a));
  h = hashWords(h, mesh.indices);
  return `${mesh.positions.length / 3}:${mesh.indices.length}:${h.toString(36)}`;
}
/** Rings, frame, plan lines and a vertex count plus checksum of every mesh: equal exactly when nothing drawn would differ. */
export function stairViewSignature(view: RoomStairView): string {
  return JSON.stringify([
    view.frame,
    view.floorRings,
    view.ceilingRings,
    view.homePolygonKey,
    view.planStairs,
    view.stairs.map((s) => [s.connectionId, s.role, meshSignature(s.mesh), s.meshUpper ? meshSignature(s.meshUpper) : null, s.light?.params, s.light?.autoWall]),
  ]);
}

/** Stores a freshly computed view; returns the object the callers should use (the previous one when structurally equal). */
function remember(cacheKey: string, view: RoomStairView): RoomStairView {
  const sig = view === EMPTY_ROOM_STAIR_VIEW ? '' : stairViewSignature(view);
  const previous = viewCache.get(cacheKey);
  viewCache.delete(cacheKey); // re-inserted last: the Map's order is the recency order
  if (previous && previous.sig === sig) {
    viewCache.set(cacheKey, previous);
    return previous.view;
  }
  viewCache.set(cacheKey, { sig, view });
  while (viewCache.size > CACHE_MAX) viewCache.delete(viewCache.keys().next().value as string);
  listeners.forEach((l) => l());
  return view;
}

function publishLightStairs(view: RoomStairView): void {
  const next: LightStair[] = view.stairs.flatMap((s) => (s.light ? [s.light] : []));
  const now = useEditorStore.getState().lightStairs;
  if (now?.length !== next.length || next.some((s, i) => s !== now[i])) useEditorStore.setState({ lightStairs: next });
}

/** Test seams: forget every remembered view; how many are kept. */
export function resetEditorHomeStairsCache(): void {
  viewCache.clear();
}
export const editorHomeStairsCacheSize = (): number => viewCache.size;

/**
 * P3-6i: the home's stairs as seen from the room being edited (read-only; nothing of it reaches the design document).
 *
 * - Never blocks or breaks the editor: the home is fetched only once the editor has loaded (one retry for network and 5xx
 *   errors, none for 401/403/404); no home, a failed fetch or a throwing engine all mean `EMPTY_ROOM_STAIR_VIEW` (the same
 *   frozen object, compare by identity).
 * - The public share view (read-only, carries the owner's room id, no session) does nothing: no request, no stairs.
 * - The view is computed AFTER the first paint (a timer, cancelled on change) and memoised on the home's `updatedAt` plus
 *   the space id; the module-level cache above serves a matching view synchronously on mount and keeps its identity while
 *   the recomputed view is structurally equal.
 * - Stale-frame rule: the view is returned only while the polygon the HOME stores for this room equals the editor's live
 *   `floorPolygon` (rounded key, as the camera rig keys it); while a room edit is not yet in the home, no stairs and no cut.
 */
export function useEditorHomeStairs(): RoomStairView {
  const roomId = useEditorStore((s) => s.roomId);
  const livePolygon = useEditorStore((s) => s.room?.floorPolygon ?? null);
  // `publicCost` is set only by the public share page (CostSheet reads it the same way): its visitor owns no room.
  const shared = useEditorStore((s) => s.publicCost !== null);
  const room = useRoom(shared ? undefined : (roomId ?? undefined));
  const homeId = shared ? undefined : (room.data?.homeId ?? undefined);
  const spaceId = shared ? undefined : (room.data?.spaceId ?? undefined);
  const home = useHome(homeId, livePolygon !== null && Boolean(spaceId), { retry: homeRetry });
  const data: HomeDetail | undefined = home.isError ? undefined : home.data;

  const latest = useRef<HomeDetail | undefined>(data);
  useEffect(() => {
    latest.current = data;
    // LV-8f-4: the shared walls of this home are computed on demand (`sharedWallIdsOf`), only when a designed wall opening is added.
    registerEditorHome(roomId, spaceId, data);
  }, [data, roomId, spaceId]);
  const cacheKey = homeId && spaceId ? `${homeId}|${spaceId}` : '';
  const key = data && spaceId ? `${data.updatedAt}|${spaceId}` : '';
  useEffect(() => {
    if (!key || !spaceId || !cacheKey) return;
    const timer = setTimeout(() => {
      let view = EMPTY_ROOM_STAIR_VIEW;
      try {
        if (latest.current) view = roomStairView(latest.current, spaceId);
      } catch {
        view = EMPTY_ROOM_STAIR_VIEW;
      }
      remember(cacheKey, view);
    }, 0);
    return () => clearTimeout(timer);
  }, [key, spaceId, cacheKey]);

  const liveKey = useMemo(() => (livePolygon ? roomPolygonKey(livePolygon) : null), [livePolygon]);
  // A remembered view serves at once (also on a fresh mount) while the home is not known to have failed; the recompute then
  // either keeps its identity or replaces it, and the stale-frame rule guards the rest.
  const remembered = useSyncExternalStore(
    subscribe,
    () => (cacheKey ? cachedView(cacheKey) : undefined),
    () => undefined,
  );
  const view = remembered && !home.isError ? remembered : EMPTY_ROOM_STAIR_VIEW;
  const shown = view !== EMPTY_ROOM_STAIR_VIEW && liveKey !== null && view.homePolygonKey === liveKey ? view : EMPTY_ROOM_STAIR_VIEW;
  // CV3-11 §4.7: the step lights (their card, price and count) read the same stairs from the store.
  // `load()` clears `lightStairs`, so a reload of the same room (same cached view) publishes again.
  const loadSeq = useEditorStore((s) => s.loadSeq);
  useEffect(() => publishLightStairs(shown), [shown, loadSeq]);
  return shown;
}
