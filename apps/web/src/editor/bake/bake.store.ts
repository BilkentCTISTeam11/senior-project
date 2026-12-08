import { create } from 'zustand';
import { type DesignBakeRecord } from './bake.api';

export type BakePhase =
  | 'idle'
  | 'preparing'
  | 'baking-day'
  | 'baking-night'
  | 'uploading'
  | 'done'
  | 'cancelled'
  | 'error';

export interface BakeState {
  phase: BakePhase;
  /** Overall progress percentage `0..100`. */
  progress: number;
  startedAt: number | null;
  error: string | null;
  nightDarkNotice: boolean;
  controller: AbortController | null;
  /** Most recent bake record for the active design (or null). */
  latestBake: DesignBakeRecord | null;
  /** All cached bakes returned by the API for this design (used by Işık-4). */
  bakes: DesignBakeRecord[];
  limits: { maxResolution: number; maxPerDesign: number };
  start: (controller: AbortController) => void;
  setProgress: (phase: BakePhase, progress: number) => void;
  finish: (bake: DesignBakeRecord, nightDarkNotice: boolean) => void;
  fail: (message: string) => void;
  cancel: () => void;
  hydrate: (bakes: DesignBakeRecord[], limits: { maxResolution: number; maxPerDesign: number }) => void;
  reset: () => void;
}

export const useBakeStore = create<BakeState>((set, get) => ({
  phase: 'idle',
  progress: 0,
  startedAt: null,
  error: null,
  nightDarkNotice: false,
  controller: null,
  latestBake: null,
  bakes: [],
  limits: { maxResolution: 1024, maxPerDesign: 2 },

  start(controller) {
    set({
      phase: 'preparing',
      progress: 2,
      startedAt: Date.now(),
      error: null,
      nightDarkNotice: false,
      controller,
    });
  },
  setProgress(phase, progress) {
    set({ phase, progress: Math.max(0, Math.min(100, Math.round(progress))) });
  },
  finish(bake, nightDarkNotice) {
    const prev = get().bakes.filter((b) => b.sceneSignature !== bake.sceneSignature);
    set({
      phase: 'done',
      progress: 100,
      controller: null,
      error: null,
      nightDarkNotice,
      latestBake: bake,
      bakes: [bake, ...prev].slice(0, get().limits.maxPerDesign),
    });
  },
  fail(message) {
    set({ phase: 'error', error: message, controller: null });
  },
  cancel() {
    get().controller?.abort();
    set({ phase: 'cancelled', controller: null });
  },
  hydrate(bakes, limits) {
    set({
      bakes,
      limits,
      latestBake: bakes[0] ?? null,
    });
  },
  reset() {
    get().controller?.abort();
    set({
      phase: 'idle',
      progress: 0,
      startedAt: null,
      error: null,
      nightDarkNotice: false,
      controller: null,
      latestBake: null,
      bakes: [],
    });
  },
}));
