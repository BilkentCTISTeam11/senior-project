/**
 * CV3-09 §7.2 (09h) — the storage tool's own state, a thin slice of the editor store: which preset is being set up, its draft (the
 * picked walls, height and look the ghost previews) and the run the sheet is editing. Nothing here is design content: every scene
 * write goes through the kitchen run-action channel (`createStorage`, `setStorageRun`, `insertModule`, `setLook`, ...).
 *
 * The tool shares the kitchen shell: its sheet is `sheet === 'kitchen'` with `storageTool` set (the member toolbar, the stacked pickers,
 * the camera and the ghost all follow that sheet), and leaving the sheet clears both (`openSheet`).
 */
import type { EditorState } from './editor.store';
import { presetOfRun, type StorageDraft, type StoragePresetKey } from './storage';

/** 09m1: the creation flow's steps: 1 Duvar, 2 Tür ve ölçü, 3 İç düzen, 4 Görünüm. */
export type StorageStep = 1 | 2 | 3 | 4;
export const STORAGE_STEPS: readonly StorageStep[] = [1, 2, 3, 4];

/** 09m2: the wardrobe editor's tabs. */
export type StorageTab = 'interior' | 'look' | 'size';
export const STORAGE_TABS: readonly StorageTab[] = ['interior', 'look', 'size'];

export interface StorageToolState {
  preset: StoragePresetKey;
  /** The creation flow's current step (1 while the tool is on an existing run). View state only: nothing here writes the scene. */
  step: StorageStep;
  /** 09m2: the editor's tab (İç düzen is the default). View state only. The bölüm the editor is scoped to is the scene's selection (a member of the run), "Tümü" when none is. */
  tab: StorageTab;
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
  /** 09m2: switch the wardrobe editor's tab (view state). */
  setStorageTab: (tab: StorageTab) => void;
  /** 09m2: the member toolbar's "Ayarla" / Enter on a storage module: the wardrobe editor of its run, scoped to that bölüm, on İç düzen. */
  openStorageEditor: (itemId: string) => void;
}

type SetState = (partial: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)) => void;

export function createStorageSlice(set: SetState, get: () => EditorState): StorageSlice {
  return {
    storageTool: null,
    storageDraft: null,
    storageSelection: null,
    setStorageSelection: (storageSelection) => set({ storageSelection }),
    openStorageTool: (preset, runId = null) => {
      set({ storageTool: { preset, step: 1, tab: 'interior', runId }, storageDraft: runId ? null : { preset, picks: [] } });
      get().openSheet('kitchen');
    },
    // A new preset in the draft (the wardrobe type chips) is the tool's preset too.
    setStorageDraft: (storageDraft) =>
      set((s) => ({ storageDraft, ...(storageDraft && s.storageTool && s.storageTool.preset !== storageDraft.preset ? { storageTool: { ...s.storageTool, preset: storageDraft.preset } } : {}) })),
    setStorageRunId: (runId) => set((s) => (s.storageTool ? { storageTool: { ...s.storageTool, runId } } : {})),
    setStorageStep: (step) => set((s) => (s.storageTool ? { storageTool: { ...s.storageTool, step } } : {})),
    setStorageTab: (tab) => set((s) => (s.storageTool ? { storageTool: { ...s.storageTool, tab } } : {})),
    openStorageEditor: (itemId) => {
      const s = get();
      const item = s.scene?.items.find((i) => i.id === itemId && i.runId !== undefined && i.slot === undefined);
      if (!item?.runId || !s.scene?.kitchenRuns?.some((r) => r.id === item.runId)) return;
      if (s.storageTool?.runId !== item.runId) {
        const productIds = s.scene.items.filter((i) => i.runId === item.runId).map((i) => i.productId);
        get().openStorageTool(presetOfRun(productIds, s.storageCatalog.seedKeys) ?? s.storageTool?.preset ?? 'wardrobe-hinged', item.runId);
      }
      get().setStorageTab('interior');
      get().select(itemId);
    },
  };
}
