import { beforeEach, describe, expect, it } from 'vitest';
import { useEditorStore } from './editor.store';
import { guestProducts, guestRoom, guestScene, worldItems } from './guests.fixtures';
import type { Composition, PlacedItem } from '@keyif/scene-schema';
import { loadScene, product, sceneOf } from './recessTestKit';

const state = () => useEditorStore.getState();
const ids = () => state().scene!.items.map((i) => i.id).sort();
const load = (items: PlacedItem[] = worldItems()) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products: guestProducts });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
};

describe('removeItems (the chat remove card)', () => {
  beforeEach(() => load());
  it('removes several items and the guests resting on them as ONE undo step, and undo restores all of it', () => {
    const before = state().scene;
    const past = state().past.length;
    expect(state().removeItems(['table', 'sofa'])).toEqual({ ok: true, removed: 4 });
    expect(ids()).toEqual(['wardrobe']);
    expect(state().past).toHaveLength(past + 1);
    state().undo();
    expect(state().scene).toBe(before);
  });
  it('lists a guest given together with its host once, and removes a lone guest on its own', () => {
    expect(state().removeItems(['vase1', 'table'])).toEqual({ ok: true, removed: 2 });
    load();
    expect(state().removeItems(['cushion1'])).toEqual({ ok: true, removed: 1 });
    expect(ids()).toEqual(['sofa', 'table', 'vase1', 'wardrobe']);
  });
  it('refuses a missing id and changes nothing', () => {
    const before = state().scene; const past = state().past.length;
    expect(state().removeItems(['table', 'gone'])).toEqual({ ok: false, reason: 'assistant.design.itemMissing' });
    expect(state().removeItems([])).toEqual({ ok: false, reason: 'assistant.design.itemMissing' });
    expect(state().scene).toBe(before); expect(state().past).toHaveLength(past);
  });
  it('refuses a member of a modular group, which leaves through its own dialog', () => {
    const seat = product('seat', { anchorType: 'FLOOR', width: 0.8, depth: 0.6, height: 0.8 });
    const floorItem = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: 'seat', variantId: null, assetVersion: 1, position: { x, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra });
    const composition: Composition = { id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'k0', position: { x: 2, z: 2 }, rotationY: 0,
      modules: [{ itemId: 'k0', moduleKey: 'seat' }, { itemId: 'k1', moduleKey: 'seat', attach: { toItemId: 'k0', toConnector: 'r', connector: 'l' } }] };
    loadScene({ ...sceneOf([floorItem('k0', 2, { compositionId: 'c1' }), floorItem('k1', 2.8, { compositionId: 'c1' }), floorItem('lamp', 4)]), compositions: [composition] }, [seat]);
    const before = state().scene; const past = state().past.length;
    expect(state().removeItems(['lamp', 'k1'])).toEqual({ ok: false, reason: 'assistant.design.removeModular' });
    expect(state().scene).toBe(before); expect(state().past).toHaveLength(past);
  });
  it('clears a selection that pointed at a removed guest, and keeps removeItem behaving as before', () => {
    state().select('vase1');
    state().removeItems(['table']);
    expect(state().selectedId).toBeNull();
    load();
    state().removeItem('sofa');
    expect(ids()).toEqual(['table', 'vase1', 'wardrobe']);
  });
});
