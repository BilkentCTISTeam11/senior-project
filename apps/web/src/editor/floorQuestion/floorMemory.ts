import { create } from 'zustand';
import { parseFloorMemory, serializeFloorMemory, type FloorAnswerMemory } from '@keyif/scene-engine';

/**
 * M9-9 (spec §6): the per-design memory of the floor question, `localStorage` `m9.floorq.<designId>.<area>`. It only records what the scene
 * cannot say (Parke answered on the CV2-19 default, a fallback-key answer, "Böyle kalsın"); the scene stays the source of truth. A per-viewer
 * convenience: another device asks again. Every read and write is guarded; without storage the memory lasts until the page goes.
 * A zustand mirror, so the review sheet and the floor tab re-render together.
 */
export type FloorArea = 'floor';
const storageKey = (designId: string, area: FloorArea) => `m9.floorq.${designId}.${area}`;

function read(designId: string, area: FloorArea): FloorAnswerMemory {
  try {
    return parseFloorMemory(window.localStorage.getItem(storageKey(designId, area)));
  } catch {
    return null;
  }
}

interface FloorMemoryState {
  /** `<designId>.<area>` -> memory; `undefined` = not read yet. */
  entries: Record<string, FloorAnswerMemory>;
  get: (designId: string, area: FloorArea) => FloorAnswerMemory;
  set: (designId: string, area: FloorArea, memory: Exclude<FloorAnswerMemory, null>) => void;
  /** Tests: forget the mirror (the next read goes to storage again). */
  reset: () => void;
}

export const useFloorMemory = create<FloorMemoryState>((set, get) => ({
  entries: {},
  get: (designId, area) => {
    const id = `${designId}.${area}`;
    const known = get().entries[id];
    return known === undefined ? read(designId, area) : known;
  },
  set: (designId, area, memory) => {
    try {
      window.localStorage.setItem(storageKey(designId, area), serializeFloorMemory(memory));
    } catch {
      // No storage: the mirror below still holds it for this page.
    }
    set((s) => ({ entries: { ...s.entries, [`${designId}.${area}`]: memory } }));
  },
  reset: () => set({ entries: {} }),
}));

/** The memory of one area, re-rendering when it changes. */
export function useFloorAreaMemory(designId: string | null, area: FloorArea): FloorAnswerMemory {
  const entry = useFloorMemory((s) => (designId ? s.entries[`${designId}.${area}`] : null));
  if (!designId) return null;
  return entry === undefined ? read(designId, area) : entry;
}
