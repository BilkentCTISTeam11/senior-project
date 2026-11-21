import { beforeEach, describe, expect, it } from 'vitest';
import { useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import {
  cushionProduct, guestOf, guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct, vase2Product, vaseGrey, vaseProduct,
  vaseRed, wallCabinetProduct, worldItems,
} from './guests.fixtures';
import { counter, guestItem, hostItem, loadScene, room as recessRoom, sceneOf, sink, state as recessState } from './recessTestKit';
import type { PlacedItem } from '@keyif/scene-schema';

const state = () => useEditorStore.getState();
const load = (items: PlacedItem[] = worldItems(), products = guestProducts) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT', aiPhase: 'idle' });
};
const blocks = () => state().validation!.issues.filter((i) => i.severity === 'BLOCK');

describe('task 66-A review: addOnTop on other hosts validates clean', () => {
  it('a rotated host: guests turn with it and nothing blocks', () => {
    load([placed('table', tableProduct.id, { rotationY: 0.7 })]);
    for (let i = 0; i < 3; i++) expect(state().addOnTop('table', vaseProduct).ok).toBe(true);
    const guests = guestsOf(state().scene!, 'table');
    expect(guests).toHaveLength(3);
    for (const g of guests) expect(g.rotationY).toBeCloseTo(0.7);
    expect(blocks()).toEqual([]);
  });

  it('a WALL host (a wall shelf): the guest rests on its top and nothing blocks', () => {
    load([], [...guestProducts, wallCabinetProduct]);
    expect(state().addItem(wallCabinetProduct).ok).toBe(true);
    const shelf = state().scene!.items[0]!;
    expect(shelf.anchor).toBe('WALL');
    const result = state().addOnTop(shelf.id, vaseProduct);
    expect(result.ok).toBe(true);
    const guest = state().scene!.items.find((i) => i.parentItemId === shelf.id)!;
    expect(guest.position.y).toBeCloseTo(shelf.position.y + 0.4);
    expect(blocks()).toEqual([]);
  });

  it('a recessed guest goes through the recess spot search and validates clean', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()], recessRoom);
    useEditorStore.setState({ placementLimit: null });
    const first = recessState().addOnTop('host', sink());
    expect(first.ok).toBe(true);
    const guest = recessState().scene!.items.find((i) => i.parentItemId === 'host')!;
    expect(guest.position.y).toBeCloseTo(0.9 - 0.2); // the host top minus the recess depth
    const second = recessState().addOnTop('host', sink());
    expect(second.ok).toBe(true);
    expect(recessState().scene!.items.filter((i) => i.parentItemId === 'host')).toHaveLength(2);
    expect(recessState().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    void guestItem;
  });

  it('refuses a spot when a sibling guest has no dims in the product cache', () => {
    load();
    useEditorStore.setState({ products: Object.fromEntries(Object.entries(state().products).filter(([id]) => id !== vaseProduct.id)) });
    const before = state().scene;
    expect(state().addOnTop('table', vase2Product)).toEqual({ ok: false, reason: 'editor.guests.noSpot' });
    expect(state().scene).toBe(before);
  });

  it('answers with a real copy key for a missing host, never a raw code', () => {
    load();
    expect(state().addOnTop('ghost', vaseProduct)).toEqual({ ok: false, reason: 'editor.guests.notFound' });
  });
});

describe('task 66-A review: replacing within the guest\'s own category', () => {
  const legacy = () => [placed('sofa', sofaProduct.id), guestOf('legacy', vaseProduct.id, 'sofa', 3, 0.42, 3)];
  const withFamily = [...guestProducts, vaseGrey, vaseRed];

  it('swapFamilyMember on a guest passes for a sibling of the same category, even on a legacy guest the host would not accept', () => {
    load([placed('sofa', sofaProduct.id), guestOf('legacy', vaseGrey.id, 'sofa', 3, 0.42, 3)], withFamily);
    expect(state().swapFamilyMember('legacy', vaseRed, vaseGrey)).toEqual({ ok: true, value: undefined });
    expect(state().scene!.items.find((i) => i.id === 'legacy')).toMatchObject({ productId: 'vase-red', parentItemId: 'sofa' });
  });

  it('a legacy guest can be replaced by its own category but not by one the host rejects', () => {
    load(legacy());
    expect(state().replaceItem('legacy', vase2Product).ok).toBe(true); // same category: vazo-obje
    expect(state().replaceItem('legacy', cushionProduct).ok).toBe(true); // the sofa accepts a cushion
    load(legacy());
    // A host that accepts neither category refuses another category.
    load([placed('wardrobe', 'wardrobe-p'), guestOf('legacy', vaseProduct.id, 'wardrobe', 3, 1, 3)]);
    expect(state().replaceItem('legacy', cushionProduct)).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
    expect(state().replaceItem('legacy', vase2Product).ok).toBe(true);
  });
});

describe('task 66-A review: the list follows undo, the return marker follows the selection, the AI lock', () => {
  beforeEach(() => load());

  it('undo while the list is open keeps it open and updates the rows', () => {
    state().openGuestList('table');
    expect(state().addOnTop('table', vase2Product).ok).toBe(true);
    expect(guestsOf(state().scene!, 'table')).toHaveLength(2);
    state().undo();
    expect(state().sheet).toBe('guests');
    expect(guestsOf(state().scene!, 'table').map((g) => g.id)).toEqual(['vase1']);
  });

  it('tapping another item while the catalogue is open drops the return: closing it does not pull the selection back', () => {
    state().openGuestList('table');
    state().startAddOnTop('table');
    state().select('sofa');
    expect(state().guestListReturn).toBeNull();
    state().openSheet(null);
    expect(state().sheet).toBeNull();
    expect(state().selectedId).toBe('sofa');
    // Same for a replace.
    state().openGuestList('table');
    state().startGuestReplace('vase1');
    state().select(null);
    state().openSheet(null);
    expect(state().sheet).toBeNull();
    expect(state().selectedId).toBeNull();
    // Selecting the replaced guest itself keeps it.
    state().select('table');
    state().openGuestList('table');
    state().startGuestReplace('vase1');
    state().select('vase1');
    state().openSheet(null);
    expect(state().sheet).toBe('guests');
  });

  it('the catalogue can still be closed when an AI proposal arrives (the guard tests the requested sheet)', () => {
    state().openGuestList('table');
    state().startAddOnTop('table');
    useEditorStore.setState({ aiPhase: 'pending' });
    state().openSheet(null);
    expect(state().sheet).toBeNull();
    expect(state().guestListReturn).toBeNull();
    // ...while opening a panel other than the AI one or the cost summary stays refused.
    state().openSheet('guests');
    expect(state().sheet).toBeNull();
  });
});
