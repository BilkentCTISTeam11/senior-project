import { create } from 'zustand';

/**
 * LV-8a: the area a list row highlights in the plan. A tiny store of its own so `editor.store.ts` (a RoomPlan file) stays
 * untouched. `FloorPlanView` reads it (thicker stroke); the list sets it on a row tap and clears it when it unmounts.
 * A group row highlights every member, so it holds a list of ids.
 */
interface AreaHighlightState {
  ids: readonly string[];
  set: (ids: readonly string[]) => void;
  clear: () => void;
}

export const useAreaHighlight = create<AreaHighlightState>((set) => ({
  ids: [],
  set: (ids) => set({ ids }),
  clear: () => set((s) => (s.ids.length === 0 ? s : { ids: [] })),
}));
