import { create } from 'zustand';
import { useAreaEdit } from '../areaEdit.store';
import { useDesignZoneEdit, type ZoneNotice } from '../designZones/designZones.store';
import { useDesignWallEdit } from '../designWalls/designWalls.store';
import type { OpeningRectLike } from './openingGeometry';

/**
 * LV-8g-2: the UI state of the skylight editor ("Işıklık"). Like the 8e zone and 8f wall stores it owns NO history and NO draft: every edit is one scene
 * `commit()` (`designOpeningActions`, the layer commit of 8e). It holds the open panel, the selection, the tool, the gesture, the lightweight drag preview
 * with its LIVE refusal (the engine codes of the candidate), and the last refusal. The snap toggle is the zone editor's (`useDesignZoneEdit.snapOn`).
 *
 * Re-render isolation: `drag` changes once per animation frame and is read ONLY by the plan layer and the toolbar's refusal line.
 */
export type OpeningTool = 'select' | 'add';
export type OpeningHandle = { type: 'body' } | { type: 'corner'; index: number } | { type: 'rotate' };

export interface OpeningGesture {
  /** Unique per gesture: two drags are two undo steps. */
  key: string;
  id: string;
  handle: OpeningHandle;
}

/** What the plan draws while a gesture runs: the candidate rectangle, its engine verdict and the named-wall label lines (already translated). */
export interface OpeningDrag {
  rect: OpeningRectLike;
  /** The first BLOCK of the candidate (an engine `CEILING_OPENING_*` / layer code), or null when it can be committed. */
  refusal: ZoneNotice | null;
  lines: string[];
}

interface State {
  open: boolean;
  selectedId: string | null;
  tool: OpeningTool;
  gestureCounter: number;
  gesture: OpeningGesture | null;
  drag: OpeningDrag | null;
  notice: ZoneNotice | null;
  announce: string;
}

interface Actions {
  openPanel: () => void;
  close: () => void;
  select: (id: string | null) => void;
  setTool: (tool: OpeningTool) => void;
  beginGesture: (g: Omit<OpeningGesture, 'key'>) => OpeningGesture;
  setDrag: (drag: OpeningDrag | null) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  setNotice: (n: ZoneNotice | null) => void;
  setAnnounce: (text: string) => void;
}

/** One panel and one 3D handle editor at a time: the skylight editor takes over from the zone and wall editors and from the 8b list editor. */
function yieldToOthers(): void {
  const z = useDesignZoneEdit.getState();
  if (z.surface !== null) z.close();
  const w = useDesignWallEdit.getState();
  if (w.open) w.close();
  const a = useAreaEdit.getState();
  if (a.edit3d || a.selected !== null) useAreaEdit.setState({ edit3d: false, selected: null });
}

const IDLE = { selectedId: null, tool: 'select', gesture: null, drag: null, notice: null, announce: '' } as const satisfies Partial<State>;

export const useDesignOpeningEdit = create<State & Actions>((set, get) => ({
  open: false,
  ...IDLE,
  gestureCounter: 0,
  openPanel: () => {
    yieldToOthers();
    set({ ...IDLE, open: true });
  },
  close: () => set({ ...IDLE, open: false }),
  select: (selectedId) => set({ selectedId, notice: null }),
  // A tool switch drops the gesture; the selection stays.
  setTool: (tool) => set({ tool, drag: null, gesture: null, notice: null }),
  beginGesture: (g) => {
    const n = get().gestureCounter + 1;
    const gesture: OpeningGesture = { ...g, key: `opening-drag:${g.id}:${n}` };
    set({ gestureCounter: n, gesture, drag: null, notice: null });
    return gesture;
  },
  setDrag: (drag) => set({ drag }),
  endGesture: () => set({ gesture: null, drag: null }),
  cancelGesture: () => set((s) => (s.gesture || s.drag ? { gesture: null, drag: null } : s)),
  setNotice: (notice) => set({ notice }),
  setAnnounce: (announce) => set({ announce }),
}));

/** Tests only. */
export function resetDesignOpeningEditForTests(): void {
  useDesignOpeningEdit.setState({ open: false, ...IDLE, gestureCounter: 0 });
}
