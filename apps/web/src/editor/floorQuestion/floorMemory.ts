import { create } from 'zustand';
import { parseFloorMemory, parseKitchenMemory, serializeKitchenMemory, type FloorAnswerMemory, type KitchenAnswerMemory } from '@keyif/scene-engine';

/**
 * M9-9 (spec §6): the per-design memory of the floor question, `localStorage` `m9.floorq.<designId>.<area>`. It only records what the scene
 * cannot say (Parke answered on the CV2-19 default, a fallback-key answer, "Böyle kalsın", and for the kitchen "Salonla aynı"); the scene stays
 * the source of truth. A per-viewer convenience: another device asks again. Every read and write is guarded; without storage the memory lasts
 * until the page goes. A zustand mirror, so the review sheet and the floor tab re-render together.
 */
export type FloorArea = 'floor' | 'kitchen';
type Memory<A extends FloorArea> = A extends 'kitchen' ? KitchenAnswerMemory : FloorAnswerMemory;
const storageKey = (designId: string, area: FloorArea) => `m9.floorq.${designId}.${area}`;
/** The floor area never reads `same` (only the kitchen may follow the salon). */
const parse = (area: FloorArea, raw: string | null): KitchenAnswerMemory => (area === 'kitchen' ? parseKitchenMemory(raw) : parseFloorMemory(raw));

function read(designId: string, area: FloorArea): KitchenAnswerMemory {
  try {
    return parse(area, window.localStorage.getItem(storageKey(designId, area)));
  } catch {
    return null;
  }
}

interface FloorMemoryState {
  /** `<designId>.<area>` -> memory; `undefined` = not read yet. */
  entries: Record<string, KitchenAnswerMemory>;
  get: <A extends FloorArea>(designId: string, area: A) => Memory<A>;
  set: <A extends FloorArea>(designId: string, area: A, memory: Exclude<Memory<A>, null>) => void;
  /** Tests: forget the mirror (the next read goes to storage again). */
  reset: () => void;
}

export const useFloorMemory = create<FloorMemoryState>((set, get) => ({
  entries: {},
  get: <A extends FloorArea>(designId: string, area: A) => {
    const known = get().entries[`${designId}.${area}`];
    return (known === undefined ? read(designId, area) : known) as Memory<A>;
  },
  set: (designId, area, memory) => {
    try {
      window.localStorage.setItem(storageKey(designId, area), serializeKitchenMemory(memory as Exclude<KitchenAnswerMemory, null>));
    } catch {
      // No storage: the mirror below still holds it for this page.
    }
    set((s) => ({ entries: { ...s.entries, [`${designId}.${area}`]: memory } }));
  },
  reset: () => set({ entries: {} }),
}));

/** The memory of one area, re-rendering when it changes. */
export function useFloorAreaMemory<A extends FloorArea>(designId: string | null, area: A): Memory<A> {
  const entry = useFloorMemory((s) => (designId ? s.entries[`${designId}.${area}`] : null));
  if (!designId) return null as Memory<A>;
  return (entry === undefined ? read(designId, area) : entry) as Memory<A>;
}
