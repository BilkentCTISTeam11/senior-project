import {
  addFreeModule,
  compositionBounds,
  FREE_MODULE_GAP,
  isFreeMember,
  layoutComposition,
  normaliseAngle,
  presetToComposition,
  reanchorComposition,
  selfOverlaps,
  type CompositionDraft,
} from '@keyif/scene-engine';
import { decodeComposeDraft, encodeComposeDraft } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { mappingRow, ottomanView, payload, SYSTEM_ID, view } from './modular.fixtures';
import { mod } from '../admin/modular.fixtures';
import {
  buildConfiguratorData,
  composeParamOf,
  counterIds,
  dimensionsOf,
  FREE_MAX_DISTANCE,
  freeDistance,
  freeModuleDefs,
  freePlacement,
  orderedChain,
  priceOf,
  restoreDraft,
} from './modular.logic';
import { createModularConfiguratorStore } from './useModularConfigurator';

/** MOD-7 7b-2: the configurator side of free modules (ottoman): codec glue, placement helpers and the store actions. */
const data = buildConfiguratorData(ottomanView())!;
const create = () => createModularConfiguratorStore(data, {}, counterIds());
type Store = ReturnType<typeof create>;
const freeOf = (comp: CompositionDraft) => comp.modules.filter(isFreeMember);
const keys = (store: Store) => orderedChain(store.getState().draft, data.rev).map((m) => m.moduleKey);
const boxes = (comp: CompositionDraft) => compositionBounds(comp, data.rev)!;
const joinedRect = (comp: CompositionDraft) => boxes({ ...comp, modules: comp.modules.filter((m) => !isFreeMember(m)) }).rect;
const ottomanOf = (store: Store) => freeOf(store.getState().draft)[0]!;
const notice = (store: Store) => store.getState().notice;

