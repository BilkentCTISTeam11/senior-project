import { create } from 'zustand';

/**
 * LV-8a: the area a list row highlights in the plan. A tiny store of its own so `editor.store.ts` (a RoomPlan file) stays
 * untouched. `FloorPlanView` reads it (thicker stroke); the list sets it on a row tap and clears it when it unmounts.
 * A group row highlights every member, so it holds a list of ids.
 *
 * LV-8b: `selectedId` is the one zone the plan editor works on (its handles are drawn); `select` sets it together with the
 * highlight, so the list row and the plan always agree. `set` / `clear` keep their 8a meaning.
 */
interface AreaHighlightState {
  ids: readonly string[];
  selectedId: string | null;
  set: (ids: readonly string[]) => void;
  select: (id: string | null) => void;
  clear: () => void;
}

export const useAreaHighlight = create<AreaHighlightState>((set) => ({
  ids: [],
  selectedId: null,
  set: (ids) => set({ ids, selectedId: ids.length === 1 ? ids[0]! : null }),
  select: (id) => set({ ids: id === null ? [] : [id], selectedId: id }),
  clear: () => set((s) => (s.ids.length === 0 && s.selectedId === null ? s : { ids: [], selectedId: null })),
}));
