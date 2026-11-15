import { useMemo } from 'react';
import { create } from 'zustand';
import { profileRoom, type WallThicknessProfile, type WallThicknessRoom } from '@keyif/scene-engine';

/**
 * LV-8k-2: the open room's wall-thickness PROFILE inside its home (which walls are shared with a neighbour), published by `WallProfileSync`
 * and read by the wall field, the wall panel, the shell and the save gate. `null` = no trustworthy home (standalone room, public share, failed or
 * forbidden fetch, unsaved outline edit): every reader then behaves exactly as in 8k-1. Not part of the scene history, never saved.
 */
interface State {
  profile: WallThicknessProfile | null;
  setProfile: (profile: WallThicknessProfile | null) => void;
}

export const useWallProfileStore = create<State>((set) => ({ profile: null, setProfile: (profile) => set({ profile }) }));

export const resetWallProfileForTests = (): void => useWallProfileStore.setState({ profile: null });

/** The room as the wall readers must see it under the current profile (the same object without one; READ-ONLY, never stored or saved). */
export const profiledRoomNow = <T extends WallThicknessRoom>(room: T): T => profileRoom(room, useWallProfileStore.getState().profile);

/** React form of `profiledRoomNow`; `null` in, `null` out. */
export function useProfiledRoom<T extends WallThicknessRoom>(room: T | null): T | null {
  const profile = useWallProfileStore((s) => s.profile);
  return useMemo(() => (room ? profileRoom(room, profile) : null), [room, profile]);
}
