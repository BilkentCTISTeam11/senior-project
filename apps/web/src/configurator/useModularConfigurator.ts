import {
  addFreeModule,
  appendModule,
  compositionFreeModules,
  isFreeMember,
  moveFreeModule,
  normaliseComposition,
  presetToComposition,
  removeModule,
  setModuleFinish,
  swapFinish,
  withFreeModules,
  type CompositionDraft,
} from '@keyif/scene-engine';
import { MODULAR_LIMITS } from '@keyif/scene-schema';
import { useState } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  counterIds,
  FREE_MAX_DISTANCE,
  freeDistance,
  freePlacement,
  initialDraft,
  noticeableSkips,
  overlapsAny,
  type ConfiguratorData,
  type FreeDirection,
} from './modular.logic';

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
  /** Removes a module or a free member (ottoman). */
  remove: (itemId: string) => void;
  /** MOD-7 7b: adds a free module (ottoman) at its default pose, or beside the sofa when that spot is taken; selects it. */
  addFree: (moduleKey: string) => void;
  /** MOD-7 7b: puts a free member centred in front of the sofa or beside its left/right end. */
  moveFree: (itemId: string, direction: FreeDirection) => void;
  /** MOD-7 7b: moves a free member by (dx, dz) metres in the sofa's frame (+Z = front). */
  nudgeFree: (itemId: string, dx: number, dz: number) => void;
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
  /** MOD-8: a finish key (`?finish=`, a series card's colour) for the whole first draft; `draft` and `from` win over it. */
  finish?: string | null;
  /** A restored draft (`?compose=`); wins over `from`. */
  draft?: CompositionDraft;
  notice?: ConfiguratorNotice | null;
}

export type ConfiguratorStore = StoreApi<ConfiguratorState>;

/** A configurator's local store. The caller guarantees a draft can be built (`initialDraft` is not null) when `init.draft` is absent. */
export function createModularConfiguratorStore(data: ConfiguratorData, init: ConfiguratorInit = {}, ids = counterIds()): ConfiguratorStore {
  const first = init.draft ?? initialDraft(data, ids, init.from, init.finish);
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
      // MOD-7 7b: the free members (ottomans) come along, where they stood relative to the first module; one that now overlaps
      // the new sofa goes to the first free spot (front, right, left). One the revision refuses is reported as dropped.
      const carried = carryFree(draft, result.comp);
      apply(carried.comp, {
        selectedModuleItemId: null,
        dirty: false,
        pendingPreset: null,
        ...(carried.dropped ? { notice: { kind: 'dropped' as const, count: carried.dropped } } : {}),
      });
      return true;
    };
    const carryFree = (from: CompositionDraft, to: CompositionDraft): { comp: CompositionDraft; dropped: number } => {
      const count = from.modules.filter(isFreeMember).length;
      if (!count) return { comp: to, dropped: 0 };
      const free = compositionFreeModules(from, data.rev);
      const added = free && withFreeModules(to, data.rev, free, data.mapping, ids);
      if (!added) return { comp: to, dropped: count };
      let comp = added.comp;
      for (const member of comp.modules.filter(isFreeMember)) comp = unblocked(comp, member.itemId, ['front', 'right', 'left']);
      return { comp, dropped: added.dropped.length };
    };
    /** `comp` with the free member `itemId` moved to the first of `directions` where it overlaps nothing; unchanged when none. */
    const unblocked = (comp: CompositionDraft, itemId: string, directions: FreeDirection[]): CompositionDraft => {
      if (!overlapsAny(comp, data.rev, itemId)) return comp;
      for (const direction of directions) {
        const pose = freePlacement(comp, data, itemId, direction);
        const moved = pose && moveFreeModule(comp, itemId, pose);
        if (moved?.ok && !overlapsAny(moved.comp, data.rev, itemId)) return moved.comp;
      }
      return comp;
    };
    /** One undoable pose change of a free member, refused when it would overlap another member or stand > 2 m from the sofa. */
    const applyPose = (itemId: string, pose: { x: number; z: number; rotationY: number }) => {
      const { draft } = get();
      const moved = moveFreeModule(draft, itemId, pose);
      if (!moved.ok) return refuse(moved.reason);
      const before = draft.modules.find((m) => m.itemId === itemId)?.pose;
      const after = moved.comp.modules.find((m) => m.itemId === itemId)?.pose;
      if (before && after && before.x === after.x && before.z === after.z && before.rotationY === after.rotationY) return;
      if (overlapsAny(moved.comp, data.rev, itemId)) return refuse('overlap');
      if (freeDistance(moved.comp, data.rev, itemId) > FREE_MAX_DISTANCE + 0.001) return refuse('too-far');
      apply(moved.comp);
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
        // MOD-7 7b: the last seat cannot go while an ottoman stays: say so instead of the plain "last module".
        if (!result.ok) return refuse(result.reason === 'last-module' && draft.modules.some(isFreeMember) ? 'last-module-free' : result.reason);
        apply(result.comp, { selectedModuleItemId: selectedModuleItemId === itemId ? null : selectedModuleItemId });
      },
      addFree: (moduleKey) => {
        const result = addFreeModule(get().draft, data.rev, moduleKey, data.mapping, ids);
        if (!result.ok) return refuse(result.reason);
        const itemId = result.comp.modules[result.comp.modules.length - 1]!.itemId;
        // A second ottoman's default spot (in front) is taken by the first: try beside the sofa.
        const comp = unblocked(result.comp, itemId, ['right', 'left']);
        if (overlapsAny(comp, data.rev, itemId)) return refuse('overlap');
        apply(comp, { selectedModuleItemId: itemId });
      },
      moveFree: (itemId, direction) => {
        const member = get().draft.modules.find((m) => m.itemId === itemId);
        if (!member) return refuse('unknown-module');
        if (!isFreeMember(member)) return refuse('not-free');
        const pose = freePlacement(get().draft, data, itemId, direction);
        if (!pose) return refuse('layout');
        applyPose(itemId, pose);
      },
      nudgeFree: (itemId, dx, dz) => {
        const member = get().draft.modules.find((m) => m.itemId === itemId);
        if (!member) return refuse('unknown-module');
        if (!member.pose) return refuse('not-free');
        const x = member.pose.x + dx;
        const z = member.pose.z + dz;
        if (![x, z].every(Number.isFinite) || Math.abs(x) > MODULAR_LIMITS.pose || Math.abs(z) > MODULAR_LIMITS.pose) return refuse('pose');
        applyPose(itemId, { ...member.pose, x, z });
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
