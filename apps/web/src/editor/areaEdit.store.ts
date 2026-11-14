import { create } from 'zustand';
import {
  canRedoEdit,
  canUndoEdit,
  commitEdit,
  newEditHistory,
  redoEdit,
  resetEditHistory,
  undoEdit,
  type AreaEditIssue,
  type DragPreview,
  type EditHistory,
  type Handle,
  type HandleLabels,
  type SnapKind,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { PlanRoom } from './areaEdit/areaEditDraft';
import type { AreaKind, ListDraft, ParsedLists } from './sheets/areaListDraft';

/**
 * LV-8b step 3 (spec §1.7): the store of the visual plan editor. It owns the list draft's history (the 8a rows ARE the draft,
 * so list, plan and save always agree) through the engine's history helpers, the selection, the gesture in progress and the
 * lightweight drag preview. `editor.store.ts` (RoomPlan) is not touched.
 *
 * Re-render isolation (spec §3): `drag` changes on every animation frame of a gesture and is read ONLY by `AreaDragPreview`;
 * `draftRoom` changes only when the draft changes (commit / release), so `FloorPlanView` does not re-render per pointer move.
 */
export const SNAP_STORAGE_KEY = 'keyif.areaEdit.snap';

export interface Selection {
  kind: AreaKind;
  id: string;
}

export interface ActiveGesture {
  /** Unique per gesture (`drag:<areaId>:<n>`): two drags of one zone are two undo steps. */
  key: string;
  kind: AreaKind;
  areaId: string;
  handle: Handle;
  /** LV-8e-3: the zone editor's 3D session also uses these transient fields; its gestures are tagged so the 8b layer never cancels them. */
  owner?: 'zones';
}

/** What `AreaDragPreview` draws; replaced once per animation frame. */
export interface DragView {
  ok: boolean;
  issues: AreaEditIssue[];
  point: Vec2;
  snapKind: SnapKind;
  angleDeg?: number;
  preview: DragPreview;
  labels: HandleLabels | null;
  /** Step line: "45 deg, 3,40 m" at the line midpoint. */
  chord: { lengthM: number; angleDeg: number } | null;
}

export interface Notice {
  code: string;
  message: string;
  areaId?: string;
}

/** "Basamak ekle": two touches (or one drag) define the line, then the side is picked. */
export interface AddStepState {
  kind: AreaKind;
  a: Vec2 | null;
  b: Vec2 | null;
  /** Set by tapping one of the two shaded pieces; the step is applied at once. */
  error: Notice | null;
}

interface State {
  /** The hook instance that installed the history (a stale unmount never clears a newer owner). */
  owner: symbol | null;
  history: EditHistory<ListDraft> | null;
  /** The room the draft describes (parsed rows); `null` = the plan editor is off (flag off, list mode off, tab closed). */
  draftRoom: PlanRoom | null;
  parsed: ParsedLists | null;
  /** "Düzenle" chip: handles and tap-to-select on the plan. On by default while the list is open. */
  editing: boolean;
  /** LV-8b step 4: the 3D "Düzenle" toggle (separate from the plan's `editing`; reset with the draft, off by default). */
  edit3d: boolean;
  /** LV-8b step 4: the 3D camera looks too flat for a horizontal handle plane (polar > 75 deg): handles dim, the toolbar says "Yukarıdan bak". */
  lowAngle3d: boolean;
  /** LV-8b step 2: the API accepts ceiling rings (`ceilingHolesEnabled`), so "Orta açıklık ekle" is offered for ceiling areas. */
  ceilingHoles: boolean;
  selected: Selection | null;
  vertex: { index: number; hole?: number } | null;
  snapOn: boolean;
  gestureCounter: number;
  gesture: ActiveGesture | null;
  drag: DragView | null;
  /** The last revert / refusal ("Şekil geçersiz olduğu için eski haline döndü"). */
  notice: Notice | null;
  /** Validation issues of the last kept edit (the zone is drawn red, the code text shows under the toolbar). */
  issues: { code: string; message: string; areaId?: string; otherAreaId?: string }[];
  addStep: AddStepState | null;
  /** The new name of a handle after a nudge / commit, for the live region. */
  announce: string;
  pendingAnnounce: { key: string; before: string } | null;
  /** A conversion that would drop a group / a FULL transition, waiting for the owner's "Devam". */
  pendingConvert: { areaId: string; kind: AreaKind; op: string; edge?: number; warnings: ('group' | 'full')[] } | null;
}

interface Actions {
  install: (owner: symbol, draft: ListDraft) => void;
  uninstall: (owner: symbol) => void;
  commit: (next: ListDraft | ((d: ListDraft) => ListDraft), coalesce?: string | null) => void;
  undo: () => void;
  redo: () => void;
  reset: (draft: ListDraft) => void;
  publish: (room: PlanRoom | null, parsed: ParsedLists | null) => void;
  setEditing: (on: boolean) => void;
  setEdit3d: (on: boolean) => void;
  setLowAngle3d: (on: boolean) => void;
  setCeilingHoles: (on: boolean) => void;
  select: (sel: Selection | null) => void;
  setVertex: (v: State['vertex']) => void;
  toggleSnap: () => void;
  beginGesture: (g: Omit<ActiveGesture, 'key'>) => ActiveGesture;
  setDrag: (drag: DragView | null) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  setNotice: (n: Notice | null) => void;
  setIssues: (issues: State['issues']) => void;
  setAddStep: (s: AddStepState | null) => void;
  setAnnounce: (text: string) => void;
  setPendingAnnounce: (p: State['pendingAnnounce']) => void;
  setPendingConvert: (p: State['pendingConvert']) => void;
}

const readSnap = (): boolean => {
  try {
    return window.localStorage.getItem(SNAP_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
};
const writeSnap = (on: boolean) => {
  try {
    window.localStorage.setItem(SNAP_STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* private window / blocked storage: the toggle still works for this session */
  }
};

const BLANK = {
  edit3d: false,
  lowAngle3d: false,
  history: null,
  draftRoom: null,
  parsed: null,
  selected: null,
  vertex: null,
  gesture: null,
  drag: null,
  notice: null,
  issues: [],
  addStep: null,
  announce: '',
  pendingAnnounce: null,
  pendingConvert: null,
} satisfies Partial<State>;

export const useAreaEdit = create<State & Actions>((set, get) => ({
  owner: null,
  ...BLANK,
  editing: true,
  ceilingHoles: false,
  snapOn: readSnap(),
  gestureCounter: 0,
  install: (owner, draft) => set({ ...BLANK, owner, history: newEditHistory(draft), editing: true }),
  uninstall: (owner) => {
    if (get().owner === owner) set({ ...BLANK, owner: null });
  },
  commit: (next, coalesce = null) =>
    set((s) => {
      if (!s.history) return s;
      const value = typeof next === 'function' ? next(s.history.draft) : next;
      const history = commitEdit(s.history, value, coalesce);
      return history === s.history ? s : { history, notice: null, issues: [], pendingConvert: null };
    }),
  undo: () => set((s) => (s.history ? { history: undoEdit(s.history), notice: null, issues: [], vertex: null } : s)),
  redo: () => set((s) => (s.history ? { history: redoEdit(s.history), notice: null, issues: [], vertex: null } : s)),
  reset: (draft) => set({ history: resetEditHistory(draft), notice: null, issues: [], vertex: null, drag: null, gesture: null, addStep: null, pendingConvert: null }),
  publish: (draftRoom, parsed) => set({ draftRoom, parsed }),
  setEditing: (editing) => set({ editing, ...(editing ? {} : { selected: null, vertex: null, drag: null, gesture: null, addStep: null, pendingConvert: null }) }),
  setEdit3d: (edit3d) => set({ edit3d, lowAngle3d: false, ...(edit3d ? {} : { drag: null, gesture: null }) }),
  setLowAngle3d: (lowAngle3d) => set((s) => (s.lowAngle3d === lowAngle3d ? s : { lowAngle3d })),
  select: (selected) => set({ selected, vertex: null, notice: null, pendingConvert: null, pendingAnnounce: null, announce: '' }),
  setCeilingHoles: (ceilingHoles) => set({ ceilingHoles }),
  setVertex: (vertex) => set({ vertex }),
  toggleSnap: () =>
    set((s) => {
      writeSnap(!s.snapOn);
      return { snapOn: !s.snapOn };
    }),
  beginGesture: (g) => {
    const n = get().gestureCounter + 1;
    const gesture: ActiveGesture = { ...g, key: `drag:${g.areaId}:${n}` };
    set({ gestureCounter: n, gesture, drag: null, notice: null });
    return gesture;
  },
  setDrag: (drag) => set({ drag }),
  endGesture: () => set({ gesture: null, drag: null }),
  // A second finger, Esc: back to where the gesture began, no history entry, no notice.
  cancelGesture: () => set((s) => (s.gesture || s.drag ? { gesture: null, drag: null } : s)),
  setNotice: (notice) => set({ notice }),
  setIssues: (issues) => set({ issues }),
  setAddStep: (addStep) => set({ addStep }),
  setAnnounce: (announce) => set({ announce }),
  setPendingAnnounce: (pendingAnnounce) => set({ pendingAnnounce }),
  setPendingConvert: (pendingConvert) => set({ pendingConvert }),
}));

export const selectCanUndo = (s: State): boolean => (s.history ? canUndoEdit(s.history) : false);
export const selectCanRedo = (s: State): boolean => (s.history ? canRedoEdit(s.history) : false);

/** Tests only. */
export function resetAreaEditForTests(): void {
  useAreaEdit.setState({ owner: null, ...BLANK, editing: true, gestureCounter: 0 });
}
