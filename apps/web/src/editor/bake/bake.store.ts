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

export type BakeFreshness = 'none' | 'fresh' | 'stale';

export interface BakeBlobs {
  dayShell: Blob;
  nightShell: Blob;
  dayItems?: Blob | null;
  nightItems?: Blob | null;
}

export interface LocalBakeEntry {
  sceneSignature: string;
  record: DesignBakeRecord;
  objectUrls: string[];
}

/** S7-04 (Architect A2): per-design in-memory LRU cap of live WebP ObjectURLs for undo after server FIFO eviction. */
export const MAX_LOCAL_BAKES = 4;

function revokeUrls(urls: readonly string[]): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
}

function makeLocalEntry(bake: DesignBakeRecord, blobs: BakeBlobs): LocalBakeEntry | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  const dayShellUrl = URL.createObjectURL(blobs.dayShell);
  const nightShellUrl = URL.createObjectURL(blobs.nightShell);
  const objectUrls = [dayShellUrl, nightShellUrl];
  let dayItemsUrl: string | null = null;
  let nightItemsUrl: string | null = null;
  if (blobs.dayItems && blobs.nightItems) {
    dayItemsUrl = URL.createObjectURL(blobs.dayItems);
    nightItemsUrl = URL.createObjectURL(blobs.nightItems);
    objectUrls.push(dayItemsUrl, nightItemsUrl);
  }
  return {
    sceneSignature: bake.sceneSignature,
    record: {
      ...bake,
      dayShellUrl,
      nightShellUrl,
      dayItemsUrl,
      nightItemsUrl,
    },
    objectUrls,
  };
}

function resolveActiveBake(
  sig: string | null,
  bakes: readonly DesignBakeRecord[],
  localCache: readonly LocalBakeEntry[],
): DesignBakeRecord | null {
  if (!sig) return null;
  const remote = bakes.find((b) => b.sceneSignature === sig);
  if (remote) return remote;
  const local = localCache.find((e) => e.sceneSignature === sig);
  return local ? local.record : null;
}

export function bakeFreshnessOf(state: {
  bakes: readonly DesignBakeRecord[];
  localCache: readonly LocalBakeEntry[];
  currentSignature: string | null;
  activeBake: DesignBakeRecord | null;
}): BakeFreshness {
  const hasAny = state.bakes.length > 0 || state.localCache.length > 0;
  if (!hasAny) return 'none';
  if (state.activeBake !== null) return 'fresh';
  return state.currentSignature !== null ? 'stale' : 'none';
}

export type LightingView = 'automatic' | 'placement' | 'live';

export interface BakeState {
  /** LV-10: inspection is local to this editor and never part of the scene or cache signature. */
  lightingView: LightingView;
  soloId: string | null;
  setLightingView: (mode: LightingView) => void;
  setSolo: (id: string | null) => void;
  phase: BakePhase;
  /** Overall progress percentage `0..100`. */
  progress: number;
  startedAt: number | null;
  error: string | null;
  nightDarkNotice: boolean;
  controller: AbortController | null;
  /** Most recent bake record for the active design (or null). */
  latestBake: DesignBakeRecord | null;
  /** All server-backed bakes returned by the API for this design. */
  bakes: DesignBakeRecord[];
  /** Per-design in-memory LRU of live WebP ObjectURLs (survives server FIFO eviction for undo). */
  localCache: LocalBakeEntry[];
  /** SHA-256 signature of the live (room, scene), written solely by `useBakeInvalidation`. */
  currentSignature: string | null;
  /** The bake matching `currentSignature` (from `bakes[]` or `localCache`), or null when stale/unbaked. */
  activeBake: DesignBakeRecord | null;
  /** S7-05: true ONLY while `BakeLightmapLayer` has loaded & bound baked lightmaps to the live scene. */
  lightmapApplied: boolean;
  /**
   * S7-07d (review 2): the id of the bake `BakeLightmapLayer` has bound (null when none). The lamp-glow gate opens only while it is the
   * `activeBake` (`lampGlowShownOf`): a signature that resolves to another bake (or none) closes the gate at once, before the layer has
   * unbound the old lightmap, however many resolutions arrive before its cleanup.
   */
  appliedBakeId: string | null;
  /**
   * S7-07d (review should-fix 2 and review 2): the live (room, scene) changed and its (async) signature has not resolved yet: a committed
   * edit whose signature input changed, or a drag (transient run) in a baked room. Closes the lamp-glow gate synchronously, so a lamp
   * switched on or moved in a baked room never glows over the old baked light. Cleared ONLY when the signature resolves
   * (`setCurrentSignature`), when its computation fails (`setCurrentSignature(null)`) or on `reset`; a lightmap rebind (hydrate / finish) while
   * the hash is pending keeps it.
   */
  signaturePending: boolean;
  /** S7-05: local Day/Night viewing override (used by readOnly walkthrough viewers without mutating scene). */
  viewMode: 'day' | 'night' | null;
  limits: { maxResolution: number; maxPerDesign: number };
  start: (controller: AbortController) => void;
  setProgress: (phase: BakePhase, progress: number) => void;
  finish: (bake: DesignBakeRecord, nightDarkNotice: boolean, blobs?: BakeBlobs) => void;
  fail: (message: string) => void;
  cancel: () => void;
  setCurrentSignature: (signature: string | null) => void;
  /** S7-07d: the signature input changed (a committed edit, or a drag starting in a baked room): sets `signaturePending`. */
  holdSignature: () => void;
  /** S7-07d: the signature computation was abandoned on unmount: release the hold (the bake state stays as it was). */
  releaseSignature: () => void;
  /** S7-05 / S7-07d: `BakeLightmapLayer` bound the lightmaps of bake `bakeId` (true) or removed them (false). */
  setLightmapApplied: (applied: boolean, bakeId?: string | null) => void;
  setViewMode: (mode: 'day' | 'night' | null) => void;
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
  localCache: [],
  currentSignature: null,
  activeBake: null,
  lightmapApplied: false,
  appliedBakeId: null,
  signaturePending: false,
  viewMode: null,
  lightingView: 'automatic',
  soloId: null,
  setLightingView: (lightingView) => set({ lightingView, soloId: null }),
  setSolo: (soloId) => set({ soloId }),
  limits: { maxResolution: 1024, maxPerDesign: 2 },

