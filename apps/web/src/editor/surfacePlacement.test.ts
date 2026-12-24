import { registerSurfaceCameraTarget } from './surfaceCamera';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { placedItemRotationY } from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { setCarrierProducts } from './match/carrierPlacement';

export const surfaceRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 4,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
export const surfaceProduct = (patch: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id: 'host-product',
  slug: 'nightstand',
  name: 'Nightstand',
  width: 1.2,
  depth: 1,
  height: 0.8,
  price: 1,
  currency: 'TRY',
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  carriesItems: true,
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  assetVersions: [],
  asset: {
    id: 'asset',
    version: 1,
    tier: 'TIER_1',
    glbUrl: '/inert.glb',
    heightMap: { n: 2, min: [0.7, 0.7, 0.7, 0.7], max: [0.75, 0.75, 0.75, 0.75] },
  },
  ...patch,
});
export const surfaceItem = (patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'host',
  productId: 'host-product',
  assetVersion: 1,
  variantId: null,
  anchor: 'FLOOR',
  position: { x: 3, y: 0, z: 3 },
  rotationY: 0,
  origin: 'MANUAL',
  ...patch,
});
export const lampProduct = surfaceProduct({
  id: 'lamp-product',
  slug: 'lamp',
  name: 'Lamp',
  width: 0.2,
  depth: 0.2,
  height: 0.3,
  anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE', 'FLOOR', 'WALL'],
  carriesItems: false,
  asset: { id: 'lamp-asset', version: 1, tier: 'TIER_1', glbUrl: '/lamp.glb' },
});
export const guestItem = surfaceItem({
  id: 'guest',
  productId: lampProduct.id,
  anchor: 'SURFACE',
  parentItemId: 'host',
  position: { x: 3.2, y: 0.75, z: 3 },
});
export const surfaceScene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const state = () => useEditorStore.getState();
function load(
  items = [surfaceItem()],
  products = [surfaceProduct(), lampProduct],
  room = surfaceRoom,
) {
  state().load({
    designId: 'design',
    roomId: 'room',
    name: 'test',
    version: 1,
    room,
    scene: surfaceScene(items),
    products,
  });
  registerSurfaceCameraTarget(() => ({ x: 3, z: 3 }));
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
}

