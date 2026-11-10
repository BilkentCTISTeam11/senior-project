import { beforeEach, describe, expect, it } from 'vitest';
import { countedPlacements } from '@keyif/scene-engine';
import type { Composition, PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { loadScene, product, room, sceneOf, state } from './recessTestKit';
import { groupMemberIds } from './modularEditing';
import { placeDecision } from './usePlaceProduct';

/**
 * MOD-1a §6 (web, minimal): the editor keeps compositions intact but does not edit them yet. A member is never snapped or
 * clamped on its own, the counters count a valid composition once. MOD-3b: the build declares `modular-v1`, so such a design
 * opens for editing (the group editing itself is `editor.modular.store.test.ts`).
 */
const seat = product('seat', { anchorType: 'FLOOR', width: 0.8, depth: 0.6, height: 0.8 });
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const floorItem = (id: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'seat', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR',
  origin: 'MANUAL', ...extra,
});
/** A structurally valid two-member chain at (2, 2) (the catalogue-free checks the counters use). */
const composition: Composition = {
  id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'k0',
  position: { x: 2, z: 2 }, rotationY: 0,
  modules: [{ itemId: 'k0', moduleKey: 'seat' }, { itemId: 'k1', moduleKey: 'seat', attach: { toItemId: 'k0', toConnector: 'r', connector: 'l' } }],
};
const sofa = (): SceneDocument => ({
  ...sceneOf([
    floorItem('k0', 2, 2, { compositionId: 'c1' }),
    floorItem('k1', 2.8, 2, { compositionId: 'c1' }),
    floorItem('lamp', 4, 4, { productId: 'chair' }),
  ]),
  compositions: [composition],
});

beforeEach(() => loadScene(sofa(), [seat, chair]));

describe('settleOnFloor skips composition members (MOD-1a §3.3, MOD-3b)', () => {
  it('a member is never snapped or clamped on its own: a move goes to its group (read-only here, no catalogue), so it stays', () => {
    state().moveItem('k1', { x: 5.95, y: 0, z: 2 }, undefined, { snap: true });
    expect(state().scene!.items.find((i) => i.id === 'k1')!.position).toEqual({ x: 2.8, y: 0, z: 2 });
    expect(state().placementNotice).toBe('editor.modular.readOnlyGroup');
  });

  it('an ordinary floor item is still clamped inside the room', () => {
    state().moveItem('lamp', { x: 6.5, y: 0, z: 4 });
    expect(state().scene!.items.find((i) => i.id === 'lamp')!.position.x).toBeCloseTo(6 - 0.25, 6);
  });
});

describe('counters (MOD-1a §6)', () => {
  it('a valid composition counts as one placement in the counters and the place guard', () => {
    const scene = state().scene!;
    expect(scene.compositions).toEqual([composition]);
    expect(countedPlacements(scene, room)).toBe(2);
    // The place guard (usePlaceProduct, CatalogSheet) sees 2 of 3: one more fits; at a limit of 2 it does not.
    expect(placeDecision(chair, countedPlacements(scene, room), 3)).toBe('place');
    expect(placeDecision(chair, countedPlacements(scene, room), 2)).toBe('quota');
  });

  it('a structurally invalid composition counts each member', () => {
    const broken = { ...sofa(), compositions: [{ ...composition, anchorItemId: 'missing' }] };
    expect(countedPlacements(broken, room)).toBe(3);
  });
});

describe('capability (MOD-3b §3.1)', () => {
  it('the build declares modular-v1, so a scene with a composition record or a member opens for editing', () => {
    expect(SUPPORTED_SCENE_CAPABILITIES).toContain('modular-v1');
    expect(missingSceneCapabilities({ ...sceneOf([]), compositions: [composition] })).toEqual([]);
    expect(missingSceneCapabilities({ ...sceneOf([floorItem('k0', 1, 1, { compositionId: 'c1' })]) })).toEqual([]);
    expect(missingSceneCapabilities(sceneOf([floorItem('k0', 1, 1)]))).toEqual([]);
  });
});

describe('groupMemberIds (MOD-FIX-01 B: the group outline)', () => {
  it('lists the members the group record names, and nothing without a selected group', () => {
    expect([...groupMemberIds(sofa(), 'c1')].sort()).toEqual(['k0', 'k1']);
    expect(groupMemberIds(sofa(), null).size).toBe(0);
    expect(groupMemberIds(sofa(), 'missing').size).toBe(0);
    expect(groupMemberIds(null, 'c1').size).toBe(0);
  });

  it('leaves out an item that only claims the group, and a listed module whose item names another group', () => {
    const scene = sofa();
    const claims = { ...scene, items: [...scene.items, floorItem('stray', 1, 1, { compositionId: 'c1' })] };
    expect(groupMemberIds(claims, 'c1').has('stray')).toBe(false);
    const moved = { ...scene, items: scene.items.map((i) => (i.id === 'k1' ? { ...i, compositionId: 'c2' } : i)) };
    expect([...groupMemberIds(moved, 'c1')]).toEqual(['k0']);
  });
});
