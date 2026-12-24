import { beforeEach, describe, expect, it } from 'vitest';
import { placedItemRotationY } from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { surfaceProduct, surfaceRoom, surfaceScene } from './surfacePlacement.fixtures';

/** OC-42: the showroom sofa with its measured sizes (m): modules side by side, an armchair, and the same cushions several times. */
const seat = (id: string, categorySlug: string, width: number, depth: number, height: number, softHostSeatFraction: number) => surfaceProduct({
  id, slug: id, name: id, width, depth, height, carriesItems: false, categorySlug, softHostGuests: ['kirlent', 'battaniye'], softHostSeatFraction,
  asset: { id: `${id}-asset`, version: 1, tier: 'TIER_1', glbUrl: `/${id}.glb` },
});
const cushion = (id: string, width: number, depth: number, height: number) => surfaceProduct({
  id, slug: id, name: id, width, depth, height, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'kirlent',
  asset: { id: `${id}-asset`, version: 1, tier: 'TIER_1', glbUrl: `/${id}.glb` },
});
const end = seat('end', 'moduler-kanepe', 1.23, 1.16, 0.84, 0.5);
const corner = seat('corner', 'moduler-kanepe', 1.27, 1.27, 0.84, 0.5);
const berjer = seat('berjer', 'berjer', 0.82, 0.88, 0.8, 0.44);
const small = cushion('small', 0.4, 0.2, 0.4);
const large = cushion('large', 0.8, 0.14, 0.36);
const at = (product: EditorProduct, offsetX: number, offsetZ = 0, rotationDelta = 0, offsetY = 0) => ({ product, offsetX, offsetY, offsetZ, rotationDelta });
const setOf = (...bundleMembers: NonNullable<EditorProduct['bundleMembers']>) => surfaceProduct({ id: 'set', isBundle: true, asset: null, bundleMembers });
const state = () => useEditorStore.getState();
const placed = (productId: string) => state().scene!.items.filter((i) => i.productId === productId);

describe('OC-42 a set with repeated members', () => {
  beforeEach(() => { useEditorStore.setState({ placementLimit: undefined }); state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: surfaceRoom, scene: surfaceScene([]), products: [] }); });

  it('puts every copy on the seat under it as its own item, keeps an authored turn, in one undo step', () => {
    const result = state().addBundle(setOf(
      at(end, -0.65), at(corner, 0.65), at(berjer, 2.4),
      at(small, -1, 0.1), at(small, -0.3, 0.1, 0, 0.9), at(small, 0.35, 0.3), at(small, 2.4, 0.1),
      at(large, -0.65, -0.35), at(large, 1.1, 0.05, Math.PI / 2),
    ), { x: 3, z: 4 });
    expect(result.ok).toBe(true);
    expect(new Set(state().scene!.items.map((i) => i.id)).size).toBe(9);
    const host = (p: EditorProduct) => placed(p.id)[0]!.id;
    expect(placed('small').map((i) => [i.parentItemId, +i.position.x.toFixed(2), +i.position.y.toFixed(3)])).toEqual([
      [host(end), 2, 0.42], [host(end), 2.7, 0.42], [host(corner), 3.35, 0.42], [host(berjer), 5.4, 0.352],
    ]);
    expect(placed('large').map((i) => [i.parentItemId, i.rotationY])).toEqual([[host(end), 0], [host(corner), Math.PI / 2]]);
    expect(state().validation!.issues).toEqual([]);
    state().undo();
    expect(state().scene!.items).toEqual([]);
  });

  it('pulls a cushion that slightly overhangs onto its seat, keeping its turn', () => {
    expect(state().addBundle(setOf(at(corner, 0), at(large, 0.6, 0, Math.PI / 2), at(small, -0.6, 0.2)), { x: 4, z: 4 }).ok).toBe(true);
    const [turned] = placed('large');
    expect(turned!.rotationY).toBeCloseTo(Math.PI / 2);
    expect(turned!.position.x).toBeLessThan(4.6);
    expect(turned!.position.x).toBeGreaterThan(4.5);
    expect(placed('small')[0]!.position.x).toBeGreaterThan(3.4);
    expect(state().validation!.issues).toEqual([]);
  });

  it('a set counts as its pieces: refused whole over the plan limit, placed when it just fits', () => {
    const set = setOf(at(end, 0), at(small, -0.3), at(small, 0.3));
    const before = state().scene;
    useEditorStore.setState({ placementLimit: 2 });
    expect(state().addBundle(set, { x: 2, z: 2 })).toEqual({ ok: false, reason: 'editor.placementLimit' });
    expect(state().scene).toBe(before);
    expect(state().products).toEqual({});
    useEditorStore.setState({ placementLimit: 3 });
    expect(state().addBundle(set, { x: 2, z: 2 }).ok).toBe(true);
    expect(state().addBundle(set, { x: 5, z: 5 })).toEqual({ ok: false, reason: 'editor.placementLimit' });
    expect(state().scene!.items).toHaveLength(3);
    useEditorStore.setState({ placementLimit: null });
    expect(state().addBundle(set, { x: 5, z: 5 }).ok).toBe(true);
  });

  it('on a wall host the turn is added to the angle of the wall', () => {
    const shelf = surfaceProduct({ id: 'shelf', slug: 'shelf', name: 'Shelf', anchorType: 'WALL' });
    const vase = surfaceProduct({
      id: 'vase', slug: 'vase', name: 'Vase', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false,
      asset: { id: 'vase-asset', version: 1, tier: 'TIER_1', glbUrl: '/vase.glb' },
    });
    // The first call shows where the wall member lands; the second puts the vase at that point of the same wall.
    expect(state().addBundle(setOf(at(shelf, 0)), { x: 0, z: 0 }).ok).toBe(true);
    const spot = state().scene!.items[0]!;
    state().undo();
    expect(state().addBundle(setOf(at(shelf, 0), at(vase, spot.position.x, spot.position.z, 0.5)), { x: 0, z: 0 }).ok).toBe(true);
    const wall = placedItemRotationY(spot, surfaceRoom.floorPolygon);
    expect(placed('vase')[0]!.parentItemId).toBe(placed('shelf')[0]!.id);
    expect(placed('vase')[0]!.rotationY).toBeCloseTo(wall + 0.5);
  });

  it('a turn that does not fit falls back to the angle of the seat; a cushion off every seat refuses the set', () => {
    const narrow = seat('narrow', 'moduler-kanepe', 0.92, 0.7, 0.84, 0.5);
    expect(state().addBundle(setOf(at(narrow, 0), at(large, 0, 0, Math.PI / 2)), { x: 4, z: 4 }).ok).toBe(true);
    expect(placed('large')[0]!.rotationY).toBe(0);
    const before = state().scene;
    expect(state().addBundle(setOf(at(narrow, 0), at(small, 0), at(small, 1.5)), { x: 4, z: 2 }).ok).toBe(false);
    expect(state().scene).toBe(before);
  });
});
