import { beforeEach, describe, expect, it } from 'vitest';
import { convexPolygonsOverlap, footprintCorners } from '@keyif/scene-engine';
import { computeReplacement, useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import {
  cushionProduct, guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct, vase2Product, vaseProduct,
  worldItems,
} from './guests.fixtures';
import type { PlacedItem } from '@keyif/scene-schema';

const state = () => useEditorStore.getState();
const load = (items: PlacedItem[] = worldItems(), extra: { readOnly?: boolean } = {}) => {
  state().load({
    designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products: guestProducts, ...extra,
  });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
};
const guestIds = (hostId: string) => guestsOf(state().scene!, hostId).map((g) => g.id);
const box = (item: PlacedItem, w: number, d: number) => footprintCorners({ cx: item.position.x, cz: item.position.z, width: w, depth: d, rotationY: 0 });

describe('task 66-A: the "Üzerindekiler" sheet and the store', () => {
  beforeEach(() => load());

  it('opens the list on a host (selecting it) and a row pick selects the guest and closes the sheet', () => {
    state().openGuestList('table');
    expect(state().sheet).toBe('guests');
    expect(state().selectedId).toBe('table');
    state().select('vase1');
    expect(state().sheet).toBeNull();
    expect(state().selectedId).toBe('vase1');
  });

  it('keeps the sheet open when the selection moves to another host and closes it on a non-host', () => {
    state().openGuestList('table');
    state().select('sofa');
    expect(state().sheet).toBe('guests');
    state().select('wardrobe'); // carries nothing and has no guests
    expect(state().sheet).toBeNull();
    state().openGuestList('table');
    state().select(null);
    expect(state().sheet).toBeNull();
  });

  it('closes when the host goes away (delete, or undo of its creation)', () => {
    state().openGuestList('table');
    state().removeItem('table');
    expect(state().sheet).toBeNull();
    load();
    state().commit((s) => ({ ...s, items: [...s.items, placed('table2', tableProduct.id, { position: { x: 5, y: 0, z: 5 } })] }));
    state().openGuestList('table2');
    expect(state().sheet).toBe('guests');
    state().undo();
    expect(state().sheet).toBeNull();
  });

  it('removes one guest from a row: one undo entry, the list stays open and updates', () => {
    state().openGuestList('table');
    const past = state().past.length;
    state().requestRemoveItem('vase1');
    expect(state().deleteTarget).toBeNull(); // a guest that carries nothing needs no confirm
    expect(guestIds('table')).toEqual([]);
    expect(state().sheet).toBe('guests');
    expect(state().past.length).toBe(past + 1);
    state().undo();
    expect(guestIds('table')).toEqual(['vase1']);
    expect(state().sheet).toBe('guests');
  });

  describe('replace from a row', () => {
    it('keeps the host and reopens the list when the replace finishes', () => {
      state().openGuestList('table');
      state().startGuestReplace('vase1');
      expect(state().sheet).toBe('catalog');
      expect(state().replaceTarget).toEqual({ kind: 'item', id: 'vase1' });
      expect(state().replaceItem('vase1', vase2Product)).toEqual({ ok: true, value: undefined });
      state().openSheet(null); // what the catalogue's onClose does
      expect(state().sheet).toBe('guests');
      expect(state().selectedId).toBe('table');
      expect(state().replaceTarget).toBeNull();
      expect(state().scene!.items.find((i) => i.id === 'vase1')).toMatchObject({ productId: 'vase2-p', parentItemId: 'table', anchor: 'SURFACE' });
      expect(state().guestListReturn).toBeNull();
    });

    it('reopens the list when the catalogue is cancelled too, and honours no stale marker afterwards', () => {
      state().openGuestList('table');
      state().startGuestReplace('vase1');
      state().openSheet(null);
      expect(state().sheet).toBe('guests');
      // A toolbar replace of the same guest, later, closes to nothing.
      state().select('vase1');
      state().startReplace('vase1');
      state().openSheet(null);
      expect(state().sheet).toBeNull();
    });

    it('goes elsewhere when another sheet is opened from the catalogue', () => {
      state().openGuestList('table');
      state().startGuestReplace('vase1');
      state().openSheet('cost');
      expect(state().sheet).toBe('cost');
      state().openSheet(null);
      expect(state().sheet).toBeNull();
    });

    it('refuses a replacement the host does not accept (a vase for a cushion on a sofa)', () => {
      const before = state().scene;
      state().openGuestList('sofa');
      state().startGuestReplace('cushion1');
      expect(state().replaceItem('cushion1', vaseProduct)).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
      expect(state().scene).toBe(before);
      // The same pure function the AI review trial-swaps through.
      expect(computeReplacement(guestRoom, before!, state().products, 'cushion1', vaseProduct)).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
      expect(computeReplacement(guestRoom, before!, state().products, 'cushion1', { ...cushionProduct, id: 'cushion2-p' }).ok).toBe(true);
      // A table accepts both.
      expect(computeReplacement(guestRoom, before!, state().products, 'vase1', cushionProduct).ok).toBe(true);
    });
  });

  describe('add on top', () => {
    it('places a product on this host at the table-top height, marks the row and keeps the list open', () => {
      state().openGuestList('table');
      const past = state().past.length;
      const result = state().addOnTop('table', vase2Product);
      expect(result.ok).toBe(true);
      const id = (result as { value: string }).value;
      const guest = state().scene!.items.find((i) => i.id === id)!;
      expect(guest).toMatchObject({ anchor: 'SURFACE', parentItemId: 'table', productId: 'vase2-p' });
      expect(guest.position.y).toBeCloseTo(0.75);
      expect(state().guestMarkId).toBe(id);
      expect(state().sheet).toBe('guests');
      expect(state().past.length).toBe(past + 1);
      expect(state().products['vase2-p']).toBeDefined();
      // Clear of the vase that was already there.
      const vase1 = state().scene!.items.find((i) => i.id === 'vase1')!;
      expect(convexPolygonsOverlap(box(guest, 0.25, 0.25), box(vase1, 0.2, 0.2))).toBe(false);
      expect(state().validation!.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
      state().undo();
      expect(guestIds('table')).toEqual(['vase1']);
    });

    it('puts a cushion on the seat plane of an empty sofa and the next one beside it', () => {
      load([placed('sofa', sofaProduct.id)]);
      const a = state().addOnTop('sofa', cushionProduct);
      const b = state().addOnTop('sofa', cushionProduct);
      expect(a.ok && b.ok).toBe(true);
      const [first, second] = guestsOf(state().scene!, 'sofa');
      expect(first!.position.y).toBeCloseTo(0.42);
      expect(second!.position.y).toBeCloseTo(0.42);
      expect(convexPolygonsOverlap(box(first!, 0.45, 0.15), box(second!, 0.45, 0.15))).toBe(false);
      expect(state().validation!.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    });

    it('refuses what the host does not accept, and adds nothing', () => {
      const before = state().scene;
      expect(state().addOnTop('sofa', vaseProduct)).toEqual({ ok: false, reason: 'editor.guests.notAccepted' });
      expect(state().addOnTop('wardrobe', cushionProduct)).toEqual({ ok: false, reason: 'editor.guests.notAccepted' });
      expect(state().addOnTop('vase1', vaseProduct)).toEqual({ ok: false, reason: 'editor.surface.noHost' }); // a guest is no host
      expect(state().scene).toBe(before);
    });

    it('refuses without room (the top is full) and over the placement quota', () => {
      let result = state().addOnTop('table', vaseProduct);
      let added = 0;
      while (result.ok && added < 100) {
        added++;
        result = state().addOnTop('table', vaseProduct);
      }
      expect(added).toBeGreaterThanOrEqual(8);
      expect(result).toEqual({ ok: false, reason: 'editor.guests.noSpot' });
      const count = state().scene!.items.length;
      expect(state().scene!.items.filter((i) => i.parentItemId === 'table')).toHaveLength(added + 1);
      // Pairwise clear of each other.
      const guests = guestsOf(state().scene!, 'table');
      for (let i = 0; i < guests.length; i++)
        for (let j = i + 1; j < guests.length; j++)
          expect(convexPolygonsOverlap(box(guests[i]!, 0.2, 0.2), box(guests[j]!, 0.2, 0.2)), `${i}/${j}`).toBe(false);
      // Quota: a limit at the count refuses before anything else.
      useEditorStore.setState({ placementLimit: count });
      expect(state().addOnTop('table', vaseProduct)).toEqual({ ok: false, reason: 'editor.placementLimit' });
      useEditorStore.setState({ placementLimit: undefined });
      expect(state().addOnTop('table', vaseProduct)).toEqual({ ok: false, reason: 'editor.guests.limitUnknown' });
      expect(state().scene!.items).toHaveLength(count);
    });

    it('refuses a product without a 3D model', () => {
      expect(state().addOnTop('table', { ...vaseProduct, asset: null })).toEqual({ ok: false, reason: 'editor.no3dModel' });
    });

    it('the catalogue add opened from the list returns to it with the new row marked', () => {
      state().openGuestList('table');
      state().startAddOnTop('table');
      expect(state().sheet).toBe('catalog');
      expect(state().addOnTopHostId).toBe('table');
      const result = state().addOnTop('table', vase2Product);
      state().openSheet(null); // the catalogue's onClose
      expect(state().sheet).toBe('guests');
      expect(state().selectedId).toBe('table');
      expect(state().addOnTopHostId).toBeNull();
      expect(state().guestMarkId).toBe((result as { value: string }).value);
    });

    it('cancelling the add catalogue returns to the list', () => {
      state().openGuestList('table');
      state().startAddOnTop('table');
      state().openSheet(null);
      expect(state().sheet).toBe('guests');
    });
  });
});

describe('task 66-A: read-only', () => {
  it('opens no sheet and adds nothing', () => {
    load(worldItems(), { readOnly: true });
    const before = state().scene;
    state().select('table');
    expect(state().selectedId).toBeNull(); // nothing is selectable, so no toolbar and no button
    state().openGuestList('table');
    state().openSheet('guests');
    expect(state().sheet).toBeNull();
    state().addOnTop('table', vaseProduct);
    expect(state().scene).toBe(before);
  });
});