describe('composeParamOf / restoreDraft with free members', () => {
  it('writes o relative to the first module and restores the ottoman where it stood', () => {
    const store = create();
    store.getState().addFree('footrest');
    const draft = store.getState().draft;
    const raw = composeParamOf(draft, data)!;
    const decoded = decodeComposeDraft(raw);
    const cm = (v: number) => Math.round(v * 100) / 100;
    expect(decoded.ok && decoded.draft.o).toEqual([['footrest', cm(freeOf(draft)[0]!.pose!.x), cm(freeOf(draft)[0]!.pose!.z)]]);
    const restored = restoreDraft(data, raw, counterIds('r'));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.dropped).toBe(0);
    const before = boxes(draft).members.get(ottomanOf(store).itemId)!;
    const after = boxes(restored.comp).members.get(freeOf(restored.comp)[0]!.itemId)!;
    expect([after.cx, after.cz]).toEqual([before.cx, before.cz].map(cm));
    expect(composeParamOf(restored.comp, data)).toBe(raw);
  });

  it('keeps the ottoman finish override and omits o without free members', () => {
    const store = create();
    store.getState().addFree('footrest');
    store.getState().setModuleFinish(ottomanOf(store).itemId, 'linen');
    const raw = composeParamOf(store.getState().draft, data)!;
    const decoded = decodeComposeDraft(raw);
    expect(decoded.ok && decoded.draft.o?.[0]?.[3]).toBe('linen');
    const restored = restoreDraft(data, raw, counterIds('r'));
    expect(restored.ok && freeOf(restored.comp)[0]!.finishKey).toBe('linen');
    const plain = decodeComposeDraft(composeParamOf(create().getState().draft, data)!);
    expect(plain.ok && 'o' in plain.draft).toBe(false);
  });

  it('old links (no o) restore unchanged; a free member the revision lacks is dropped with a count', () => {
    const old = encodeComposeDraft({ s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']] });
    const restored = restoreDraft(data, old, counterIds());
    expect(restored.ok && restored.comp.modules.map((m) => m.moduleKey)).toEqual(['laf-loveseat', 'raf-loveseat']);
    const withO = encodeComposeDraft({ s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']], o: [['footrest', 1.39, 1.5], ['gone', 0, 2]] });
    const partial = restoreDraft(data, withO, counterIds());
    expect(partial.ok && partial.dropped).toBe(1);
    expect(partial.ok && freeOf(partial.comp).map((m) => [m.moduleKey, m.pose])).toEqual([['footrest', { x: 1.39, z: 1.5, rotationY: 0 }]]);
    // A revision without the ottoman drops it (the restore notice counts it).
    const plain = buildConfiguratorData(view())!;
    const dropped = restoreDraft(plain, withO, counterIds());
    expect(dropped.ok && [dropped.dropped, freeOf(dropped.comp).length]).toEqual([2, 0]);
  });

  it('prices the ottoman but leaves it out of the dimensions', () => {
    const store = create();
    const dims = dimensionsOf(store.getState().draft, data);
    const price = priceOf(store.getState().draft, data).total;
    store.getState().addFree('footrest');
    expect(priceOf(store.getState().draft, data).total).toBe(price + 1000);
    expect(dimensionsOf(store.getState().draft, data)).toEqual(dims);
    expect(freeModuleDefs(data.rev).map((m) => m.key)).toEqual(['footrest']);
  });
});

describe('store: addFree / moveFree / nudgeFree / remove', () => {
  it('adds the ottoman centred in front, selects it, and undo/redo restore it', () => {
    const store = create();
    store.getState().addFree('footrest');
    const ottoman = ottomanOf(store);
    expect(store.getState().selectedModuleItemId).toBe(ottoman.itemId);
    const rect = joinedRect(store.getState().draft);
    const box = boxes(store.getState().draft).members.get(ottoman.itemId)!;
    expect(box.cz - box.depth / 2).toBeCloseTo(rect.maxZ + FREE_MODULE_GAP, 3);
    expect(box.cx).toBeCloseTo((rect.minX + rect.maxX) / 2, 3);
    expect(store.getState().dirty).toBe(true);
    store.getState().undo();
    expect(freeOf(store.getState().draft)).toHaveLength(0);
    expect(store.getState().selectedModuleItemId).toBeNull();
    store.getState().redo();
    expect(freeOf(store.getState().draft)).toHaveLength(1);
  });

  it('moves left / right beside the chain ends and back to the front, flush with the gap, never overlapping', () => {
    const store = create();
    store.getState().addFree('footrest');
    const id = ottomanOf(store).itemId;
    const rect = joinedRect(store.getState().draft);
    const box = () => boxes(store.getState().draft).members.get(id)!;
    store.getState().moveFree(id, 'left');
    expect(box().cx + box().width / 2).toBeCloseTo(rect.minX - FREE_MODULE_GAP, 3);
    expect(selfOverlaps(boxes(store.getState().draft))).toEqual([]);
    store.getState().moveFree(id, 'right');
    expect(box().cx - box().width / 2).toBeCloseTo(rect.maxX + FREE_MODULE_GAP, 3);
    store.getState().moveFree(id, 'front');
    expect(box().cz - box().depth / 2).toBeCloseTo(rect.maxZ + FREE_MODULE_GAP, 3);
    // Same spot again: no history entry.
    const past = store.getState().past.length;
    store.getState().moveFree(id, 'front');
    expect(store.getState().past.length).toBe(past);
    store.getState().undo();
    expect(box().cx - box().width / 2).toBeCloseTo(rect.maxX + FREE_MODULE_GAP, 3);
  });

  it('beside an L the ottoman clears the turned leg', () => {
    const store = create();
    store.getState().requestPreset('l-right');
    store.getState().addFree('footrest');
    const id = ottomanOf(store).itemId;
    for (const direction of ['left', 'right', 'front'] as const) {
      store.getState().moveFree(id, direction);
      expect(selfOverlaps(boxes(store.getState().draft)), direction).toEqual([]);
    }
  });

  it('nudges by (dx, dz), refuses an overlap or an out-of-bounds pose, and refuses joined members', () => {
    const store = create();
    store.getState().addFree('footrest');
    const id = ottomanOf(store).itemId;
    const start = ottomanOf(store).pose!;
    store.getState().nudgeFree(id, 0.05, 0);
    store.getState().nudgeFree(id, 0, 0.05);
    expect(ottomanOf(store).pose).toEqual({ x: Math.round((start.x + 0.05) * 1000) / 1000, z: Math.round((start.z + 0.05) * 1000) / 1000, rotationY: 0 });
    store.getState().undo();
    store.getState().undo();
    expect(ottomanOf(store).pose).toEqual(start);
    // Towards the sofa: blocked once it would overlap a seat (gap 25 cm = five steps; the sixth overlaps by > 1 cm).
    for (let i = 0; i < 5; i++) store.getState().nudgeFree(id, 0, -0.05);
    expect(notice(store)).toBeNull();
    store.getState().nudgeFree(id, 0, -0.05);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'overlap' });
    store.getState().nudgeFree(id, 31, 0);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'pose' });
    const seat = store.getState().draft.modules.find((m) => !isFreeMember(m))!.itemId;
    store.getState().nudgeFree(seat, 0.05, 0);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'not-free' });
    store.getState().moveFree(seat, 'left');
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'not-free' });
  });

  it('a second ottoman goes beside the sofa; a third is refused (max-free); remove takes one away', () => {
    const store = create();
    store.getState().addFree('footrest');
    store.getState().addFree('footrest');
    const [a, b] = freeOf(store.getState().draft);
    expect(b).toBeDefined();
    expect(selfOverlaps(boxes(store.getState().draft))).toEqual([]);
    expect(b!.pose!.x).toBeGreaterThan(a!.pose!.x);
    store.getState().addFree('footrest');
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'max-free' });
    store.getState().remove(a!.itemId);
    expect(freeOf(store.getState().draft).map((m) => m.itemId)).toEqual([b!.itemId]);
    store.getState().addFree('laf-loveseat');
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'not-free' });
  });

  it('the last seat cannot go while an ottoman stays', () => {
    const store = create();
    for (const key of ['armless-chair', 'raf-loveseat']) store.getState().remove(store.getState().draft.modules.find((m) => m.moduleKey === key)!.itemId);
    store.getState().addFree('footrest');
    store.getState().remove(store.getState().draft.modules.find((m) => m.moduleKey === 'laf-loveseat')!.itemId);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'last-module-free' });
  });
});