beforeEach(() => load());
describe('CV2-08b surface editor', () => {
  it('defers add until a host is chosen, then binds at map height in one undo step', () => {
    const id = added(state().addItem(lampProduct));
    expect(state().scene!.items).toHaveLength(1);
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    expect(state().surfacePick?.preview).toMatchObject({
      id,
      anchor: 'SURFACE',
      parentItemId: 'host',
      position: { y: 0.75 },
    });
    expect(state().placeSurface()).toBe(true);
    expect(state().scene!.items[1]).toMatchObject({
      id,
      parentItemId: 'host',
      position: { y: 0.75 },
    });
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items).toHaveLength(1);
  });
  it('preserves pick on catalogue close but clears it when another sheet or wall picker opens', () => {
    state().addItem(lampProduct); state().openSheet(null); expect(state().surfacePick).not.toBeNull();
    state().openSheet('room'); expect(state().surfacePick).toBeNull();
    state().addItem(lampProduct); state().startWallPick();
    expect(state().surfacePick).toBeNull(); expect(state().wallPick).toBe(true);
    state().addItem(lampProduct); expect(state().wallPick).toBe(false);
    state().openCatalog(); expect(state().surfacePick).toBeNull();
    expect(state().dirty).toBe(false); expect(state().past).toHaveLength(0);
  });

  it('never places a SURFACE-only product on floor or sofa; empty pick cancels without history', () => {
    load([surfaceItem()], [surfaceProduct({ carriesItems: false }), lampProduct]);
    state().addItem({ ...lampProduct, allowedAnchors: ['SURFACE'] });
    expect(state().surfacePick).toBeNull();
    expect(state().placementNotice).toBe('editor.surface.noHost');
    expect(state().scene!.items).toHaveLength(1);
    load();
    state().addItem(lampProduct);
    state().cancelSurfacePick();
    expect(state().scene!.items).toHaveLength(1);
    expect(state().dirty).toBe(false);
  });
  it('lists deterministic spots only, sorted by camera distance then id, and cycles keyboard hosts', () => {
    load([
      surfaceItem({ id: 'z' }),
      surfaceItem({ id: 'a' }),
      surfaceItem({ id: 'far', position: { x: 6, y: 0, z: 6 } }),
    ]);
    state().addItem(lampProduct);
    expect(state().surfacePick!.spots.map((s) => s.hostId)).toEqual(['a', 'z', 'far']);
    state().cycleSurfaceHost(-1);
    expect(state().surfacePick!.preview!.parentItemId).toBe('far');
    state().cycleSurfaceHost(1);
    expect(state().surfacePick!.preview!.parentItemId).toBe('a');
  });
  it('previews only a supporting hit; a hole reports refusal without committing', () => {
    const hole = surfaceProduct({
      asset: {
        ...surfaceProduct().asset!,
        heightMap: { n: 2, min: [null, 0.7, 0.7, 0.7], max: [null, 0.75, 0.75, 0.75] },
      },
    });
    load([surfaceItem()], [hole, lampProduct]);
    state().addItem(lampProduct);
    state().previewSurface({ x: 2.7, y: 4, z: 2.7 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick!.reason).toBe('editor.surface.hole');
    expect(state().placeSurface()).toBe(false);
    expect(state().past).toHaveLength(0);
  });
  it('clamps guest moves on host and re-parents through ray hits in one drag undo step', () => {
    load([surfaceItem(), guestItem, surfaceItem({ id: 'other', position: { x: 5, y: 0, z: 3 } })]);
    state().moveItem('guest', { x: 3.9, y: 0, z: 3 });
    expect(state().scene!.items[1]!.position.x).toBeCloseTo(3.52);
    expect(state().scene!.items[1]!.position.y).toBe(0.75);
    state().select('guest');
    state().setDragging(true);
    state().moveSurfaceGuest('guest', { x: 5, y: 4, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(state().scene!.items[1]!.parentItemId).toBe('other');
    expect(state().past).toHaveLength(1);
    const lastValid = state().scene;
    state().moveSurfaceGuest('guest', { x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 });
    expect(state().scene).toBe(lastValid);
    state().setDragging(false);
    expect(state().past).toHaveLength(2);
    state().undo();
    expect(state().scene!.items[1]!.parentItemId).toBe('host');
  });
  it('keeps world rotation when re-parenting onto a host that only fits that orientation', () => {
    const rotatedGuest = { ...guestItem, rotationY: Math.PI / 2 };
    load(
      [
        surfaceItem(),
        rotatedGuest,
        surfaceItem({ id: 'narrow-host', productId: 'narrow', position: { x: 5, y: 0, z: 3 } }),
      ],
      [
        surfaceProduct(),
        surfaceProduct({ id: 'narrow', width: 0.4, depth: 1.2 }),
        { ...lampProduct, width: 0.8, depth: 0.2 },
      ],
    );
    state().select('guest');
    state().setDragging(true);
    state().moveSurfaceGuest('guest', { x: 5, y: 4, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(state().scene!.items[1]).toMatchObject({
      parentItemId: 'narrow-host',
      rotationY: Math.PI / 2,
    });
    expect(state().past).toHaveLength(0);
    state().setDragging(false);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items[1]).toEqual(rotatedGuest);
  });

  it('preserves the pointer grab offset without jumping during a surface drag', () => {
    load([surfaceItem(), guestItem]);
    state().select('guest'); state().setDragging(true);
    const before = state().scene;
    state().moveSurfaceGuest('guest', { x: 3.25, y: 4, z: 3 }, { x: 0, y: -1, z: 0 }, { x: -.05, z: 0 });
    expect(state().scene).toBe(before);
    state().moveSurfaceGuest('guest', { x: 3.35, y: 4, z: 3 }, { x: 0, y: -1, z: 0 }, { x: -.05, z: 0 });
    expect(state().scene!.items[1]!.position.x).toBeCloseTo(3.3);
    state().setDragging(false); expect(state().past).toHaveLength(1);
  });
  // Live bug 2026-11-02: a TV on a TV unit could not be slid. Grabbed on its screen, the pointer ray crossed the
  // unit's top plane far behind the TV (behind the wall), off the host, and every move was refused.
  it('slides a tall guest grabbed high on its body (a TV by its screen) on its host', () => {
    const tv = { ...lampProduct, id: 'tv', width: 0.9, depth: 0.3, height: 0.55 };
    load([surfaceItem(), { ...guestItem, productId: 'tv', position: { x: 3, y: 0.75, z: 3 } }], [surfaceProduct({ width: 2.4 }), tv]);
    state().select('guest');
    state().setDragging(true);
    // Camera in front of and above the TV; the grabbed point is 0.4 m up its front face.
    const camera = { x: 3, y: 1.6, z: 6 };
    const towards = (p: { x: number; y: number; z: number }) => {
      const d = { x: p.x - camera.x, y: p.y - camera.y, z: p.z - camera.z };
      const l = Math.hypot(d.x, d.y, d.z);
      return { x: d.x / l, y: d.y / l, z: d.z / l };
    };
    const grab = { x: 3, y: 1.15, z: 3.15 };
    // The ray to the screen crosses the top plane (y = 0.75) 1.7 m behind the TV, off the 1 m deep host.
    const down = towards(grab);
    expect(camera.z + down.z * ((0.75 - camera.y) / down.y)).toBeLessThan(2.5);
    // Without a lift (the base-plane grab offset), the guest still follows: containment is tested at the guest centre.
    const t0 = (0.75 - camera.y) / down.y;
    const baseOffset = { x: 3 - (camera.x + down.x * t0), z: 3 - (camera.z + down.z * t0) };
    state().moveSurfaceGuest('guest', camera, towards({ ...grab, x: grab.x + 0.1 }), baseOffset);
    expect(state().scene!.items[1]!.position.x).toBeGreaterThan(3.05);
    // With the lift (the grab plane through the grabbed point), the grabbed point follows the pointer 1:1.
    const from = state().scene!.items[1]!.position.x;
    const point = { x: from, y: 1.15, z: 3.15 };
    state().moveSurfaceGuest('guest', camera, towards({ ...point, x: from + 0.1 }), { x: 0, z: 3 - point.z }, 0.4);
    expect(state().scene!.items[1]!.position.x).toBeCloseTo(from + 0.1, 9);
    expect(state().scene!.items[1]!.position.z).toBeCloseTo(3, 9);
    expect(state().scene!.items[1]!.parentItemId).toBe('host');
    state().setDragging(false);
    expect(state().past).toHaveLength(1);
  });
  it('a guest grabbed at its edge and flicked past the host edge ends flush with that edge', () => {
    const vase = { ...lampProduct, id: 'vase', width: 0.3, depth: 0.3 };
    load([surfaceItem(), { ...guestItem, productId: 'vase', position: { x: 3.2, y: 0.75, z: 3 } }], [surfaceProduct(), vase]);
    state().select('guest');
    state().setDragging(true);
    // Grabbed at its left edge (x = 3.05): the centre is 0.15 m right of the pointer. One fast move puts the pointer at
    // 3.55, still over the host (top x 2.4..3.6), the centre at 3.70, past its edge.
    state().moveSurfaceGuest('guest', { x: 3.55, y: 4, z: 3 }, { x: 0, y: -1, z: 0 }, { x: 0.15, z: 0 });
    const moved = state().scene!.items[1]!;
    expect(moved.parentItemId).toBe('host');
    // Flush with the right edge (the same clamp a slow drag reaches; it allows the small overhang).
    state().setDragging(false);
    const flush = state().scene!.items[1]!.position.x;
    load([surfaceItem(), { ...guestItem, productId: 'vase', position: { x: 3.2, y: 0.75, z: 3 } }], [surfaceProduct(), vase]);
    state().moveItem('guest', { x: 3.9, y: 0.75, z: 3 });
    expect(flush).toBeCloseTo(state().scene!.items[1]!.position.x, 9);
    expect(flush + 0.15).toBeGreaterThanOrEqual(3.6 - 1e-9);
  });
  it('reads the live camera target once on entry, caches host IDs, and skips identical previews', () => {
    load([surfaceItem(), surfaceItem({ id: 'second', position: { x: 5, y: 0, z: 3 } })]);
    let x = 3, reads = 0;
    registerSurfaceCameraTarget(() => { reads++; return { x, z: 3 }; });
    state().addItem(lampProduct); expect(reads).toBe(1);
    expect(state().surfacePick!.hostIds).toEqual(new Set(['host','second']));
    state().previewSurface({ x: 3, y: 4, z: 3 }, { x: 0, y: -1, z: 0 });
    const before = state().surfacePick;
    state().previewSurface({ x: 3, y: 4, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick).toBe(before); expect(reads).toBe(1);
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick!.reason).toBe('editor.surface.tapHost');
    const empty = state().surfacePick;
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick).toBe(empty);
    state().cancelSurfacePick(); x = 5; state().addItem(lampProduct);
    expect(state().surfacePick!.spots[0]!.hostId).toBe('second'); expect(reads).toBe(2);
  });
  it('keeps the last desktop preview off-host, with a neutral hint and no repeated writes', () => {
    load([surfaceItem()]); state().addItem(lampProduct);
    state().previewSurface({ x: 3.1, y: 4, z: 3 }, { x: 0, y: -1, z: 0 }, { hover: true });
    const preview = state().surfacePick!.preview;
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 }, { hover: true });
    expect(state().surfacePick!.preview).toBe(preview); expect(state().surfacePick!.reason).toBeNull();
    expect(state().surfacePick!.hint).toBe('editor.surface.hoverHost');
    const offHost = state().surfacePick;
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 }, { hover: true });
    expect(state().surfacePick).toBe(offHost);
    state().previewSurface({ x: 3.1, y: 4, z: 3 }, { x: 0, y: -1, z: 0 }, { hover: true });
    expect(state().surfacePick!.hint).toBeNull();
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick!.preview).toBeNull(); expect(state().surfacePick!.reason).toBe('editor.surface.tapHost');
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 }, { hover: true });
    state().previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick!.hint).toBeNull();
    expect(state().dirty).toBe(false); expect(state().past).toHaveLength(0);
  });

  it('returns noHost without committing and gives a distinct non-surface anchor replacement reason', () => {
    load([], [lampProduct]);
    expect(state().addItem(lampProduct)).toEqual({ ok: false, reason: 'editor.surface.noHost' });
    expect(state().past).toHaveLength(0); expect(state().dirty).toBe(false);
    load([surfaceItem()]);
    expect(state().replaceItem('host', { ...lampProduct, allowedAnchors: ['SURFACE'] })).toEqual({ ok: false, reason: 'editor.replaceAnchorRefused' });
  });

  it('carries guests during transient move and rotation, restoring the complete pair with undo', () => {
    load([surfaceItem(), guestItem]);
    const before = state().scene;
    state().setDragging(true);
    state().moveItem('host', { x: 4, y: 0, z: 4 });
    expect(state().scene!.items[1]!.position).toEqual({ x: 4.2, y: 0.75, z: 4 });
    expect(state().past).toHaveLength(0);
    state().setDragging(false);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene).toBe(before);
    state().rotateItem('host', Math.PI / 2);
    const guest = state().scene!.items[1]!;
    expect(guest.position.x).toBeCloseTo(3);
    expect(guest.position.z).toBeCloseTo(2.8);
    expect(guest.rotationY).toBeCloseTo(Math.PI / 2);
    state().undo();
    expect(state().scene).toBe(before);
  });
  it('carries shelf guests when height, wall and mount change', () => {
    const host = surfaceItem({ anchor: 'WALL', wallIndex: 0, position: { x: 3, y: 1, z: 0.5 } });
    const guest = { ...guestItem, position: { x: 3.2, y: 1.75, z: 0.5 } };
    load([host, guest]);
    state().setItemHeight('host', 1.2);
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(1.95);
    state().moveItem('host', { x: 7.5, y: 1.2, z: 3 }, 1);
    const nextHost = state().scene!.items[0]!,
      nextGuest = state().scene!.items[1]!;
    expect(nextGuest.rotationY).toBeCloseTo(
      placedItemRotationY(nextHost, surfaceRoom.floorPolygon),
    );
    expect(state().setItemAnchor('host', 'FLOOR')).toBe(true);
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(0.75);
    expect(state().scene!.items[1]!.parentItemId).toBe('host');
  });
  it('carries pairs onto raised floors and relevels current scene plus history', () => {
    load([surfaceItem(), guestItem]);
    const raised: RoomDocument = {
      ...surfaceRoom,
      raisedAreas: [{ id: 'raised', x: 4, z: 4, width: 4, depth: 4, elevation: 0.2 }],
    };
    state().setRoom(raised);
    state().moveItem('host', { x: 5, y: 0, z: 5 });
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(0.95);
    state().setRoom({
      ...surfaceRoom,
      raisedAreas: [{ id: 'whole', x: 0, z: 0, width: 8, depth: 8, elevation: 0.3 }],
    });
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(1.05);
    state().undo();
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(1.05);
  });
  it('confirms delete once, cascades lighting links and restores both items in one undo', () => {
    load([surfaceItem(), guestItem]);
    state().requestRemoveItem('host');
    expect(state().deleteTarget).toBe('host');
    expect(state().past).toHaveLength(0);
    state().cancelRemoveItem();
    expect(state().scene!.items).toHaveLength(2);
    state().requestRemoveItem('host');
    state().confirmRemoveItem();
    expect(state().scene!.items).toHaveLength(0);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items).toHaveLength(2);
  });
  it('refuses incompatible host/guest replacement and preserves parent on supported replacement', () => {
    load([surfaceItem(), guestItem]);
    const before = state().scene;
    expect(
      state().replaceItem('host', surfaceProduct({ id: 'sofa', carriesItems: false })).ok,
    ).toBe(false);
    expect(state().scene).toBe(before);
    expect(state().replaceItem('guest', { ...lampProduct, id: 'large', width: 3 }).ok).toBe(false);
    expect(state().replaceItem('guest', { ...lampProduct, id: 'small' }).ok).toBe(true);
    expect(state().scene!.items[1]).toMatchObject({ parentItemId: 'host', position: { y: 0.75 } });
    expect(
      state().replaceItem(
        'host',
        surfaceProduct({
          id: 'taller',
          height: 1.1,
          asset: { ...surfaceProduct().asset!, heightMap: null },
        }),
      ).ok,
    ).toBe(true);
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(1.1);
  });
  it('refuses unsupported rotation and clears parent on switching guest to floor/wall', () => {
    const longLamp = { ...lampProduct, width: 0.9, depth: 0.2 };
    load(
      [surfaceItem({ productId: 'narrow' }), guestItem],
      [surfaceProduct({ id: 'narrow', width: 1.2, depth: 0.3 }), longLamp],
    );
    state().setRotation('guest', Math.PI / 2);
    expect(state().placementNotice).toBe('editor.surface.rotationRefused');
    expect(state().past).toHaveLength(0);
    expect(state().setItemAnchor('guest', 'FLOOR')).toBe(true);
    expect(state().scene!.items[1]).toMatchObject({ anchor: 'FLOOR', position: { y: 0 } });
    expect(state().scene!.items[1]!.parentItemId).toBeUndefined();
    state().undo();
    expect(state().setItemAnchor('guest', 'WALL')).toBe(true);
    expect(state().scene!.items[1]!.parentItemId).toBeUndefined();
  });
  it('resnaps supported saved guests without dirty/baseline changes; retains unsupported saved geometry', () => {
    load([surfaceItem(), { ...guestItem, position: { ...guestItem.position, y: 0.9 } }]);
    expect(state().scene!.items[1]!.position.y).toBe(0.75);
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    expect(state().surfaceValidationBaseline.size).toBe(1);
    const outside = { ...guestItem, position: { x: 6, y: 0.9, z: 6 } };
    load([surfaceItem(), outside]);
    expect(state().scene!.items[1]).toEqual(outside);
    expect(state().validation!.issues.some((i) => i.code === 'ANCHOR_SURFACE')).toBe(true);
  });
  it('binds bundle guests to a fellow host, keeps their authored turn, ignores offsetY; refuses the entire unsupported bundle', () => {
    load([]);
    const bundle = surfaceProduct({
      isBundle: true,
      bundleMembers: [
        { product: lampProduct, offsetX: 0, offsetY: 9, offsetZ: 0, rotationDelta: 1 },
        { product: surfaceProduct(), offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0.3 },
      ],
    });
    expect(state().addBundle(bundle).ok).toBe(true);
    expect(state().scene!.items[0]).toMatchObject({
      parentItemId: state().scene!.items[1]!.id,
      rotationY: 1,
      position: { y: 0.75 },
    });
    state().undo();
    const before = state().scene;
    expect(state().addBundle({ ...bundle, bundleMembers: [bundle.bundleMembers![0]!] }).ok).toBe(
      false,
    );
    expect(state().scene).toBe(before);
  });
  it('uses bounds fallback, follows actual wall rotation and refuses picks in walkthrough', () => {
    load(
      [surfaceItem({ rotationY: 0.7 })],
      [surfaceProduct({ asset: { ...surfaceProduct().asset!, heightMap: null } }), lampProduct],
    );
    state().addItem(lampProduct);
    expect(state().surfacePick!.preview).toMatchObject({ rotationY: 0.7, position: { y: 0.8 } });
    state().cancelSurfacePick();
    state().enterWalkthrough();
    state().addItem(lampProduct);
    expect(state().surfacePick).toBeNull();
  });
});

