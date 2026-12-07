import type { QueryClient } from '@tanstack/react-query';
import type { SceneDocument } from '@keyif/scene-schema';
import { create } from 'zustand';
import { useAuthStore } from '../../auth/auth.store';
import { useEditorStore, validateEditorScene } from '../editor.store';
import {
  alternativesEnabled, approveAlternative, altErrorKey, createAlternatives, readAlternatives, rejectAlternatives, undoAlternative, type AltErrorKey,
} from './alternatives.api';
import { MAX_ALTERNATIVES, type AltCandidate, type AltDesign, type AltPreset, type AltProfile, type AltView, type LayoutAlternativesRequest } from './alternatives.types';

/** One review at a time. Both surfaces preview the server scene without editing it and adopt the exact server design after a write. */
export type AltPhase = 'idle' | 'loading' | 'checking' | 'ready' | 'none' | 'applied' | 'undone' | 'rejected';
export interface AltReceipt { proposalId: string; candidateId: string; savedVersion: number; sceneDigest: string }
interface AltState {
  preset: AltPreset; profile: AltProfile | ''; phase: AltPhase; busy: boolean; view: AltView | null;
  /** The editor scene the proposal was generated from (the reference for "moved items"). */
  base: SceneDocument | null; selected: number | null; error: AltErrorKey | null; receipt: AltReceipt | null;
  appliedVersion: number | null; designId: string | null; ownerId: string | null; requestId: string | null;
  setPreset: (p: AltPreset) => void; setProfile: (p: AltProfile | '') => void;
  generate: (designId: string, request?: LayoutAlternativesRequest, includePreference?: boolean) => Promise<void>;
  readPrevious: (request: LayoutAlternativesRequest) => Promise<void>;
  select: (index: number) => void; clearPreview: () => void;
  approve: (qc?: QueryClient) => Promise<void>; reject: () => Promise<void>; undo: (qc?: QueryClient) => Promise<void>; reset: () => void;
}

const editor = () => useEditorStore.getState();
const principal = () => useAuthStore.getState().principal?.id ?? null;
const initial = {
  phase: 'idle' as AltPhase, busy: false, view: null, base: null, selected: null, error: null, receipt: null,
  appliedVersion: null, designId: null, ownerId: null, requestId: null,
};
let unsubscribeEditor: (() => void) | null = null;
let unsubscribeAuth: (() => void) | null = null;
let ownedPreview: SceneDocument | null = null;
let operation = 0;

function stopWatching(): void {
  unsubscribeEditor?.();
  unsubscribeAuth?.();
  unsubscribeEditor = null;
  unsubscribeAuth = null;
}

function showPreview(scene: SceneDocument): void {
  const { room, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline } = editor();
  const validation = room ? validateEditorScene(room, scene, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline) : null;
  ownedPreview = scene;
  editor().setAiPreview(scene, validation);
}

/** Replaces scene + version with the server design: clean, history reset, preview gone, and the design cache follows the save. */
export function adoptServerDesign(design: AltDesign, qc?: QueryClient): void {
  useEditorStore.setState({ scene: design.scene, past: [], future: [], dirty: false, lastChangeAt: null, aiPreview: null, aiPreviewValidation: null, selectedId: null });
  editor().markSaved(design.version, design.scene);
  qc?.setQueryData<Record<string, unknown> | undefined>(['design', design.id], (previous) => ({ ...previous, version: design.version, scene: design.scene }));
}

export function canApplyAlternative(view: AltView | null | undefined, candidate: AltCandidate | undefined): boolean {
  return view?.status === 'open' && view.applyGate === 'open' && view.applicable && candidate?.applicable === true
    && candidate.hard.status === 'pass' && candidate.verification.verified === true;
}

function ownsEditor(designId: string | null, ownerId: string | null): boolean {
  const ed = editor();
  return alternativesEnabled() && designId !== null && ed.designId === designId && principal() === ownerId
    && !ed.readOnly && !ed.dirty && ed.aiPhase === 'idle' && !ed.roomSavePending;
}

