import { describe, expect, it } from 'vitest';
import { compositionFreeModules, compositionFromChain, compositionToChain, withFreeModules } from '@keyif/scene-engine';
import { counterIds } from '../configurator/modular.logic';
import { state } from './recessTestKit';
import { compOf, data, guestOn, issueCodes, loadGroup, rev, sceneItem, storedGroupWithOttoman } from './modularStore.fixtures';

/**
 * MOD-7 7b-1 (web store safety): a free member (the `footrest` ottoman `o1`) is never lost or corrupted by the store's group
 * paths: load, rotate (MOD-FIX-01 D series), nudge, Modülü çıkar (anchor, ottoman) and Yeniden yapılandır.
 */
const at = (id: string) => ({ x: sceneItem(id).position.x, z: sceneItem(id).position.z, r: sceneItem(id).rotationY });
/** Poses are stored rounded to 1 mm, so each re-base may shift an ottoman by up to ~0.7 mm: `tolerance` defaults to 1.5 mm. */
const expectAt = (id: string, p: { x: number; z: number; r: number }, tolerance = 0.0015) => {
  expect(Math.abs(sceneItem(id).position.x - p.x)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(sceneItem(id).position.z - p.z)).toBeLessThanOrEqual(tolerance);
  expect(Math.cos(sceneItem(id).rotationY)).toBeCloseTo(Math.cos(p.r), 6);
};

describe('MOD-7 7b-1 free members in the editor store', () => {
  it('a stored group with an ottoman loads without a BLOCK and the ottoman is in front of the sofa', () => {
    loadGroup(storedGroupWithOttoman().scene);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK'))).toEqual([]);
    expect(sceneItem('o1').position.z).toBeGreaterThan(sceneItem('m1').position.z + 0.5);
  });

  it('four quarter turns return every member, the ottoman included, exactly; a nudge carries the ottoman', () => {
    loadGroup(storedGroupWithOttoman({ at: { x: 1.8, z: 1.4 } }).scene);
    const before = ['m0', 'm1', 'm2', 'o1'].map((id) => [id, at(id)] as const);
    for (let i = 0; i < 4; i++) expect(state().rotateCompositionBy(90, 'c1').ok).toBe(true);
    for (const [id, p] of before) expectAt(id, p, 1e-6);
    expect(compOf()!.modules.find((m) => m.itemId === 'o1')!.pose).toBeDefined();
    const o = at('o1');
    expect(state().nudgeComposition(0.2, 0, 'c1').ok).toBe(true);
    expectAt('o1', { ...o, x: o.x + 0.2 }, 1e-6);
  });

  it('removing the anchor keeps the ottoman where it stands (pose re-based); removing the ottoman only removes it', () => {
    loadGroup(storedGroupWithOttoman().scene);
    const o = at('o1');
    expect(state().removeModuleFromComposition('m0').ok).toBe(true);
    expect(compOf()!.anchorItemId).toBe('m1');
    expectAt('o1', o);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    const m1 = at('m1');
    expect(state().removeModuleFromComposition('o1').ok).toBe(true);
    expect(compOf()!.modules.map((m) => m.itemId)).toEqual(['m1', 'm2']);
    expectAt('m1', m1, 1e-9);
  });

  it('a guest on the ottoman rides a group move', () => {
    const stored = storedGroupWithOttoman();
    const lamp = guestOn('g1', 'o1', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    expect(state().nudgeComposition(0.3, 0, 'c1').ok).toBe(true);
    expect(sceneItem('g1').position.x).toBeCloseTo(lamp.position.x + 0.3, 6);
  });

  it('Yeniden yapılandır with the sheet draft (chain + free modules) keeps the ottoman: same id, same place, kept anchor', () => {
    // The anchor is the middle module and the group is turned, so the draft's anchor (the chain head) differs from the kept one.
    loadGroup(storedGroupWithOttoman({ anchor: 'm1', rotationY: 0.4, at: { x: 2.6, z: 2 } }).scene);
    const old = compOf()!;
    const before = ['m0', 'm1', 'm2', 'o1'].map((id) => [id, at(id)] as const);
    const ids = counterIds('d');
    const built = compositionFromChain(rev, compositionToChain(old, rev)!, old.finishKey, data.mapping, ids);
    if (!built.ok) throw new Error(built.reason);
    const draft = withFreeModules(built.comp, rev, compositionFreeModules(old, rev)!, data.mapping, ids)!.comp;
    expect(state().applyReconfigure('c1', draft).ok).toBe(true);
    expect(compOf()!.anchorItemId).toBe('m1');
    expect(compOf()!.modules.map((m) => m.itemId).sort()).toEqual(['m0', 'm1', 'm2', 'o1']);
    for (const [id, p] of before) expectAt(id, p);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK'))).toEqual([]);
  });

  it('a reconfigure draft without the ottoman removes it (the configurator decides; nothing is corrupted)', () => {
    loadGroup(storedGroupWithOttoman().scene);
    const old = compOf()!;
    const built = compositionFromChain(rev, compositionToChain(old, rev)!, old.finishKey, data.mapping, counterIds('d'));
    if (!built.ok) throw new Error(built.reason);
    expect(state().applyReconfigure('c1', built.comp).ok).toBe(true);
    expect(state().scene!.items.some((i) => i.id === 'o1')).toBe(false);
    expect(compOf()!.modules.every((m) => m.pose === undefined)).toBe(true);
  });
});
