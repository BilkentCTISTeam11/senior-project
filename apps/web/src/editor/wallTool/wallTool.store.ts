import { create } from 'zustand';
import type { WallFamily } from '../customDesignTypes';
import type { WallNotice } from '../designWalls/designWallActions';

/**
 * CV3-10-3: the UI state of the wall panel tool (Lambri, Duvar paneli). Like the wall editor's store it owns NO history and NO draft: every
 * edit is one scene commit (`wallToolActions`). It holds the card family, the zone the tool is on (null = the wall is still to be picked),
 * whether the wall picker is open again ("Duvarı değiştir") and the last refusal.
 */
interface State {
  family: WallFamily;
  zoneId: string | null;
  /** The wall picker is shown although the tool is on a zone (moving the treatment to another wall). */
  picking: boolean;
  notice: WallNotice;
  start: (family: WallFamily, zoneId?: string | null) => void;
  setZone: (zoneId: string | null) => void;
  setPicking: (picking: boolean) => void;
  setNotice: (notice: WallNotice) => void;
}

export const useWallTool = create<State>((set) => ({
  family: 'lambri',
  zoneId: null,
  picking: false,
  notice: null,
  start: (family, zoneId = null) => set({ family, zoneId, picking: false, notice: null }),
  setZone: (zoneId) => set({ zoneId, picking: false }),
  setPicking: (picking) => set({ picking, notice: null }),
  setNotice: (notice) => set({ notice }),
}));