describe('store: preset change carries the ottoman', () => {
  it('keeps the ottoman (id-fresh, same finish) and moves it off the new sofa when it would overlap', () => {
    const store = create();
    store.getState().addFree('footrest');
    store.getState().setModuleFinish(ottomanOf(store).itemId, 'linen');
    store.getState().requestPreset('l-right');
    expect(store.getState().pendingPreset).toBe('l-right');
    store.getState().confirmPreset();
    expect(keys(store)).toEqual(['laf-sofa', 'corner', 'raf-loveseat']);
    const free = freeOf(store.getState().draft);
    expect(free.map((m) => [m.moduleKey, m.finishKey])).toEqual([['footrest', 'linen']]);
    expect(selfOverlaps(boxes(store.getState().draft))).toEqual([]);
    expect(store.getState().notice).toBeNull();
    store.getState().undo();
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
    expect(freeOf(store.getState().draft)).toHaveLength(1);
  });

  it('reports an ottoman that cannot be kept with the dropped notice', () => {
    // A preset that fills maxModules leaves no room for the ottoman.
    const base = ottomanView();
    const tight = buildConfiguratorData({ ...base, payload: { ...(base.payload as object), rules: { maxModules: 3, openEnd: 'WARN' } } })!;
    const store = createModularConfiguratorStore(tight, {}, counterIds());
    store.getState().remove(store.getState().draft.modules.find((m) => m.moduleKey === 'armless-chair')!.itemId);
    store.getState().addFree('footrest');
    expect(freeOf(store.getState().draft)).toHaveLength(1);
    store.getState().requestPreset('straight');
    store.getState().confirmPreset();
    expect(keys(store)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
    expect(freeOf(store.getState().draft)).toHaveLength(0);
    expect(store.getState().notice).toEqual({ kind: 'dropped', count: 1 });
  });

  it('freePlacement refuses a joined member', () => {
    const draft = create().getState().draft;
    expect(freePlacement(draft, data, draft.modules[0]!.itemId, 'left')).toBeNull();
  });
});

describe('MOD-7 7b-2 review follow-ups', () => {
  /** The ottoman's pose in the frame of the module `headKey` (world-independent), from a laid-out draft. */
  const relativeTo = (comp: CompositionDraft, headKey: string) => {
    const layout = layoutComposition(comp, data.rev);
    if (!layout.ok) throw new Error('layout');
    const head = layout.transforms.get(comp.modules.find((m) => m.moduleKey === headKey)!.itemId)!;
    const o = layout.transforms.get(freeOf(comp)[0]!.itemId)!;
    const [dx, dz] = [o.x - head.x, o.z - head.z];
    const [c, s] = [Math.cos(-head.rotationY), Math.sin(-head.rotationY)];
    return { x: dx * c + dz * s, z: -dx * s + dz * c, rotationY: normaliseAngle(o.rotationY - head.rotationY) };
  };

  it('carries the ottoman turn through ?compose= when the anchor is not the head (L, anchor on the turned leg)', () => {
    const built = presetToComposition(data.rev, 'l-right', 'dove', data.mapping, counterIds('p'));
    if (!built.ok) throw new Error(built.reason);
    const leg = built.comp.modules.find((m) => m.moduleKey === 'raf-loveseat')!.itemId;
    const reanchored = reanchorComposition(built.comp, data.rev, leg);
    if (!reanchored.ok) throw new Error(reanchored.reason);
    const added = addFreeModule(reanchored.comp, data.rev, 'footrest', data.mapping, () => 'o1');
    if (!added.ok) throw new Error(added.reason);
    const before = relativeTo(added.comp, 'laf-sofa');
    expect(Math.abs(before.rotationY)).toBeGreaterThan(1); // turned relative to the head
    const raw = composeParamOf(added.comp, data)!;
    const decoded = decodeComposeDraft(raw);
    expect(decoded.ok && Math.abs(decoded.draft.o![0]![4] as number)).toBe(90);
    const restored = restoreDraft(data, raw, counterIds('r'));
    if (!restored.ok) throw new Error(restored.reason);
    expect(restored.dropped).toBe(0);
    const after = relativeTo(restored.comp, 'laf-sofa');
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(after.z - before.z)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(normaliseAngle(after.rotationY - before.rotationY))).toBeLessThanOrEqual(Math.PI / 180);
  });

  it('links without a turn still decode (unturned)', () => {
    const raw = encodeComposeDraft({ s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']], o: [['footrest', 1.39, 1.5, 'linen']] });
    const restored = restoreDraft(data, raw, counterIds());
    expect(restored.ok && freeOf(restored.comp).map((m) => [m.pose, m.finishKey])).toEqual([[{ x: 1.39, z: 1.5, rotationY: 0 }, 'linen']]);
  });

  it('refuses a nudge that puts the ottoman more than 2 m from the sofa (too-far)', () => {
    const store = create();
    store.getState().addFree('footrest');
    const id = ottomanOf(store).itemId;
    expect(freeDistance(store.getState().draft, data.rev, id)).toBeCloseTo(FREE_MODULE_GAP, 3);
    store.getState().nudgeFree(id, 0, FREE_MAX_DISTANCE - FREE_MODULE_GAP);
    expect(notice(store)).toBeNull();
    expect(Math.abs(freeDistance(store.getState().draft, data.rev, id) - FREE_MAX_DISTANCE)).toBeLessThanOrEqual(0.001);
    const pose = ottomanOf(store).pose;
    store.getState().nudgeFree(id, 0, 0.05);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'too-far' });
    expect(ottomanOf(store).pose).toEqual(pose);
    // Diagonal: 1.5 m beside and 1.5 m in front of the corner is > 2 m.
    store.getState().moveFree(id, 'right');
    store.getState().nudgeFree(id, 1.25, 0);
    expect(notice(store)).toBeNull();
    store.getState().nudgeFree(id, 0, 3);
    expect(notice(store)).toEqual({ kind: 'refused', reason: 'too-far' });
  });

  it('in a left L, "Öne" (and left/right) put the ottoman clear of every seat', () => {
    const base = ottomanView();
    const leftL = buildConfiguratorData({
      ...base,
      payload: payload({
        modules: [...(base.payload as { modules: unknown[] }).modules, mod('corner-r', 'CORNER_SOFA_RIGHT', 2.2, 1.0)],
        presets: [{ key: 'l-left', labelTr: 'L sol', shape: 'L_LEFT', chain: ['corner-r', 'laf-loveseat'] }],
      }),
      mapping: [...base.mapping, mappingRow('corner-r', 'dove')],
    })!;
    expect(leftL).not.toBeNull();
    const store = createModularConfiguratorStore(leftL, {}, counterIds());
    expect(store.getState().draft.modules.map((m) => m.moduleKey)).toEqual(['corner-r', 'laf-loveseat']);
    store.getState().addFree('footrest');
    const id = freeOf(store.getState().draft)[0]!.itemId;
    for (const direction of ['left', 'right', 'front'] as const) {
      store.getState().moveFree(id, direction);
      expect(notice(store), direction).toBeNull();
      expect(selfOverlaps(compositionBounds(store.getState().draft, leftL.rev)!), direction).toEqual([]);
    }
  });
});
