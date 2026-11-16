import { create } from 'zustand';
import type { Handle } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { SNAP_STORAGE_KEY, useAreaEdit, type DragView } from '../areaEdit.store';

/**
 * LV-8e-3 (spec §1.1): the UI state of the zone editor. It owns NO history and NO draft: a zone edit is a scene `commit()` (one undo step in the
 * editor's own history), so this store holds only what the screen needs while an edit is being made: the open surface, the selection, the tool,
 * the points of a shape being drawn, the gesture and its lightweight preview, and the last refusal / re-level notice.
 *
 * Re-render isolation as in 8b: `drag` changes once per animation frame and is read ONLY by the preview component.
 */
export type ZoneSurface = 'FLOOR' | 'CEILING';
export type ZoneTool = 'select' | 'rect' | 'draw' | 'split';

export interface ZoneGesture {
  /** Unique per gesture: two drags are two undo steps. */
  key: string;
  zoneId: string;
  handle: Handle;
}

export interface ZoneNotice {
  /** A layer issue code (`editor.issues.<code>`) or one of this editor's own (`editor.design.errors.<code>`). */
  code: string;
  params?: Record<string, string | number>;
}

interface State {
  /** The surface whose zones the panel edits; null = the zone editor is closed. */
  surface: ZoneSurface | null;
  selectedId: string | null;
  tool: ZoneTool;
  /** Rect tool: the first corner; draw tool: the vertices so far. */
  points: Vec2[];
  /** Split tool: the line (a, then b); the sides are shown once both are set. */
  line: { a: Vec2; b: Vec2 | null } | null;
  vertex: { index: number; hole?: number } | null;
  snapOn: boolean;
  gestureCounter: number;
  gesture: ZoneGesture | null;
  drag: DragView | null;
  notice: ZoneNotice | null;
  /** "N eşya yeni seviyeye taşındı" of the last commit that moved floor items (and the ones left alone). */
  relevel: { count: number; skipped: number } | null;
  announce: string;
}

interface Actions {
  open: (surface: ZoneSurface) => void;
  close: () => void;
  setSurface: (surface: ZoneSurface) => void;
  select: (id: string | null) => void;
  setTool: (tool: ZoneTool) => void;
  setPoints: (points: Vec2[]) => void;
  setLine: (line: State['line']) => void;
  setVertex: (v: State['vertex']) => void;
  toggleSnap: () => void;
  beginGesture: (g: Omit<ZoneGesture, 'key'>) => ZoneGesture;
  setDrag: (drag: DragView | null) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  setNotice: (n: ZoneNotice | null) => void;
  setRelevel: (r: State['relevel']) => void;
  setAnnounce: (text: string) => void;
}

const readSnap = (): boolean => {
  try {
    return window.localStorage.getItem(SNAP_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
};

/** One 3D handle editor at a time: the zone editor takes over from the 8b list editor (its "Düzenle" off, its selection cleared). */
function yieldTo8b(): void {
  const a = useAreaEdit.getState();
  if (a.edit3d || a.selected !== null) useAreaEdit.setState({ edit3d: false, selected: null });
}

const IDLE = { selectedId: null, tool: 'select', points: [], line: null, vertex: null, gesture: null, drag: null, notice: null, relevel: null, announce: '' } as const satisfies Partial<State>;

export const useDesignZoneEdit = create<State & Actions>((set, get) => ({
  surface: null,
  ...IDLE,
  snapOn: readSnap(),
  gestureCounter: 0,
  open: (surface) => {
    yieldTo8b();
    set({ ...IDLE, surface });
  },
  close: () => set({ ...IDLE, surface: null }),
  setSurface: (surface) => set((s) => (s.surface === surface ? s : { ...IDLE, surface })),
  select: (selectedId) => {
    if (selectedId !== null) yieldTo8b();
    set({ selectedId, vertex: null, notice: null });
  },
  // A tool switch drops the half-drawn shape and the line; the selection stays (a split of the selected zone needs it).
  setTool: (tool) => set({ tool, points: [], line: null, vertex: null, drag: null, gesture: null, notice: null }),
  setPoints: (points) => set({ points }),
  setLine: (line) => set({ line }),
  setVertex: (vertex) => set({ vertex }),
  toggleSnap: () =>
    set((s) => {
      try {
        window.localStorage.setItem(SNAP_STORAGE_KEY, s.snapOn ? '0' : '1');
      } catch {
        /* blocked storage: the toggle still works for this session */
      }
      return { snapOn: !s.snapOn };
    }),
  beginGesture: (g) => {
    const n = get().gestureCounter + 1;
    const gesture: ZoneGesture = { ...g, key: `zone-drag:${g.zoneId}:${n}` };
    set({ gestureCounter: n, gesture, drag: null, notice: null });
    return gesture;
  },
  setDrag: (drag) => set({ drag }),
  endGesture: () => set({ gesture: null, drag: null }),
  cancelGesture: () => set((s) => (s.gesture || s.drag ? { gesture: null, drag: null } : s)),
  setNotice: (notice) => set({ notice }),
  setRelevel: (relevel) => set({ relevel }),
  setAnnounce: (announce) => set({ announce }),
}));

/** Tests only. */
export function resetDesignZoneEditForTests(): void {
  useDesignZoneEdit.setState({ surface: null, ...IDLE, gestureCounter: 0 });
}