  start(controller) {
    set({
      phase: 'preparing',
      // An explicit full bake exits isolated-lamp inspection and can bind when ready.
      lightingView: 'automatic',
      soloId: null,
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
  finish(bake, nightDarkNotice, blobs) {
    const state = get();
    const nextBakes = [
      bake,
      ...state.bakes.filter((b) => b.sceneSignature !== bake.sceneSignature),
    ].slice(0, Math.max(1, state.limits.maxPerDesign));

    let nextLocalCache = state.localCache;
    if (blobs) {
      const existing = state.localCache.find((e) => e.sceneSignature === bake.sceneSignature);
      if (existing) revokeUrls(existing.objectUrls);
      const entry = makeLocalEntry(bake, blobs);
      if (entry) {
        const filtered = state.localCache.filter((e) => e.sceneSignature !== bake.sceneSignature);
        const combined = [entry, ...filtered];
        const evicted = combined.slice(MAX_LOCAL_BAKES);
        for (const e of evicted) revokeUrls(e.objectUrls);
        nextLocalCache = combined.slice(0, MAX_LOCAL_BAKES);
      }
    }

    // Architect A3: never overwrite `currentSignature` here; re-derive `activeBake` against live signature.
    const activeBake = resolveActiveBake(state.currentSignature, nextBakes, nextLocalCache);
    set({
      phase: 'done',
      progress: 100,
      controller: null,
      error: null,
      nightDarkNotice,
      latestBake: bake,
      bakes: nextBakes,
      localCache: nextLocalCache,
      activeBake,
    });
  },
  fail(message) {
    set({ phase: 'error', error: message, controller: null });
  },
  cancel() {
    get().controller?.abort();
    set({ phase: 'cancelled', controller: null });
  },
  setCurrentSignature(signature) {
    const state = get();
    const activeBake = resolveActiveBake(signature, state.bakes, state.localCache);
    // S7-07d: the signature has resolved, so the hold ends. Whether the gate opens is the bound-bake identity (`lampGlowShownOf`): a
    // bake that still matches reopens it now; another bake (or none) keeps it closed until the layer has rebound (or unbound).
    set({ currentSignature: signature, activeBake, signaturePending: false });
  },
  holdSignature() {
    if (!get().signaturePending) set({ signaturePending: true });
  },
  releaseSignature() {
    if (get().signaturePending) set({ signaturePending: false });
  },
  setLightmapApplied(applied, bakeId = null) {
    const state = get();
    // S7-07d: a pending hold is not touched here: a rebind while the hash is pending keeps the gate closed until it resolves.
    const appliedBakeId = applied ? bakeId : null;
    if (state.lightmapApplied !== applied || state.appliedBakeId !== appliedBakeId) set({ lightmapApplied: applied, appliedBakeId });
  },
  setViewMode(mode) {
    if (get().viewMode !== mode) set({ viewMode: mode });
  },
  hydrate(bakes, limits) {
    const state = get();
    // Architect A4: synchronously resolve `activeBake` against already-computed `currentSignature`.
    const activeBake = resolveActiveBake(state.currentSignature, bakes, state.localCache);
    set({
      bakes,
      limits,
      latestBake: bakes[0] ?? null,
      activeBake,
    });
  },
  reset() {
    const state = get();
    state.controller?.abort();
    for (const entry of state.localCache) revokeUrls(entry.objectUrls);
    set({
      phase: 'idle',
      progress: 0,
      startedAt: null,
      error: null,
      nightDarkNotice: false,
      controller: null,
      latestBake: null,
      bakes: [],
      localCache: [],
      currentSignature: null,
      activeBake: null,
      lightmapApplied: false,
      appliedBakeId: null,
      signaturePending: false,
      viewMode: null,
      lightingView: 'automatic',
      soloId: null,
    });
  },
}));
