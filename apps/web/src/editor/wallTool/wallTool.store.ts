import { create } from 'zustand';
import type { WallFamily } from '../customDesignTypes';
import type { WallNotice } from '../designWalls/designWallActions';

/**
 * CV3-10-3: the UI state of the wall panel tool (Lambri, Duvar paneli). Like the wall editor's store it owns NO history and NO draft: every
 * edit is one scene commit (`wallToolActions`). It holds the card family, the zone the tool is on (null = the wall is still to be picked),
 * whether the wall picker is open again ("Duvarı değiştir") and the last refusal.
 */
/** CV3-10-4: what a wall pick lays: one treatment of the family, or the "TV duvarı" composition. */
export type WallPreset = 'single' | 'tv';

interface State {
  family: WallFamily;
  preset: WallPreset;
  zoneId: string | null;
  /** The wall picker is shown although the tool is on a zone (moving the treatment to another wall). */
  picking: boolean;
  notice: WallNotice;
  start: (family: WallFamily, zoneId?: string | null, preset?: WallPreset) => void;
  setZone: (zoneId: string | null) => void;
  setPicking: (picking: boolean) => void;
  setNotice: (notice: WallNotice) => void;
  setPreset: (preset: WallPreset) => void;
  /** The recess the niche editor shows (null = none open). */
  recessId: string | null;
  setRecess: (recessId: string | null) => void;
}

export const useWallTool = create<State>((set) => ({
  family: 'lambri',
  preset: 'single',
  recessId: null,
  zoneId: null,
  picking: false,
  notice: null,
  start: (family, zoneId = null, preset: WallPreset = 'single') => set({ family, zoneId, preset, picking: false, notice: null, recessId: null }),
  setZone: (zoneId) => set({ zoneId, picking: false, recessId: null }),
  setPreset: (preset) => set({ preset, notice: null }),
  setRecess: (recessId) => set({ recessId }),
  setPicking: (picking) => set({ picking, notice: null }),
  setNotice: (notice) => set({ notice }),
}));