export const useAlternativesStore = create<AltState>()((set, get) => {
  const fail = (id: number, error: unknown) => {
    if (operation !== id) return;
    const key = altErrorKey(error);
    if (get().requestId && get().phase === 'ready'
      && ['ALT_STALE', 'ALT_TAMPERED', 'ALT_NOT_OPEN', 'ALT_APPLY_BLOCKED', 'ALT_UNSAFE'].includes(key)) {
      get().clearPreview();
      set({ phase: 'idle', view: null, busy: false, error: key });
    } else set({ busy: false, error: key });
  };
  const isCurrent = (id: number, designId: string, ownerId: string | null, base: SceneDocument | null, version: number) =>
    operation === id && ownsEditor(designId, ownerId) && editor().scene === base && editor().version === version;

  const watch = (designId: string, ownerId: string | null) => {
    unsubscribeAuth = useAuthStore.subscribe(() => { if (principal() !== ownerId) get().reset(); });
    unsubscribeEditor = useEditorStore.subscribe((state) => {
      if (state.designId !== designId) { get().reset(); return; }
      const { phase, view, base, busy } = get();
      if ((phase === 'ready' || phase === 'none') && !busy
        && (state.scene !== base || state.version !== view?.baseVersion || state.dirty || state.roomSavePending)) {
        stopWatching(); get().clearPreview(); set({ phase: 'idle', view: null, error: 'ALT_STALE' });
      } else if (ownedPreview && (state.aiPhase !== 'idle' || state.aiPreview !== ownedPreview)) {
        get().clearPreview();
      }
    });
  };

  return {
    preset: 'free', profile: '', ...initial,
    setPreset: (preset) => set({ preset }),
    setProfile: (profile) => set({ profile }),
    clearPreview: () => {
      const wasPreviewing = ownedPreview;
      ownedPreview = null;
      if (wasPreviewing && editor().aiPreview === wasPreviewing) editor().setAiPreview(null, null);
      if (get().selected !== null) set({ selected: null });
    },
    reset: () => { operation++; stopWatching(); get().clearPreview(); set({ ...initial }); },
    generate: async (designId, request, includePreference = false) => {
      const { preset, profile, busy } = get();
      const ed = editor();
      const ownerId = principal();
      if (busy || !ownsEditor(designId, ownerId) || !ed.scene) return;
      if (request && (!ownerId || request.designId !== designId || request.baseVersion !== ed.version)) return;
      const id = ++operation;
      stopWatching(); get().clearPreview();
      set({ ...initial, phase: 'loading', busy: true, designId, ownerId, requestId: request?.requestId ?? null });
      watch(designId, ownerId);
      const base = ed.scene;
      try {
        const balance = includePreference ? request?.preferences?.balance : undefined;
        const view = await createAlternatives(designId, request
          ? { chatRequestId: request.requestId, confirmedScope: request.scope, ...(balance ? { confirmedBalance: balance } : {}) }
          : { preset, ...(profile ? { profile } : {}) });
        if (operation !== id) return;
        if (!isCurrent(id, designId, ownerId, base, ed.version) || view.designId !== designId || view.baseVersion !== ed.version) {
          get().clearPreview(); set({ phase: 'idle', busy: false, error: 'ALT_STALE' }); return;
        }
        if (request && view.proposalId !== null && view.proposalId !== request.requestId) {
          set({ phase: 'idle', busy: false, error: 'ALT_TAMPERED' }); return;
        }
        if (request && view.status === 'superseded') {
          set({ phase: 'idle', busy: false, error: 'ALT_NOT_OPEN' }); return;
        }
        const protectedIds = new Set(request?.protectedItemIds);
        const candidates = request
          ? view.alternatives.filter((candidate) => canApplyAlternative(view, candidate)
            && !candidate.changedItemIds.some((itemId) => protectedIds.has(itemId)))
          : view.alternatives;
        const alternatives = candidates.slice(0, MAX_ALTERNATIVES);
        const phase = request && view.status === 'rejected' ? 'rejected' : view.proposalId && alternatives.length ? 'ready' : 'none';
        set({ view: { ...view, alternatives }, base, busy: false, phase });
        if (!request && alternatives.length) get().select(0);
      } catch (error) {
        if (operation === id) set({ phase: 'idle', busy: false, error: altErrorKey(error) });
      }
    },
    readPrevious: async (request) => {
      const { designId, requestId, baseVersion } = request;
      const { scene, version } = editor();
      const ownerId = principal();
      if (get().busy || !ownerId || !scene || !ownsEditor(designId, ownerId)) return;
      const id = ++operation;
      stopWatching(); get().clearPreview();
      set({ ...initial, phase: 'checking', busy: true, designId, ownerId, requestId });
      watch(designId, ownerId);
      try {
        const view = await readAlternatives(designId, requestId);
        if (operation !== id) return;
        if (!isCurrent(id, designId, ownerId, scene, version)) {
          set({ phase: 'idle', busy: false, error: 'ALT_STALE' }); return;
        }
        if (view.proposalId !== requestId || view.designId !== designId || view.baseVersion !== baseVersion) {
          set({ phase: 'idle', busy: false, error: 'ALT_TAMPERED' }); return;
        }
        if (view.status === 'accepted' && view.acceptedVersion === version) {
          set({ view, base: scene, appliedVersion: version, phase: 'applied', busy: false });
        } else if (view.status === 'undone' && view.undoneVersion === version) {
          set({ appliedVersion: version, phase: 'undone', busy: false });
        } else if (view.status === 'rejected') set({ phase: 'rejected', busy: false });
        else set({ phase: 'idle', busy: false, error: 'ALT_STALE' });
      } catch (error) {
        if (operation === id) set({ phase: 'idle', busy: false, error: altErrorKey(error) });
      }
    },
    select: (index) => {
      const { view, designId, ownerId, phase, busy } = get();
      const alt = view?.alternatives[index];
      if (!alt || phase !== 'ready' || busy || !ownsEditor(designId, ownerId) || editor().version !== view?.baseVersion) return;
      showPreview(alt.scene);
      set({ selected: index });
    },
    approve: async (qc) => {
      const { view, selected, busy, designId, ownerId, base, phase } = get();
      const alt = selected === null ? undefined : view?.alternatives[selected];
      if (busy || phase !== 'ready' || !view?.proposalId || !alt || !designId || !canApplyAlternative(view, alt)
        || !ownsEditor(designId, ownerId) || editor().version !== view.baseVersion || editor().scene !== base || editor().aiPreview !== alt.scene) return;
      const id = ++operation;
      set({ busy: true, error: null });
      try {
        const result = await approveAlternative(designId, view.proposalId, alt.candidateId);
        if (!isCurrent(id, designId, ownerId, base, view.baseVersion) || result.design.id !== designId) {
          if (operation === id) { get().clearPreview(); set({ phase: 'idle', view: null, busy: false, error: 'ALT_STALE' }); }
          if (principal() === ownerId) void qc?.invalidateQueries({ queryKey: ['design', designId] });
          return;
        }
        if (result.receipt.proposalId !== view.proposalId || result.receipt.candidateId !== alt.candidateId
          || result.receipt.savedVersion !== result.design.version) {
          get().clearPreview(); set({ phase: 'idle', view: null, busy: false, error: 'ALT_TAMPERED' });
          void qc?.invalidateQueries({ queryKey: ['design', designId] });
          return;
        }
        get().clearPreview();
        adoptServerDesign(result.design, qc);
        set({ busy: false, phase: 'applied', receipt: result.receipt, appliedVersion: result.design.version, base: result.design.scene });
      } catch (error) { fail(id, error); }
    },
    reject: async () => {
      const { view, busy, designId, ownerId, requestId } = get();
      if (busy || !view?.proposalId || !designId || !ownsEditor(designId, ownerId)) return;
      const id = ++operation;
      set({ busy: true, error: null });
      try {
        await rejectAlternatives(designId, view.proposalId);
        if (operation !== id) return;
        get().clearPreview();
        set({ ...initial, designId, ownerId, requestId, phase: requestId ? 'rejected' : 'idle' });
      } catch (error) { fail(id, error); }
    },
    undo: async (qc) => {
      const { receipt, view, phase, busy, designId, ownerId, base, appliedVersion } = get();
      const proposalId = receipt?.proposalId ?? view?.proposalId;
      if (busy || phase !== 'applied' || !proposalId || !designId || appliedVersion === null || !ownsEditor(designId, ownerId)
        || editor().version !== appliedVersion || editor().scene !== base) return;
      const id = ++operation;
      set({ busy: true, error: null });
      try {
        const result = await undoAlternative(designId, proposalId);
        if (!isCurrent(id, designId, ownerId, base, appliedVersion) || result.design.id !== designId) {
          if (operation === id) set({ busy: false, error: 'ALT_UNDO_STALE' });
          if (principal() === ownerId) void qc?.invalidateQueries({ queryKey: ['design', designId] });
          return;
        }
        if (result.receipt.proposalId !== proposalId || result.receipt.undoneVersion !== result.design.version) {
          set({ busy: false, error: 'ALT_TAMPERED' });
          void qc?.invalidateQueries({ queryKey: ['design', designId] });
          return;
        }
        adoptServerDesign(result.design, qc);
        set({ busy: false, phase: 'undone', appliedVersion: result.design.version, receipt: null, base: result.design.scene });
      } catch (error) { fail(id, error); }
    },
  };
});
