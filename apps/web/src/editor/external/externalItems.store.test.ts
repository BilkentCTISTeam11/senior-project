import { beforeEach, describe, expect, it } from 'vitest';
import { wallsOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type SceneDocument } from '@keyif/scene-schema';
import { costOf } from '../costOf';
import { computeReplacement, dimsOf, useEditorStore } from '../editor.store';
import { editorProductIds } from '../surfaceProducts';
import { catalogueSofa, EXT_ID, externalItem, externalRoom, externalRow, GONE_ID, placedItem, sceneWith } from './external.fixtures';
import { externalEditorProduct, externalEditorProducts } from './externalItems';

const state = () => useEditorStore.getState();
const load = (scene: SceneDocument = sceneWith(), rows = [externalRow()]) => {
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: externalRoom, scene, products: [catalogueSofa, ...externalEditorProducts(scene, rows, 'Platform dışı ürün')] });
  useEditorStore.setState({ placementLimit: null });
};
beforeEach(() => load());

describe('the EditorProduct of an off-platform product (PRO-V1-8)', () => {
  it('asks for the photo of the box under an address of its own, never the one the card already put in the browser cache', () => {
    expect(externalEditorProduct(externalRow({ photoUrl: 'https://cdn.test/p.webp' })).thumbnailUrl).toBe('https://cdn.test/p.webp?texture');
    expect(externalEditorProduct(externalRow({ photoUrl: null })).thumbnailUrl).toBeNull();
  });
  it('takes the row where there is one: size, anchor, overlap rules and photo, without a model or a page', () => {
    const product = externalEditorProduct(externalRow({ photoUrl: 'https://cdn.test/p.webp' }));
    expect(product).toMatchObject({ id: EXT_ID, name: 'Mermer sehpa', width: 1.2, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'masa', thumbnailUrl: 'https://cdn.test/p.webp?texture', asset: null, slug: '' });
    expect(dimsOf({ [EXT_ID]: product }).get(EXT_ID)).toMatchObject({ width: 1.2, depth: 0.6, height: 0.4, categorySlug: 'masa' });
  });
  it('falls back to the block of the item for a deleted product, and skips an item with neither', () => {
    const scene = sceneWith(externalItem('a', 1, 1, GONE_ID), externalItem('b', 3, 3), placedItem('c', 'external:broken', 2, 2), placedItem('s', 'sofa', 4, 4));
    const products = externalEditorProducts(scene, [externalRow({ width: 2 })], 'Platform dışı ürün');
    expect(products.map((p) => [p.id, p.name, p.width, p.external!.row?.id ?? null])).toEqual([
      [GONE_ID, 'Platform dışı ürün', 1.2, null],
      [EXT_ID, 'Mermer sehpa', 2, externalRow().id],
    ]);
  });
  it('is never asked of the catalogue', () => {
    expect(editorProductIds(sceneWith(externalItem('a', 1, 1), placedItem('s', 'sofa', 4, 4)), externalRoom)).toEqual(['sofa']);
  });
});

