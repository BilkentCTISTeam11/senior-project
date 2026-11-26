/**
 * CV3-09 §7.2 (09h) — the storage tool's own state, a thin slice of the editor store: which preset is being set up, its draft (the
 * picked walls, height and look the ghost previews) and the run the sheet is editing. Nothing here is design content: every scene
 * write goes through the kitchen run-action channel (`createStorage`, `setStorageRun`, `insertModule`, `setLook`, ...).
 *
 * The tool shares the kitchen shell: its sheet is `sheet === 'kitchen'` with `storageTool` set (the member toolbar, the stacked pickers,
 * the camera and the ghost all follow that sheet), and leaving the sheet clears both (`openSheet`).
 */
import type { EditorState } from './editor.store';
import type { StorageDraft, StoragePresetKey } from './storage';

/** 09m1: the creation flow's steps: 1 Duvar, 2 Tür ve ölçü, 3 İç düzen, 4 Görünüm. */
export type StorageStep = 1 | 2 | 3 | 4;
export const STORAGE_STEPS: readonly StorageStep[] = [1, 2, 3, 4];

export interface StorageToolState {
  preset: StoragePresetKey;
  /** The creation flow's current step (1 while the tool is on an existing run). View state only: nothing here writes the scene. */
  step: StorageStep;
  /** The run the sheet edits once it exists (created by the tool or picked from the hub's list); null while setting up. */
  runId: string | null;
}

/** The zone the interior editor has selected (0-based bay and zone of the module `itemId`). */
export interface StorageSelection {
  itemId: string;
  bay: number;
  zone: number;
}

export interface StorageSlice {
  storageSelection: StorageSelection | null;
  setStorageSelection: (selection: StorageSelection | null) => void;
  storageTool: StorageToolState | null;
  storageDraft: StorageDraft | null;
  /** The hub's card / the catalogue's "Dolap tasarla": open the tool on a preset (set up a new run) or on an existing run. */
  openStorageTool: (preset: StoragePresetKey, runId?: string | null) => void;
  setStorageDraft: (draft: StorageDraft | null) => void;
  setStorageRunId: (runId: string | null) => void;
  /** 09m1: go to a creation step (the stepper's done steps and Geri / Devam). View state, so no read-only guard: it writes nothing. */
  setStorageStep: (step: StorageStep) => void;
}

type SetState = (partial: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)) => void;

export function createStorageSlice(set: SetState, get: () => EditorState): StorageSlice {
  return {
    storageTool: null,
    storageDraft: null,
    storageSelection: null,
    setStorageSelection: (storageSelection) => set({ storageSelection }),
    openStorageTool: (preset, runId = null) => {
      set({ storageTool: { preset, step: 1, runId }, storageDraft: runId ? null : { preset, picks: [] } });
      get().openSheet('kitchen');
    },
    // A new preset in the draft (the wardrobe type chips) is the tool's preset too.
    setStorageDraft: (storageDraft) =>
      set((s) => ({ storageDraft, ...(storageDraft && s.storageTool && s.storageTool.preset !== storageDraft.preset ? { storageTool: { ...s.storageTool, preset: storageDraft.preset } } : {}) })),
    setStorageRunId: (runId) => set((s) => (s.storageTool ? { storageTool: { ...s.storageTool, runId } } : {})),
    setStorageStep: (step) => set((s) => (s.storageTool ? { storageTool: { ...s.storageTool, step } } : {})),
  };
}
