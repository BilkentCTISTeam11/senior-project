import { create } from 'zustand';
import type { Vec2 } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { useDesignZoneEdit, type ZoneNotice } from '../designZones/designZones.store';
import type { Rect, StripHandle } from './wallFrame';

/**
 * LV-8f-2/3: the UI state of the wall editor ("Duvar"). Like the 8e zone store it owns NO history and NO draft: every edit is one scene `commit()`
 * (`designWallActions`). It holds the open wall, the selection (a wall zone, a joinery box or a new wall), the tool, the strip gesture and its
 * lightweight preview, and the last refusal. The snap toggle is the zone editor's (`useDesignZoneEdit.snapOn`, one setting for both).
 *
 * Re-render isolation: `drag` changes once per animation frame and is read ONLY by the strip's own preview.
 */
export type WallTool = 'select' | 'panel' | 'joinery' | 'newWall';
export type JoineryType = 'tv-unit' | 'wardrobe' | 'shelving' | 'bench' | 'custom';

export interface StripGesture {
  /** Unique per gesture: two drags are two undo steps. */
  key: string;
  zoneId: string;
  handle: StripHandle;
}

/** What the strip draws while a gesture runs: the candidate rectangle (a zone being dragged, or a new one being drawn). */
export interface StripDrag {
  rect: Rect;
  /** The label lines (cm from the named corner), already translated by the strip. */
  lines: string[];
}

interface State {
  /** The panel is open. */
  open: boolean;
  /** The wall the strip edits (`room.walls[i].id`); null = none picked yet. */
  wallId: string | null;
  selectedId: string | null;
  tool: WallTool;
  /** Joinery tool: the preset of the next box. */
  joineryType: JoineryType;
  /** New-wall tool: the first tapped point. */
  start: Vec2 | null;
  /** New-wall tool: thickness (m) and whether it hangs from the ceiling (m dropped, null = full height). */
  thickness: number;
  gestureCounter: number;
  gesture: StripGesture | null;
  drag: StripDrag | null;
  notice: ZoneNotice | null;
  announce: string;
}

interface Actions {
  openPanel: (wallId?: string | null) => void;
  close: () => void;
  selectWall: (wallId: string | null) => void;
  select: (id: string | null) => void;
  setTool: (tool: WallTool) => void;
  /** The drawing tool is done (an item was added): back to select, keeping the refusal text the creation may have raised. */
  finishCreate: () => void;
  setJoineryType: (type: JoineryType) => void;
  setStart: (p: Vec2 | null) => void;
  setThickness: (m: number) => void;
  beginGesture: (g: Omit<StripGesture, 'key'>) => StripGesture;
  setDrag: (drag: StripDrag | null) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  setNotice: (n: ZoneNotice | null) => void;
  setAnnounce: (text: string) => void;
}

/** One panel and one 3D handle editor at a time: the wall editor takes over from the zone editor and from the 8b list editor. */
function yieldToOthers(): void {
  const z = useDesignZoneEdit.getState();
  if (z.surface !== null) z.close();
  const a = useAreaEdit.getState();
  if (a.edit3d || a.selected !== null) useAreaEdit.setState({ edit3d: false, selected: null });
}

const IDLE = { selectedId: null, tool: 'select', start: null, gesture: null, drag: null, notice: null, announce: '' } as const satisfies Partial<State>;

export const useDesignWallEdit = create<State & Actions>((set, get) => ({
  open: false,
  wallId: null,
  ...IDLE,
  joineryType: 'tv-unit',
  thickness: 0.1,
  gestureCounter: 0,
  openPanel: (wallId = null) => {
    yieldToOthers();
    set((s) => ({ ...IDLE, open: true, wallId: wallId ?? s.wallId, joineryType: s.joineryType, thickness: s.thickness }));
  },
  close: () => set({ ...IDLE, open: false, wallId: null }),
  selectWall: (wallId) => set({ ...IDLE, wallId }),
  select: (selectedId) => set({ selectedId, notice: null }),
  // A tool switch drops the half-made shape; the selection stays.
  setTool: (tool) => set({ tool, start: null, drag: null, gesture: null, notice: null }),
  finishCreate: () => set({ tool: 'select', start: null, drag: null, gesture: null }),
  setJoineryType: (joineryType) => set({ joineryType }),
  setStart: (start) => set({ start }),
  setThickness: (thickness) => set({ thickness }),
  beginGesture: (g) => {
    const n = get().gestureCounter + 1;
    const gesture: StripGesture = { ...g, key: `wall-drag:${g.zoneId}:${n}` };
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
export function resetDesignWallEditForTests(): void {
  useDesignWallEdit.setState({ open: false, wallId: null, ...IDLE, joineryType: 'tv-unit', thickness: 0.1, gestureCounter: 0 });
}
