import { effectiveFinish } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { mappingRow, view } from './modular.fixtures';
import { buildConfiguratorData, counterIds, orderedChain, restoreDraft } from './modular.logic';
import { createModularConfiguratorStore, HISTORY_DEPTH } from './useModularConfigurator';

const data = buildConfiguratorData(view())!;
const keys = (store: ReturnType<typeof create>) => orderedChain(store.getState().draft, data.rev).map((m) => m.moduleKey);
function create(init = {}) {
  return createModularConfiguratorStore(data, init, counterIds());
}
const idOf = (store: ReturnType<typeof create>, moduleKey: string) => store.getState().draft.modules.find((m) => m.moduleKey === moduleKey)!.itemId;

describe('initial finish (MOD-8, the editor sheet\'s initialFinish)', () => {
  // Linen builds only the L preset once the corner is mapped in it.
  const linen = buildConfiguratorData(view({ mapping: [...view().mapping, mappingRow('corner', 'linen')] }))!;

  it('starts in the finish when a preset builds in it, else in the default', () => {
    const store = createModularConfiguratorStore(linen, { finish: 'linen' }, counterIds());
    expect(store.getState().draft.finishKey).toBe('linen');
    expect(orderedChain(store.getState().draft, linen.rev).map((m) => m.moduleKey)).toEqual(['laf-sofa', 'corner', 'raf-loveseat']);
    expect(create({ finish: 'stone' }).getState().draft.finishKey).toBe('dove');
    expect(create({ finish: 'nope' }).getState().draft.finishKey).toBe('dove');
  });

  it('a restored draft and a ?from= product win over it', () => {
    const draft = createModularConfiguratorStore(linen, {}, counterIds()).getState().draft;
    expect(createModularConfiguratorStore(linen, { draft, finish: 'linen' }, counterIds()).getState().draft.finishKey).toBe('dove');
    expect(createModularConfiguratorStore(linen, { from: 'p-corner-stone', finish: 'linen' }, counterIds()).getState().draft.finishKey).toBe('stone');
  });
});

describe('presets', () => {
  it('opens the first preset; a clean draft changes preset without asking', () => {
    const store = create();
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
    store.getState().requestPreset('l-right');
    expect(keys(store)).toEqual(['laf-sofa', 'corner', 'raf-loveseat']);
    expect(store.getState().pendingPreset).toBeNull();
    store.getState().undo();
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
  });

  it('an edited draft asks first; cancel keeps it, confirm replaces it', () => {
    const store = create();
    store.getState().setGroupFinish('linen');
    store.getState().requestPreset('l-right');
    expect(store.getState().pendingPreset).toBe('l-right');
    expect(keys(store)).toHaveLength(3);
    store.getState().cancelPreset();
    expect(store.getState().pendingPreset).toBeNull();
    expect(store.getState().draft.finishKey).toBe('linen');
    store.getState().requestPreset('l-right');
    store.getState().confirmPreset();
    expect(keys(store)).toEqual(['laf-sofa', 'corner', 'raf-loveseat']);
    expect(store.getState().dirty).toBe(false);
  });
});

describe('append and remove', () => {
  it('appends at the right end after the arm is removed, and at the left end', () => {
    const store = create();
    store.getState().remove(idOf(store, 'raf-loveseat'));
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair']);
    store.getState().append(idOf(store, 'armless-chair'), 'raf-loveseat');
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
    store.getState().remove(idOf(store, 'laf-loveseat'));
    expect(keys(store)).toEqual(['armless-chair', 'raf-loveseat']);
    store.getState().append(idOf(store, 'armless-chair'), 'laf-loveseat');
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
  });

  it('removing the anchor keeps the group and clears a selection on it', () => {
    const store = create();
    const anchor = store.getState().draft.anchorItemId;
    store.getState().select(anchor);
    store.getState().remove(anchor);
    const { draft, selectedModuleItemId } = store.getState();
    expect(draft.modules).toHaveLength(2);
    expect(draft.anchorItemId).not.toBe(anchor);
    expect(selectedModuleItemId).toBeNull();
  });

  it('refuses the last module and a module that does not fit, with a reason', () => {
    const store = create();
    store.getState().append(idOf(store, 'raf-loveseat'), 'armless-chair');
    expect(store.getState().notice).toEqual({ kind: 'refused', reason: 'no-join' });
    store.getState().remove(idOf(store, 'laf-loveseat'));
    store.getState().remove(idOf(store, 'armless-chair'));
    store.getState().remove(idOf(store, 'raf-loveseat'));
    expect(store.getState().notice).toEqual({ kind: 'refused', reason: 'last-module' });
    expect(store.getState().draft.modules).toHaveLength(1);
  });
});

