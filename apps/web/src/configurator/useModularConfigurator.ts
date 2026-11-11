import {
  appendModule,
  normaliseComposition,
  presetToComposition,
  removeModule,
  setModuleFinish,
  swapFinish,
  type CompositionDraft,
} from '@keyif/scene-engine';
import { useState } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { counterIds, initialDraft, noticeableSkips, type ConfiguratorData } from './modular.logic';

export const HISTORY_DEPTH = 30;

export type ConfiguratorNotice =
  | { kind: 'partial'; count: number }
  | { kind: 'refused'; reason: string }
  | { kind: 'dropped'; count: number }
  /** A restored `?compose=` draft: modules dropped and finishes replaced by the rebuild. */
  | { kind: 'restored'; dropped: number; fallbacks: { moduleKey: string; requested: string; used: string }[] }
  | { kind: 'info'; code: string };

export interface ConfiguratorState {
  draft: CompositionDraft;
  selectedModuleItemId: string | null;
  past: CompositionDraft[];
  future: CompositionDraft[];
  /** The draft was edited (or restored from a link) since the last preset: replacing it needs a confirmation. */
  dirty: boolean;
  /** A preset waiting for the user's confirmation to replace an edited draft. */
  pendingPreset: string | null;
  notice: ConfiguratorNotice | null;
  select: (itemId: string | null) => void;
  /** Replaces the draft by a preset (asks first when edited). */
  requestPreset: (key: string) => void;
  confirmPreset: () => void;
  cancelPreset: () => void;
  append: (atItemId: string, moduleKey: string) => void;
  remove: (itemId: string) => void;
  /** Group finish (partial coverage raises a `partial` notice). */
  setGroupFinish: (finishKey: string) => void;
  /** One module's finish; `null` = same as the group. */
  setModuleFinish: (itemId: string, finishKey: string | null) => void;
  undo: () => void;
  redo: () => void;
  clearNotice: () => void;
}

export interface ConfiguratorInit {
  /** A product id (`?from=`) that picks the first preset. */
  from?: string | null;
  /** A restored draft (`?compose=`); wins over `from`. */
  draft?: CompositionDraft;
  notice?: ConfiguratorNotice | null;
}

export type ConfiguratorStore = StoreApi<ConfiguratorState>;

/** A configurator's local store. The caller guarantees a draft can be built (`initialDraft` is not null) when `init.draft` is absent. */
export function createModularConfiguratorStore(data: ConfiguratorData, init: ConfiguratorInit = {}, ids = counterIds()): ConfiguratorStore {
  const first = init.draft ?? initialDraft(data, ids, init.from);
  if (!first) throw new Error('no preset builds');
  return createStore<ConfiguratorState>((set, get) => {
    /** One undoable edit. */
    const apply = (next: CompositionDraft, extra: Partial<ConfiguratorState> = {}) => {
      const { draft, past } = get();
      set({ draft: next, past: [...past, draft].slice(-HISTORY_DEPTH), future: [], dirty: true, notice: null, ...extra });
    };
    const refuse = (reason: string) => set({ notice: { kind: 'refused', reason } });
    const build = (key: string): boolean => {
      const { draft } = get();
      const built = presetToComposition(data.rev, key, draft.finishKey, data.mapping, ids);
      // The group finish may not map every module of the preset; fall back to any finish that builds it.
      const result = built.ok
        ? built
        : data.rev.finishes.map((f) => presetToComposition(data.rev, key, f.key, data.mapping, ids)).find((r) => r.ok) ?? built;
      if (!result.ok) {
        refuse(result.reason);
        return false;
      }
      apply(result.comp, { selectedModuleItemId: null, dirty: false, pendingPreset: null });
      return true;
    };
    return {
      draft: first,
      selectedModuleItemId: null,
      past: [],
      future: [],
      dirty: init.draft !== undefined,
      pendingPreset: null,
      notice: init.notice ?? null,
      select: (itemId) => set({ selectedModuleItemId: itemId }),
      requestPreset: (key) => {
        if (get().dirty) set({ pendingPreset: key });
        else build(key);
      },
      confirmPreset: () => {
        const key = get().pendingPreset;
        if (key) build(key);
        set({ pendingPreset: null });
      },
      cancelPreset: () => set({ pendingPreset: null }),
      append: (atItemId, moduleKey) => {
        const result = appendModule(get().draft, data.rev, atItemId, moduleKey, data.mapping, ids);
        if (result.ok) apply(result.comp);
        else refuse(result.reason);
      },
      remove: (itemId) => {
        const { selectedModuleItemId, draft } = get();
        const result = removeModule(draft, data.rev, itemId);
        if (!result.ok) return refuse(result.reason);
        apply(result.comp, { selectedModuleItemId: selectedModuleItemId === itemId ? null : selectedModuleItemId });
      },
      setGroupFinish: (finishKey) => {
        const result = swapFinish(get().draft, finishKey, data.mapping);
        if (!result.ok) return refuse(result.reason);
        const count = noticeableSkips(result.comp, result.skipped, data);
        apply(result.comp, count ? { notice: { kind: 'partial', count } } : {});
      },
      setModuleFinish: (itemId, finishKey) => {
        const result = setModuleFinish(get().draft, itemId, finishKey, data.mapping);
        if (result.ok) apply(normaliseComposition(result.comp));
        else refuse(result.reason);
      },
      undo: () => {
        const { past, future, draft, selectedModuleItemId } = get();
        const previous = past[past.length - 1];
        if (!previous) return;
        set({
          draft: previous,
          past: past.slice(0, -1),
          future: [draft, ...future].slice(0, HISTORY_DEPTH),
          selectedModuleItemId: previous.modules.some((m) => m.itemId === selectedModuleItemId) ? selectedModuleItemId : null,
          notice: null,
        });
      },
      redo: () => {
        const { past, future, draft, selectedModuleItemId } = get();
        const next = future[0];
        if (!next) return;
        set({
          draft: next,
          past: [...past, draft].slice(-HISTORY_DEPTH),
          future: future.slice(1),
          selectedModuleItemId: next.modules.some((m) => m.itemId === selectedModuleItemId) ? selectedModuleItemId : null,
          notice: null,
        });
      },
      clearNotice: () => set({ notice: null }),
    };
  });
}

/** `useModularConfigurator(data, init?)`: one local store per mount (a different system remounts the page). */
export function useModularConfigurator(data: ConfiguratorData, init?: ConfiguratorInit): ConfiguratorState {
  const [store] = useState(() => createModularConfiguratorStore(data, init));
  return useStore(store);
}