describe('M9-4 P3 review S4: a matcher (MATCH) surface guest that changes host or anchor', () => {
  const matchHost = (id: string, x: number, origin: PlacedItem['origin'] = 'MATCH') => surfaceItem({ id, position: { x, y: 0, z: 3 }, origin });
  const matchGuest = surfaceItem({ id: 'guest', productId: lampProduct.id, anchor: 'SURFACE', parentItemId: 'host', position: { x: 3.2, y: 0.75, z: 3 }, origin: 'MATCH' });
  const loadMatch = (hosts: PlacedItem[]) => {
    state().load({
      designId: 'design', roomId: 'room', name: 'test', version: 1, room: surfaceRoom,
      scene: { ...surfaceScene([...hosts, matchGuest]), capturedEdits: hosts.map((h, i) => ({ capturedId: `box-${i + 1}`, replacedByItemId: h.id })) },
      products: [surfaceProduct(), lampProduct],
    });
    registerSurfaceCameraTarget(() => ({ x: 3, z: 3 }));
    useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  };
  const originOfGuest = () => state().scene!.items.find((i) => i.id === 'guest')!.origin;
  const drag = (x: number) => {
    state().select('guest');
    state().setDragging(true);
    state().moveSurfaceGuest('guest', { x, y: 4, z: 3 }, { x: 0, y: -1, z: 0 });
    state().setDragging(false);
  };
  beforeEach(() => setCarrierProducts(null));

  it('dragged onto another host the guest becomes MANUAL unless that host is a MATCH host whose carrier lists the product', () => {
    loadMatch([matchHost('host', 3), matchHost('other', 5, 'MANUAL')]);
    setCarrierProducts(() => [lampProduct.id]);
    drag(5);
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ parentItemId: 'other', origin: 'MANUAL' });
    loadMatch([matchHost('host', 3), matchHost('other', 5)]);
    setCarrierProducts(null);
    drag(5);
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ parentItemId: 'other', origin: 'MANUAL' });
    loadMatch([matchHost('host', 3), matchHost('other', 5)]);
    setCarrierProducts((carrierId) => (carrierId === 'box-2' ? ['another-product'] : undefined));
    drag(5);
    expect(originOfGuest()).toBe('MANUAL');
  });
  it('...and stays MATCH on a MATCH host whose carrier lists the product; moving on the same host keeps MATCH', () => {
    loadMatch([matchHost('host', 3), matchHost('other', 5)]);
    setCarrierProducts((carrierId) => (carrierId === 'box-2' ? [lampProduct.id] : undefined));
    drag(5);
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ parentItemId: 'other', origin: 'MATCH' });
    loadMatch([matchHost('host', 3), matchHost('other', 5)]);
    state().moveItem('guest', { x: 3.4, y: 0, z: 3 });
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ parentItemId: 'host', origin: 'MATCH' });
  });
  it('a guest that becomes a floor or wall root (no host, no replacement of its own) is MANUAL; undo brings MATCH back', () => {
    loadMatch([matchHost('host', 3)]);
    expect(state().setItemAnchor('guest', 'FLOOR')).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ anchor: 'FLOOR', origin: 'MANUAL' });
    state().undo();
    expect(originOfGuest()).toBe('MATCH');
    expect(state().setItemAnchor('guest', 'WALL')).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 'guest')).toMatchObject({ anchor: 'WALL', origin: 'MANUAL' });
  });
});

function added(result: ReturnType<ReturnType<typeof useEditorStore.getState>["addItem"]>): string {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}