describe('placing', () => {
  it('adds the item with its size block, selects it and leaves nothing to block a save', () => {
    const result = state().addExternalItem(externalEditorProduct(externalRow()));
    expect(result.ok).toBe(true);
    const [item] = state().scene!.items;
    expect(item).toMatchObject({ productId: EXT_ID, assetVersion: 1, anchor: 'FLOOR', external: { kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 } });
    expect(state().selectedId).toBe(item!.id);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(state().dirty).toBe(true);
    state().undo();
    expect(state().scene!.items).toEqual([]);
  });
  it('refuses at the plan limit, when it is taller than the room and when no wall is long enough', () => {
    useEditorStore.setState({ placementLimit: 0 });
    expect(state().addExternalItem(externalEditorProduct(externalRow()))).toEqual({ ok: false, reason: 'editor.placementLimit' });
    useEditorStore.setState({ placementLimit: null });
    expect(state().addExternalItem(externalEditorProduct(externalRow({ height: 3 })))).toEqual({ ok: false, reason: 'editor.tooTallForRoom' });
    expect(state().addExternalItem(externalEditorProduct(externalRow({ kind: 'GENERAL', anchor: 'WALL', width: 7 })))).toEqual({ ok: false, reason: 'editor.mount.noWall' });
    expect(state().scene!.items).toEqual([]);
  });
  it('hangs a wall product on a wall and a ceiling product under the ceiling', () => {
    state().addExternalItem(externalEditorProduct(externalRow({ kind: 'GENERAL', anchor: 'WALL', width: 0.8, depth: 0.05, height: 1 })));
    expect(state().scene!.items[0]).toMatchObject({ anchor: 'WALL', wallIndex: expect.any(Number) });
    load();
    state().addExternalItem(externalEditorProduct(externalRow({ kind: 'GENERAL', anchor: 'CEILING', width: 0.5, depth: 0.5, height: 0.3 })));
    expect(state().scene!.items[0]!.position.y).toBeCloseTo(2.4);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
  it('hangs a wall product on a wall it fits, not on the first one', () => {
    // Wall 0 of a 3 x 5 m room is 3 m long.
    const room = { ...externalRoom, floorPolygon: rectangularRoomPolygon(3, 5) };
    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: sceneWith(), products: [] });
    useEditorStore.setState({ placementLimit: null });
    const add = () => state().addExternalItem(externalEditorProduct(externalRow({ kind: 'GENERAL', anchor: 'WALL', width: 4, depth: 0.05, height: 1 })));
    expect(add().ok).toBe(true);
    const [item] = state().scene!.items;
    const wall = wallsOf(room.floorPolygon)[item!.wallIndex!]!;
    expect(wall.length).toBeCloseTo(5);
    // Flat on that wall, facing the room.
    expect(Math.min(item!.position.x, 3 - item!.position.x)).toBeCloseTo(0.025);
    expect(Math.sin(item!.rotationY)).toBeCloseTo(wall.inwardNormal[0]);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
  it('does nothing in a read-only view', () => {
    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: externalRoom, scene: sceneWith(), products: [], readOnly: true });
    // Every mutation of a read-only store is a no-op that answers nothing.
    expect(state().addExternalItem(externalEditorProduct(externalRow()))).toBeUndefined();
    expect(state().scene!.items).toEqual([]);
  });
});

describe('working with a placed one', () => {
  it('duplicates it with its block, also once the product is deleted; the plan limit still counts', () => {
    load(sceneWith(externalItem('a', 1.5, 1.5, GONE_ID)));
    const copy = state().duplicateItem('a');
    expect(copy.ok).toBe(true);
    expect(state().scene!.items).toHaveLength(2);
    expect(state().scene!.items[1]).toMatchObject({ productId: GONE_ID, external: { width: 1.2 } });
    useEditorStore.setState({ placementLimit: 2 });
    expect(state().duplicateItem('a')).toMatchObject({ ok: false, reason: 'QUOTA' });
  });
  it('loses the block when a catalogue product takes its place', () => {
    const scene = sceneWith(externalItem('a', 2, 2));
    load(scene);
    const swapped = computeReplacement(externalRoom, scene, state().products, 'a', catalogueSofa);
    expect(swapped.ok && swapped.value.items[0]).toMatchObject({ productId: 'sofa' });
    expect(swapped.ok && 'external' in swapped.value.items[0]!).toBe(false);
  });
  it('removes the items a save refused and says why', () => {
    load(sceneWith(externalItem('a', 2, 2), placedItem('s', 'sofa', 4, 4)));
    expect(state().dropRefusedExternal(['a', 'unknown'])).toBe(true);
    expect(state().scene!.items.map((i) => i.id)).toEqual(['s']);
    expect(state().placementNotice).toBe('editor.external.removed');
    expect(state().dropRefusedExternal(['s'])).toBe(false);
    expect(state().scene!.items).toHaveLength(1);
  });
});

describe('cost', () => {
  it('stands in its own group; the Renoda sums stay the same', () => {
    const products = { sofa: catalogueSofa, [EXT_ID]: externalEditorProduct(externalRow()) };
    const plain = costOf(sceneWith(placedItem('s', 'sofa', 4, 4)), products);
    const both = costOf(sceneWith(placedItem('s', 'sofa', 4, 4), externalItem('a', 1, 1), externalItem('b', 1, 3), externalItem('c', 3, 1, GONE_ID)), products);
    const { external, ...rest } = both;
    expect(rest).toEqual(plain);
    expect(external).toEqual({
      lines: [
        { productId: EXT_ID, name: 'Mermer sehpa', quantity: 2, unitPrice: 12500, total: 25000 },
        { productId: GONE_ID, name: null, quantity: 1, unitPrice: null, total: null },
      ],
      subtotal: 25000,
      unpricedCount: 1,
    });
    expect('external' in plain).toBe(false);
  });
});
