import { beforeEach, describe, expect, it } from 'vitest';
import { countedPlacements } from '@keyif/scene-engine';
import type { Composition, PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { loadScene, product, room, sceneOf, state } from './recessTestKit';
import { placeDecision } from './usePlaceProduct';

/**
 * MOD-1a §6 (web, minimal): the editor keeps compositions intact but does not edit them yet. A member is never snapped or
 * clamped on its own, the counters count a valid composition once, and a design holding one opens read-only (the
 * build does not declare `modular-v1` until MOD-3).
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

describe('settleOnFloor skips composition members (MOD-1a §3.3)', () => {
  it('a member dragged against or past a wall keeps the given position (no snap, no clamp) on the local floor', () => {
    state().moveItem('k1', { x: 5.95, y: 0, z: 2 }, undefined, { snap: true });
    expect(state().scene!.items.find((i) => i.id === 'k1')!.position).toEqual({ x: 5.95, y: 0, z: 2 });
    state().moveItem('k0', { x: 6.5, y: 0, z: 2 });
    expect(state().scene!.items.find((i) => i.id === 'k0')!.position).toEqual({ x: 6.5, y: 0, z: 2 });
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

describe('capability (MOD-1a §6)', () => {
  it('the build does not declare modular-v1, so a scene with only a composition record is detected as outdated', () => {
    expect(SUPPORTED_SCENE_CAPABILITIES).not.toContain('modular-v1');
    expect(missingSceneCapabilities({ ...sceneOf([]), compositions: [composition] })).toEqual(['modular-v1']);
    expect(missingSceneCapabilities({ ...sceneOf([floorItem('k0', 1, 1, { compositionId: 'c1' })]) })).toEqual(['modular-v1']);
    expect(missingSceneCapabilities(sceneOf([floorItem('k0', 1, 1)]))).toEqual([]);
  });
});
