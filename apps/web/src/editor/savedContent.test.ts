import { beforeEach, describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { differsFromSaved, sameContent } from './savedContent';
import { surfaceProduct } from './surfacePlacement.fixtures';

/** GENEL-15 (z8tj1hg571): undo and redo back to the saved design are not unsaved work. */
const state = () => useEditorStore.getState();
const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
} as never;
const item = (x: number) => ({ id: 'a', productId: 'p', variantId: null, assetVersion: 1, position: { x, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }) as never;
const move = (x: number) => state().commit((s) => ({ ...s, items: [item(x)] }));

beforeEach(() => state().load({ designId: 'd', roomId: 'r', name: 'D', version: 3, room, products: [], scene: { ...emptyScene('r'), items: [item(1)] } }));

describe('sameContent', () => {
  it('ignores key order and undefined keys, and sees every real difference', () => {
    expect(sameContent({ a: 1, b: [{ c: 2 }] }, { b: [{ c: 2, d: undefined }], a: 1 })).toBe(true);
    expect(sameContent({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(sameContent([1, 2], [2, 1])).toBe(false);
    expect(sameContent([1], [1, 2])).toBe(false);
    expect(sameContent([], {})).toBe(false);
    expect(sameContent(null, {})).toBe(false);
  });
  it('an unknown saved content always differs', () => {
    expect(differsFromSaved(null, state().scene, 'D')).toBe(true);
  });
});

describe('dirty after undo and redo', () => {
  it('undo to the loaded design is clean, redo is unsaved again', () => {
    move(2);
    expect(state().dirty).toBe(true);
    state().undo();
    expect(state().dirty).toBe(false);
    state().redo();
    expect(state().dirty).toBe(true);
  });
  it('the saved design is the last save, in both directions', () => {
    move(2);
    state().markSaved(4, state().scene!, { scene: state().scene!, name: 'D' }, 'd');
    state().undo();
    expect(state().dirty).toBe(true);
    state().redo();
    expect(state().dirty).toBe(false);
  });
  it('a set placed as several pieces (OC-42) is one step: undone it is clean, placed again it is unsaved', () => {
    const chair = surfaceProduct({ id: 'chair', slug: 'chair', name: 'Chair', width: 0.4, depth: 0.4, height: 0.8, asset: { id: 'm', version: 1, tier: 'TIER_1', glbUrl: '/chair.glb' } });
    const piece = (offsetX: number) => ({ product: chair, offsetX, offsetY: 0, offsetZ: 0, rotationDelta: 0 });
    expect(state().addBundle(surfaceProduct({ id: 'set', isBundle: true, asset: null, bundleMembers: [piece(-0.5), piece(0.5)] }), { x: 2.5, z: 2 }).ok).toBe(true);
    expect(state()).toMatchObject({ dirty: true, scene: { items: { length: 3 } } });
    state().undo();
    expect(state()).toMatchObject({ dirty: false, scene: { items: { length: 1 } } });
    state().redo();
    expect(state().dirty).toBe(true);
  });
  it('a renamed design stays unsaved after the undo', () => {
    move(2);
    state().setName('E');
    state().undo();
    expect(state().dirty).toBe(true);
  });
  it('a camera saved meanwhile stays unsaved after the undo', () => {
    move(2);
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, cameras: [{ id: 'c' }] as never } }));
    state().undo();
    expect(state().scene!.cameras).toHaveLength(1);
    expect(state().dirty).toBe(true);
  });
  it('an equal scene that is another object is clean too', () => {
    move(2);
    move(1);
    state().undo();
    state().undo();
    state().redo();
    state().redo();
    expect(state().scene!.items[0]!.position.x).toBe(1);
    expect(state().dirty).toBe(false);
  });
  it('undone while a save is running: the save brought the older step, so it is unsaved', () => {
    move(2);
    const sent = { scene: state().scene!, name: 'D' };
    state().undo();
    expect(state().dirty).toBe(false);
    state().markSaved(4, sent.scene, sent, 'd');
    expect(state().dirty).toBe(true);
  });
  it('a cancelled drag leaves a clean design clean, and unsaved work unsaved', () => {
    const drag = () => {
      state().setDragging(true, 1);
      state().commit((s) => ({ ...s, items: [item(3)] }), { transient: true });
      state().cancelDrag();
    };
    drag();
    expect(state().scene!.items[0]!.position.x).toBe(1);
    expect(state().dirty).toBe(false);
    move(2);
    drag();
    expect(state().dirty).toBe(true);
  });
});

it('a drag that ends where it began leaves a clean design clean', () => {
  state().setDragging(true, 1);
  state().commit((s) => ({ ...s, items: [item(3)] }), { transient: true });
  state().commit((s) => ({ ...s, items: [item(1)] }), { transient: true });
  state().setDragging(false, 1);
  expect(state().past).toHaveLength(0);
  expect(state().dirty).toBe(false);
});

describe('adoptDesignVersion', () => {
  it('takes the next version and counts as unsaved until the next save', () => {
    state().adoptDesignVersion(4);
    expect(state()).toMatchObject({ version: 4, dirty: true });
    move(2);
    state().undo();
    expect(state().dirty).toBe(true); // what the server holds now is not known here
  });
  it('refuses a jump: another device saved in between, and the next save must be a conflict', () => {
    state().adoptDesignVersion(5);
    expect(state().version).toBe(3);
    state().adoptDesignVersion(2);
    expect(state().version).toBe(3);
  });
});
