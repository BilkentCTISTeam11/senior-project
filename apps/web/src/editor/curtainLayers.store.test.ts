/**
 * CV2-21 (21a): the editor keeps a front-layer curtain on its own line through load, relevelForRoom, drag along the rail, replace and
 * hangCurtains, and clears a slot in the same undo step as the curtain it names (`pruneCurtainLayers` in commit).
 */
import { describe, expect, it } from 'vitest';
import { curtainOnRail, railHeight, wallsOf } from '@keyif/scene-engine';
import { type CurtainRail, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { curtainOf, curtainProducts, emptySceneOf, roomWith } from './windowRailStoreScenario';
import { findDuplicatePlacement, hangCurtains, relevelForRoom, useEditorStore } from './editor.store';

const window1 = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
const room = roomWith([window1]);
const wall = wallsOf(room.floorPolygon)[0]!;
const products = curtainProducts();
const WIDTH = 1.4;
const rail: CurtainRail = { id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.45, mount: 'WALL', layers: [{ itemId: 'back' }, { itemId: 'front' }] };
const railH = railHeight(rail, room);
const hung = (id: string, layer: number): PlacedItem => {
  const p = curtainOnRail(rail, wall, 2, 2.5, railH, WIDTH, layer);
  return { id, productId: `curtain-${WIDTH}`, variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
};
const layeredScene = (): SceneDocument => ({ ...emptySceneOf(), curtainRails: [{ ...rail, height: railH }], items: [hung('back', 0), hung('front', 1)] });
const store = () => useEditorStore.getState();
const reset = () =>
  useEditorStore.setState({ scene: layeredScene(), room, products, past: [], future: [], dirty: false, selectedId: null });
const pose = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position;

describe('editor: layered curtain rails (21a)', () => {
  it('load keeps both poses and does not dirty the design', () => {
    const saved = layeredScene();
    store().load({ designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene: saved, products: Object.values(products) });
    for (const id of ['back', 'front']) {
      expect(pose(store().scene!, id).x).toBeCloseTo(pose(saved, id).x, 9);
      expect(pose(store().scene!, id).z).toBeCloseTo(pose(saved, id).z, 9);
    }
    expect(store().dirty).toBe(false);
    expect(store().scene!.curtainRails![0]!.layers).toEqual(rail.layers);
  });

  it('relevelForRoom (ceiling change, wall grows, window moves) keeps the front curtain on its line', () => {
    const scene = layeredScene();
    const taller = { ...room, ceilingHeight: 3 };
    const wider = roomWith([window1], 2.7);
    wider.floorPolygon = [[0, 0], [6, 0], [6, 3], [0, 3]];
    const moved = roomWith([{ ...window1, offset: 1.9 }]);
    for (const next of [taller, wider, moved]) {
      const out = relevelForRoom(room, next, scene, products, undefined, null);
      expect(pose(out, 'front').z).toBeCloseTo(pose(scene, 'front').z, 9);
      expect(pose(out, 'back').z).toBeCloseTo(pose(scene, 'back').z, 9);
      expect(out.curtainRails![0]!.layers).toEqual(rail.layers);
    }
  });

  it('hangCurtains puts a curtain on its slot line, an unassigned one on layer 0', () => {
    const scene = layeredScene();
    const crooked: SceneDocument = {
      ...scene,
      items: [...scene.items.map((i) => ({ ...i, position: { ...i.position, z: 1 } })), { ...hung('loose', 0), position: { x: 2.1, y: 0, z: 1 } }],
    };
    const out = hangCurtains(crooked, room, products);
    expect(pose(out, 'back').z).toBeCloseTo(pose(scene, 'back').z, 9);
    expect(pose(out, 'front').z).toBeCloseTo(pose(scene, 'front').z, 9);
    expect(pose(out, 'loose').z).toBeCloseTo(pose(scene, 'back').z, 9);
  });

  it('dragging a slotted curtain along its rail stays on its layer line', () => {
    reset();
    store().moveItem('front', { x: 2.3, y: 0, z: 1.2 }, 0);
    const front = store().scene!.items.find((i) => i.id === 'front')!;
    expect(front.position.z).toBeCloseTo(pose(layeredScene(), 'front').z, 9);
    // The 1.4 m curtain stays whole on the 1.5 m rail: its centre is held within [1.95, 2.05].
    expect(front.position.x).toBeGreaterThanOrEqual(1.95 - 1e-6);
    expect(front.position.x).toBeLessThanOrEqual(2.05 + 1e-6);
  });

  it('replacing a slotted curtain keeps the slot and the line', () => {
    reset();
    const r = store().replaceItem('front', { ...curtainOf(WIDTH), id: 'curtain-1.4', name: 'other' });
    expect(r.ok).toBe(true);
    expect(pose(store().scene!, 'front').z).toBeCloseTo(pose(layeredScene(), 'front').z, 9);
    expect(store().scene!.curtainRails![0]!.layers).toEqual(rail.layers);
  });

  it('deleting a curtain clears its slot in the same undo step; undo restores both', () => {
    reset();
    const before = store().scene!;
    store().removeItem('front');
    const after = store().scene!;
    expect(after.items.map((i) => i.id)).toEqual(['back']);
    expect(after.curtainRails![0]!.layers).toEqual([{ itemId: 'back' }, {}]);
    expect(store().past).toHaveLength(1);
    store().undo();
    expect(store().scene).toEqual(before);
  });

  it('a scene without layers is untouched by commit (same rail object)', () => {
    const legacy: SceneDocument = { ...emptySceneOf(), curtainRails: [{ id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.45, mount: 'WALL' }], items: [hung('a', 0)] };
    useEditorStore.setState({ scene: legacy, room, products, past: [], future: [], dirty: false });
    store().removeItem('a');
    expect(store().scene!.curtainRails![0]).toBe(legacy.curtainRails![0]);
  });

  it('validation of the layered scene: no layer issue, no detached or off-rail curtain', () => {
    reset();
    store().commit((s) => ({ ...s }));
    const codes = (store().validation?.issues ?? []).map((i) => i.code);
    expect(codes.filter((c) => c.startsWith('CURTAIN_LAYER'))).toEqual([]);
    expect(codes).not.toContain('WALL_ITEM_DETACHED');
    expect(codes).not.toContain('CURTAIN_NOT_ON_RAIL');
  });
});

describe('editor: layered rail N4 guard (placement, duplicate, drag)', () => {
  const FULL = 'editor.curtainRail.layers.full';
  const twoRails = (layers: CurtainRail['layers'], second = true): SceneDocument => ({
    ...emptySceneOf(),
    curtainRails: [
      { ...rail, height: railH, layers },
      ...(second ? [{ id: 'r2', wallIndex: 0, offset: 3.4, length: 1.4, height: railH, mount: 'WALL' as const }] : []),
    ],
    items: [],
  });
  const setup = (scene: SceneDocument, enabled: boolean) =>
    useEditorStore.setState({ scene, room, products, past: [], future: [], dirty: false, selectedId: null, curtainLayersEnabled: enabled, placementLimit: 99 as never });
  const layersOf = (id = 'r') => store().scene!.curtainRails!.find((r) => r.id === id)!.layers;

  it('addItem onto a layered rail: flag off is refused with the full notice, flag on takes the free layer and writes the slot', () => {
    const onlyRail = twoRails([{}, {}], false);
    setup(onlyRail, false);
    const off = store().addItem(curtainOf(WIDTH));
    expect(off).toEqual({ ok: false, reason: FULL });
    expect(store().placementNotice).toBe(FULL);
    expect(store().scene!.items).toEqual([]);
    setup(onlyRail, true);
    const on = store().addItem(curtainOf(WIDTH));
    if (!on.ok) throw new Error(on.reason);
    // An untyped curtain with no tül word is a drape: auto order gives it the frontmost free layer.
    expect(layersOf()).toEqual([{}, { itemId: on.value }]);
    const added = store().scene!.items[0]!;
    expect(added.position.z).toBeCloseTo(pose({ ...layeredScene(), items: [hung('x', 1)] }, 'x').z, 9);
    // A tül takes the other layer, behind it; the third curtain is refused.
    const second = store().addItem({ ...curtainOf(WIDTH), name: 'Kruşe tül' });
    if (!second.ok) throw new Error(second.reason);
    expect(layersOf()).toEqual([{ itemId: second.value }, { itemId: on.value }]);
    expect(store().addItem(curtainOf(WIDTH))).toEqual({ ok: false, reason: FULL });
  });

  it('a legacy rail is unchanged: addItem works with the flag off and writes no slot', () => {
    setup({ ...twoRails(undefined, false), curtainRails: [{ ...rail, height: railH, layers: undefined }] }, false);
    expect(store().addItem(curtainOf(WIDTH)).ok).toBe(true);
    expect(store().scene!.curtainRails![0]!.layers).toBeUndefined();
  });

  it('duplicate of a slotted curtain: flag off refused, flag on goes to the next free layer, full refused; a legacy rail keeps the offset', () => {
    const scene = { ...twoRails([{ itemId: 'back' }, {}], false), items: [hung('back', 0)] };
    setup(scene, false);
    expect(store().duplicateItem('back')).toEqual({ ok: false, reason: 'LAYERS_FULL' });
    expect(store().placementNotice).toBe(FULL);
    setup(scene, true);
    const copy = store().duplicateItem('back');
    if (!copy.ok) throw new Error(copy.reason);
    expect(layersOf()).toEqual([{ itemId: 'back' }, { itemId: copy.value }]);
    const placedCopy = store().scene!.items.find((i) => i.id === copy.value)!;
    expect(placedCopy.position.x).toBeCloseTo(pose(store().scene!, 'back').x, 9);
    expect(Math.abs(placedCopy.position.z - pose(store().scene!, 'back').z)).toBeCloseTo(0.1, 9);
    expect(store().duplicateItem('back')).toEqual({ ok: false, reason: 'LAYERS_FULL' });
    expect(store().scene!.items).toHaveLength(2);
    // findDuplicatePlacement reports the refusal through layerOut.
    const out: { refused?: boolean } = {};
    expect(findDuplicatePlacement(room, scene, products, scene.items[0]!, { layerOut: out })).toBeNull();
    expect(out.refused).toBe(true);
  });

  it('drag onto another layered rail: a slotted curtain moves to a free layer there and its old slot is cleared; flag off or full snaps back', () => {
    const second: CurtainRail = { id: 'r2', wallIndex: 0, offset: 3.4, length: 1.4, height: railH, mount: 'WALL', layers: [{}, {}] };
    const scene: SceneDocument = { ...layeredScene(), curtainRails: [{ ...layeredScene().curtainRails![0]!, layers: [{ itemId: 'back' }, {}] }, second], items: [hung('back', 0)] };
    setup(scene, true);
    store().moveItem('back', { x: 4.1, y: 1, z: 0.3 }, 0);
    expect(layersOf('r')).toEqual([{}, {}]);
    expect(layersOf('r2')!.filter((l) => l.itemId === 'back')).toHaveLength(1);
    expect(store().scene!.items[0]!.position.x).toBeGreaterThan(3.4);
    // Flag off: the same drag is refused (snaps back, notice), the slot stays.
    setup(scene, false);
    store().moveItem('back', { x: 4.1, y: 1, z: 0.3 }, 0);
    expect(layersOf('r')).toEqual([{ itemId: 'back' }, {}]);
    expect(layersOf('r2')).toEqual([{}, {}]);
    expect(store().scene!.items[0]).toEqual(scene.items[0]);
    expect(store().placementNotice).toBe(FULL);
    // Target full: refused too.
    const fullTarget = { ...scene, curtainRails: [scene.curtainRails![0]!, { ...second, layers: [{ itemId: 'a' }, { itemId: 'b' }] }], items: [...scene.items, { ...hung('a', 0), id: 'a' }, { ...hung('b', 0), id: 'b' }] };
    setup(fullTarget, true);
    store().moveItem('back', { x: 4.1, y: 1, z: 0.3 }, 0);
    expect(layersOf('r')).toEqual([{ itemId: 'back' }, {}]);
  });

  it('drag onto a legacy rail clears the old slot', () => {
    const second: CurtainRail = { id: 'r2', wallIndex: 0, offset: 3.4, length: 1.4, height: railH, mount: 'WALL' };
    const scene: SceneDocument = { ...layeredScene(), curtainRails: [{ ...layeredScene().curtainRails![0]!, layers: [{ itemId: 'back' }, {}] }, second], items: [hung('back', 0)] };
    setup(scene, false);
    store().moveItem('back', { x: 4.1, y: 1, z: 0.3 }, 0);
    expect(layersOf('r')).toEqual([{}, {}]);
    expect(store().scene!.items[0]!.position.x).toBeGreaterThan(3.4);
  });

  it('a bundle with a curtain member is refused on a layered rail', () => {
    setup(twoRails([{}, {}], false), true);
    const r = store().addBundle({ ...curtainOf(WIDTH), id: 'bundle', isBundle: true, bundleMembers: [{ product: curtainOf(WIDTH), offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }] } as never);
    expect(r).toEqual({ ok: false, reason: FULL });
  });
});
