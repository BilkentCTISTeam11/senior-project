import type { QueryClient } from '@tanstack/react-query';
import type { SceneDocument } from '@keyif/scene-schema';
import { create } from 'zustand';
import { useEditorStore, validateEditorScene } from '../editor.store';
import {
  approveAlternative, altErrorKey, createAlternatives, rejectAlternatives, undoAlternative, type AltErrorKey,
} from './alternatives.api';
import { MAX_ALTERNATIVES, type AltDesign, type AltPreset, type AltProfile, type AltView } from './alternatives.types';

/**
 * S4.5 Phase C (dev only). One proposal at a time. The preview is `editor.aiPreview` (never saved, never in undo history, never dirty).
 * A server apply REPLACES the editor scene and version with the exact server design (no local merge). The editor's own undo/redo history is
 * RESET at that point (its entries describe a different base); the way back is the server Undo of this panel (one step) or a new edit.
 */
export type AltPhase = 'idle' | 'loading' | 'ready' | 'none' | 'applied' | 'undone';
export interface AltReceipt { proposalId: string; candidateId: string; savedVersion: number; sceneDigest: string }
interface AltState {
  preset: AltPreset; profile: AltProfile | ''; phase: AltPhase; busy: boolean; view: AltView | null;
  /** The editor scene the proposal was generated from (the reference for "moved items"). */
  base: SceneDocument | null; selected: number | null; error: AltErrorKey | null; receipt: AltReceipt | null; appliedVersion: number | null; designId: string | null;
  setPreset: (p: AltPreset) => void; setProfile: (p: AltProfile | '') => void;
  generate: (designId: string) => Promise<void>; select: (index: number) => void; clearPreview: () => void;
  approve: (qc?: QueryClient) => Promise<void>; reject: () => Promise<void>; undo: (qc?: QueryClient) => Promise<void>; reset: () => void;
}
const editor = () => useEditorStore.getState();
const initial = { phase: 'idle' as AltPhase, busy: false, view: null, base: null, selected: null, error: null, receipt: null, appliedVersion: null, designId: null };
let unsubscribe: (() => void) | null = null;
const stopWatching = () => { unsubscribe?.(); unsubscribe = null; };

/** The exact candidate scene as the preview, validated like the AI review does (so the base scene's issue markers do not draw over it). */
function showPreview(scene: SceneDocument): void {
  const { room, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline } = editor();
  const validation = room ? validateEditorScene(room, scene, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline) : null;
  editor().setAiPreview(scene, validation);
}

/** Replaces scene + version with the server design: clean (not dirty, so no autosave), history reset, preview gone; the React Query cache follows like a save does. */
export function adoptServerDesign(design: AltDesign, qc?: QueryClient): void {
  useEditorStore.setState({ scene: design.scene, past: [], future: [], dirty: false, lastChangeAt: null, aiPreview: null, aiPreviewValidation: null, selectedId: null });
  editor().markSaved(design.version, design.scene);
  qc?.setQueryData<Record<string, unknown> | undefined>(['design', design.id], (previous) => ({ ...previous, version: design.version, scene: design.scene }));
}

export const useAlternativesStore = create<AltState>()((set, get) => {
  const fail = (error: unknown) => set({ busy: false, error: altErrorKey(error) });
  return {
    preset: 'free', profile: '', ...initial,
    setPreset: (preset) => set({ preset }),
    setProfile: (profile) => set({ profile }),
    clearPreview: () => { if (editor().aiPreview) editor().setAiPreview(null, null); },
    reset: () => { stopWatching(); get().clearPreview(); set({ ...initial }); },
    generate: async (designId) => {
      const { preset, profile, busy } = get();
      const ed = editor();
      if (busy || !ed.scene || ed.dirty || ed.designId !== designId) { if (ed.dirty) set({ error: 'DIRTY' }); return; }
      stopWatching(); get().clearPreview();
      set({ ...initial, phase: 'loading', busy: true, designId });
      const base = ed.scene;
      try {
        const view = await createAlternatives(designId, { preset, ...(profile ? { profile } : {}) });
        if (editor().designId !== designId || editor().scene !== base) { set({ ...initial }); return; }
        const alternatives = view.alternatives.slice(0, MAX_ALTERNATIVES);
        const next: AltView = { ...view, alternatives };
        set({ view: next, base, busy: false, phase: view.proposalId && alternatives.length ? 'ready' : 'none', selected: null, error: null });
        // any change of the editor scene after this point makes the card stale locally: the preview goes and Approve is off
        unsubscribe = useEditorStore.subscribe((state) => {
          if (get().phase === 'ready' && (state.scene !== base || state.designId !== designId)) {
            get().clearPreview(); stopWatching(); set({ phase: 'idle', selected: null, view: null, error: 'ALT_STALE' });
          }
        });
        if (alternatives.length) get().select(0);
      } catch (error) { set({ ...initial, phase: 'idle', error: altErrorKey(error) }); }
    },
    select: (index) => {
      const alt = get().view?.alternatives[index];
      if (!alt || get().phase !== 'ready') return;
      set({ selected: index });
      showPreview(alt.scene);
    },
    approve: async (qc) => {
      const { view, selected, busy, designId } = get();
      const alt = selected === null ? undefined : view?.alternatives[selected];
      if (busy || !view?.proposalId || !alt || !alt.applicable || alt.hard.status !== 'pass' || !designId) return;
      set({ busy: true, error: null });
      try {
        const result = await approveAlternative(designId, view.proposalId, alt.candidateId);
        stopWatching();
        adoptServerDesign(result.design, qc);
        set({ busy: false, phase: 'applied', receipt: result.receipt, appliedVersion: result.design.version, selected: null, base: result.design.scene });
      } catch (error) { fail(error); }
    },
    reject: async () => {
      const { view, busy, designId } = get();
      if (busy || !view?.proposalId || !designId) return;
      set({ busy: true, error: null });
      try {
        await rejectAlternatives(designId, view.proposalId);
        stopWatching(); get().clearPreview();
        set({ ...initial, designId, phase: 'idle' });
      } catch (error) { fail(error); }
    },
    undo: async (qc) => {
      const { receipt, busy, designId } = get();
      if (busy || !receipt || !designId) return;
      set({ busy: true, error: null });
      try {
        const result = await undoAlternative(designId, receipt.proposalId);
        adoptServerDesign(result.design, qc);
        set({ busy: false, phase: 'undone', appliedVersion: result.design.version, receipt: null, base: result.design.scene });
      } catch (error) { fail(error); }
    },
  };
});