describe('finishes', () => {
  it('a group finish with partial coverage reports how many modules lack it and keeps their finish', () => {
    const store = create({ draft: undefined });
    store.getState().requestPreset('l-right');
    store.getState().setGroupFinish('linen');
    const { draft, notice } = store.getState();
    expect(draft.finishKey).toBe('linen');
    expect(notice).toEqual({ kind: 'partial', count: 1 });
    const corner = draft.modules.find((m) => m.moduleKey === 'corner')!;
    expect(effectiveFinish(draft, corner)).not.toBe('linen');
  });

  it('MOD-7 7a-2: a module that exists in one finish only is recoloured silently (no "N modülde yok")', () => {
    // Elvas-like: the corner is mapped in Dove alone, so it can never follow Linen.
    const single = view();
    const elvasLike = buildConfiguratorData({ ...single, mapping: single.mapping.filter((r) => r.moduleKey !== 'corner' || r.finishKey === 'dove') })!;
    const store = createModularConfiguratorStore(elvasLike, {}, counterIds());
    store.getState().requestPreset('l-right');
    store.getState().setGroupFinish('linen');
    const { draft, notice } = store.getState();
    expect(draft.finishKey).toBe('linen');
    expect(notice).toBeNull();
    expect(effectiveFinish(draft, draft.modules.find((m) => m.moduleKey === 'corner')!)).toBe('dove');
  });

  it('a full group finish clears overrides; a module override and "same as group" round-trip', () => {
    const store = create();
    const chair = idOf(store, 'armless-chair');
    store.getState().setModuleFinish(chair, 'stone');
    expect(store.getState().draft.modules.find((m) => m.itemId === chair)!.finishKey).toBe('stone');
    store.getState().setModuleFinish(chair, null);
    expect(store.getState().draft.modules.every((m) => m.finishKey === undefined)).toBe(true);
    store.getState().setModuleFinish(chair, 'linen');
    expect(store.getState().notice).toEqual({ kind: 'refused', reason: 'unmapped' });
  });
});

describe('history', () => {
  it('undo and redo walk the edits; a new edit clears redo', () => {
    const store = create();
    store.getState().setGroupFinish('linen');
    store.getState().remove(idOf(store, 'raf-loveseat'));
    store.getState().undo();
    expect(keys(store)).toHaveLength(3);
    store.getState().undo();
    expect(store.getState().draft.finishKey).toBe('dove');
    store.getState().redo();
    expect(store.getState().draft.finishKey).toBe('linen');
    store.getState().remove(idOf(store, 'raf-loveseat'));
    expect(store.getState().future).toEqual([]);
  });

  it('keeps at most 30 steps', () => {
    const store = create();
    for (let i = 0; i < HISTORY_DEPTH + 5; i++) store.getState().setGroupFinish(i % 2 ? 'dove' : 'stone');
    expect(store.getState().past).toHaveLength(HISTORY_DEPTH);
  });
});

describe('restored drafts', () => {
  it('start dirty so a preset change asks first', () => {
    const restored = restoreDraft(data, 'eyJzIjoiMGI5YTdjMWUtNmYxZC00YTViLTljMmUtM2Q0ZjVhNmI3YzhkIiwiciI6MSwiZiI6ImRvdmUiLCJtIjpbWyJsYWYtbG92ZXNlYXQiXSxbImFybWxlc3MtY2hhaXIiXSxbInJhZi1sb3Zlc2VhdCJdXX0', counterIds())!;
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    const store = create({ draft: restored.comp });
    expect(store.getState().dirty).toBe(true);
    store.getState().requestPreset('l-right');
    expect(store.getState().pendingPreset).toBe('l-right');
  });
});
