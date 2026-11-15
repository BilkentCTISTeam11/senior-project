import { useContext, useEffect, useMemo } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { wallProfileSignature, wallThicknessProfile, type WallThicknessProfile } from '@keyif/scene-engine';
import { homeRetry, useHome } from '../rooms/homes.api';
import { sharedWallsOf } from '../rooms/overviewHome';
import { useRoom } from './editor.api';
import { useEditorStore } from './editor.store';
import { useWallProfileStore } from './wallProfile.store';

/**
 * LV-8k-2: the open room's wall profile, built on the SAME home query and the SAME stale-frame rule as `useEditorHomeStairs` (`useHome(room.homeId, ...)`
 * with `homeRetry`, so the request is shared and a 403 or 5xx never retries into a storm).
 *
 * "No profile" (`null`, every reader behaves as in 8k-1) for: the public share view (no request at all), a standalone room, a failed or forbidden home
 * fetch, a space the home does not list, and a home that stores another polygon for the room than the editor shows (an unsaved outline edit: the engine
 * compares the polygons at 1e-4 m, the key `useEditorHomeStairs` uses). Typed thicknesses come from the live room, the neighbours from the home, so a
 * thickness PATCH refreshes the profile at once and a neighbour change at the next home refetch. `WallProfileSync` keeps the previous object in the store
 * while the content is equal (memos downstream do not rerun on a refetch that changed nothing).
 */
export function useEditorWallProfile(): WallThicknessProfile | null {
  const roomId = useEditorStore((s) => s.roomId);
  const live = useEditorStore((s) => s.room);
  const shared = useEditorStore((s) => s.publicCost !== null);
  const roomQuery = useRoom(shared ? undefined : (roomId ?? undefined));
  const homeId = shared ? undefined : (roomQuery.data?.homeId ?? undefined);
  const spaceId = shared ? undefined : (roomQuery.data?.spaceId ?? undefined);
  const home = useHome(homeId, live !== null && Boolean(spaceId), { retry: homeRetry });
  const data = home.isError ? undefined : home.data;
  return useMemo(() => {
    if (!data || !spaceId || !live) return null;
    return wallThicknessProfile({ spaceId, room: live, home: data, shared: sharedWallsOf(data) });
  }, [data, spaceId, live]);
}

/** Publishes the profile to `useWallProfileStore` (where non-React readers and the shell find it). Renders nothing, and nothing at all without a query client. */
export function WallProfileSync() {
  if (!useContext(QueryClientContext)) return null;
  return <WallProfileSyncInner />;
}

function WallProfileSyncInner() {
  const profile = useEditorWallProfile();
  useEffect(() => {
    const store = useWallProfileStore.getState();
    if (wallProfileSignature(store.profile) !== wallProfileSignature(profile)) store.setProfile(profile);
  }, [profile]);
  useEffect(() => () => useWallProfileStore.getState().setProfile(null), []);
  return null;
}
