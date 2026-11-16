import { create } from 'zustand';

/**
 * LV-8k: the last wall-thickness change of the wall panel, so "Geri al" can put it back in one step. The room is not part of the editor's scene history
 * (a room edit is one `PATCH /rooms/:id`), so this is the room-level undo of the field: one entry, the value before the change (`null` = the default).
 */
interface State {
  last: { wallId: string; previous: number | null } | null;
  announce: string;
  remember: (wallId: string, previous: number | null) => void;
  forget: () => void;
  say: (text: string) => void;
}

export const useWallThicknessEdit = create<State>((set) => ({
  last: null,
  announce: '',
  remember: (wallId, previous) => set({ last: { wallId, previous } }),
  forget: () => set({ last: null }),
  say: (announce) => set({ announce }),
}));

export const resetWallThicknessEditForTests = (): void => useWallThicknessEdit.setState({ last: null, announce: '' });
