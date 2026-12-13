import { describe, expect, it } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

/** CV2-07b: the floor ↔ wall mount switch, the replace guard and the wall mounting heights. */

// 4 × 3 m. Wall 0 is z = 0 (facing +z), 1 is x = 4, 2 is z = 3, 3 is x = 0.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'tv',
  slug: 'tv',
  name: 'TV',
  price: 0,
  currency: 'TRY',
  width: 1.2,
  depth: 0.1,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
  mountable: true,
  categorySlug: 'televizyon',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/tv.glb' },
  assetVersions: [],
  ...overrides,
});

// A wall TV (stand-less): a TV that the category rule alone lets onto a wall is hidden from the wall by the CV2-12 guard.
const tv = product({ anchorType: 'WALL' });
const cabinet = product({
  id: 'cabinet',
  categorySlug: 'mutfak-dolabi',
  allowedAnchors: ['FLOOR', 'WALL'],
  width: 1.2,
  depth: 0.35,
  height: 0.9,
});
const sofa = product({
  id: 'sofa',
  categorySlug: 'kanepe',
  allowedAnchors: ['FLOOR'],
  mountable: false,
  width: 2,
  depth: 0.9,
  height: 0.8,
});

const floorItem = (overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'item',
  productId: 'tv',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 1.5 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...overrides,
});

const wallItem = (overrides: Partial<PlacedItem> = {}): PlacedItem =>
  floorItem({ anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1, z: 0.05 }, ...overrides });

const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

function reset(items: PlacedItem[], roomToUse: RoomDocument = room, products = [tv, cabinet, sofa]) {
  useEditorStore.setState({
    room: roomToUse,
    scene: sceneOf(items),
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    validationBaseline: new Map(),
    past: [],
    future: [],
    dirty: false,
    dragging: false,
    dragStartScene: null,
  });
}

const itemOf = (id = 'item') => useEditorStore.getState().scene!.items.find((i) => i.id === id)!;
const blocks = () =>
  useEditorStore
    .getState()
    .validation!.issues.filter((issue) => issue.severity === 'BLOCK')
    .map((issue) => issue.code);

describe('setItemAnchor: floor → wall', () => {
  it('mounts on the wall nearest its back, flush, facing the room, at the category height', () => {
    // Facing −z (rotation π), the TV's back is 0.45 m from wall 2 (z = 3).
    const before = floorItem({ position: { x: 1.5, y: 0, z: 2.5 }, rotationY: Math.PI });
    reset([before]);
    expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(true);
    const mounted = itemOf();
    expect(mounted).toMatchObject({ anchor: 'WALL', wallIndex: 2 });
    expect(mounted.position.x).toBeCloseTo(1.5);
    expect(mounted.position.z).toBeCloseTo(2.95); // depth / 2 in front of z = 3
    expect(mounted.position.y).toBeCloseTo(0.75); // televizyon: centre at 1.10 m
    expect(mounted.rotationY).toBeCloseTo(Math.PI);
    const state = useEditorStore.getState();
    expect(state.past).toHaveLength(1);
    expect(state.dirty).toBe(true);
    expect(blocks()).toEqual([]);

    // Undo puts back exactly what was there: anchor, no wall, angle and position.
    state.undo();
    expect(itemOf()).toEqual(before);
    expect('wallIndex' in itemOf()).toBe(false);
  });

  it('keeps the item inside the wall ends', () => {
    // Back at (3.6, 0.35): 0.35 m from wall 0, 0.40 m from wall 1 — wall 0, by more than 1 cm.
    reset([floorItem({ position: { x: 3.6, y: 0, z: 0.4 } })]);
    useEditorStore.getState().setItemAnchor('item', 'WALL');
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
    expect(itemOf().position.x).toBeCloseTo(3.4); // the 1.2 m TV ends at the corner
    expect(itemOf().position.z).toBeCloseTo(0.05);
  });

  it('clamps the height under the lowest ceiling over its footprint, not just its centre', () => {
    // A dropped area over x 2.5..3 next to wall 0: the cabinet's right corners (x = 2.6) are under
    // it (2.1 m), its centre (x = 2) is not (2.7 m).
    const dropped: RoomDocument = {
      ...room,
      ceilingAreas: [{ id: 'drop', x: 2.5, z: 0, width: 0.5, depth: 1, elevation: 0.6 }],
    };
    reset([floorItem({ productId: 'cabinet', position: { x: 2, y: 0, z: 0.6 } })], dropped);
    useEditorStore.getState().setItemAnchor('item', 'WALL');
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
    // mutfak-dolabi wants its bottom at 1.45 m; 2.1 − 0.9 = 1.2 m is the most that fits.
    expect(itemOf().position.y).toBeCloseTo(1.2);
    expect(blocks()).toEqual([]);
  });

  describe('in an L-shaped room', () => {
    // The bottom arm spans x 0..4 (z 0..2), the left arm z 0..4 (x 0..2). Wall 2 (z = 2, x 4 → 2)
    // is the 2 m inner wall facing the bottom arm.
    const lRoom: RoomDocument = {
      ...room,
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 2],
        [2, 2],
        [2, 4],
        [0, 4],
      ] as Vec2[],
    };

    it('mounts on the short inner wall behind the item when it is long enough', () => {
      reset([floorItem({ productId: 'cabinet', position: { x: 3, y: 0, z: 1.7 }, rotationY: Math.PI })], lRoom);
      expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(true);
      expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 2 });
      expect(itemOf().position.x).toBeCloseTo(3);
      expect(itemOf().position.z).toBeCloseTo(1.825);
    });

    it('passes over a wall too short for the item and takes the nearest long one', () => {
      const wide = product({ id: 'wide', categorySlug: 'mutfak-dolabi', width: 2.5, depth: 0.35 });
      reset(
        [floorItem({ productId: 'wide', position: { x: 2.75, y: 0, z: 1.7 }, rotationY: Math.PI })],
        lRoom,
        [wide],
      );
      expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(true);
      expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
      expect(itemOf().position.x).toBeCloseTo(2.75); // within wall 0's 1.25..2.75 m
      expect(itemOf().position.z).toBeCloseTo(0.175);
    });

    it('refuses, without an undo entry, when no wall is long enough', () => {
      const huge = product({ id: 'huge', width: 4.5 });
      reset([floorItem({ productId: 'huge', position: { x: 2.3, y: 0, z: 1 } })], lRoom, [huge]);
      const scene = useEditorStore.getState().scene;
      expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(false);
      expect(useEditorStore.getState().scene).toBe(scene);
      expect(useEditorStore.getState().past).toHaveLength(0);
    });
  });
});

describe('setItemAnchor: wall → floor', () => {
  it('steps off the wall onto the floor, still facing the room, with the wall cleared', () => {
    const before = wallItem({ wallIndex: 1, position: { x: 3.95, y: 1, z: 1.5 } });
    reset([before]);
    expect(useEditorStore.getState().setItemAnchor('item', 'FLOOR')).toBe(true);
    const standing = itemOf();
    expect(standing.anchor).toBe('FLOOR');
    expect('wallIndex' in standing).toBe(false);
    // Wall 1 (x = 4) faces −x: the stored floor angle is that facing, normalised to [0, 2π).
    expect(standing.rotationY).toBeCloseTo((3 * Math.PI) / 2);
    expect(standing.position.y).toBe(0);
    // Stepped 2 cm in, then snapped back against the wall like any dropped floor item.
    expect(standing.position.x).toBeCloseTo(3.9495, 4);
    expect(standing.position.z).toBeCloseTo(1.5);
    expect(useEditorStore.getState().past).toHaveLength(1);
    useEditorStore.getState().undo();
    expect(itemOf()).toEqual(before);
  });

  it('stands on a raised floor along the wall instead of at y = 0', () => {
    const raised: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'platform', x: 0, z: 0, width: 4, depth: 1, elevation: 0.15 }],
    };
    reset([wallItem()], raised);
    useEditorStore.getState().setItemAnchor('item', 'FLOOR');
    expect(itemOf().position.y).toBe(0.15);
    expect(blocks()).toEqual([]);
  });

  it('keeps the stored angle and skips the step for an item whose wall no longer exists', () => {
    reset([wallItem({ wallIndex: 9, rotationY: 1, position: { x: 2, y: 1, z: 1.5 } })]);
    useEditorStore.getState().setItemAnchor('item', 'FLOOR');
    expect(itemOf()).toMatchObject({ anchor: 'FLOOR', rotationY: 1, position: { x: 2, y: 0, z: 1.5 } });
  });

  it('round-trips floor → wall → floor without a blocking issue, one undo step each', () => {
    reset([floorItem()]);
    const store = useEditorStore.getState();
    store.setItemAnchor('item', 'WALL');
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
    expect(blocks()).toEqual([]);
    store.setItemAnchor('item', 'FLOOR');
    expect(itemOf().anchor).toBe('FLOOR');
    expect(itemOf().position.z).toBeCloseTo(0.0505, 4);
    expect(blocks()).toEqual([]);
    expect(useEditorStore.getState().past).toHaveLength(2);
  });
});

describe('setItemAnchor refusals', () => {
  const unchanged = (call: () => boolean) => {
    const scene = useEditorStore.getState().scene;
    expect(call()).toBe(false);
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().past).toHaveLength(0);
  };

  it('ignores the current anchor, a product without the anchor, and non floor/wall items', () => {
    reset([
      floorItem(),
      floorItem({ id: 'sofa', productId: 'sofa', position: { x: 2, y: 0, z: 2 } }),
      floorItem({ id: 'lamp', anchor: 'CEILING', position: { x: 1, y: 2, z: 1 } }),
    ]);
    const store = useEditorStore.getState();
    unchanged(() => store.setItemAnchor('item', 'FLOOR'));
    unchanged(() => store.setItemAnchor('sofa', 'WALL'));
    unchanged(() => store.setItemAnchor('lamp', 'WALL'));
    unchanged(() => store.setItemAnchor('missing', 'WALL'));
  });

  it('refuses while a drag is in progress', () => {
    reset([floorItem()]);
    useEditorStore.setState({ dragging: true });
    unchanged(() => useEditorStore.getState().setItemAnchor('item', 'WALL'));
  });

  it('carries hosted items in the same mount-switch undo step', () => {
    reset([
      floorItem(),
      floorItem({ id: 'vase', anchor: 'SURFACE', parentItemId: 'item', position: { x: 2, y: 0.7, z: 1.5 } }),
    ]);
    expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(true);
    expect(useEditorStore.getState().scene!.items[1]!.parentItemId).toBe('item');
    expect(useEditorStore.getState().past).toHaveLength(1);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.items[1]!.position.y).toBe(0.7);
  });
});

describe('replaceItem with mountable products (D8)', () => {
  it('re-projects a deeper replacement on its wall, so it does not go through it', () => {
    const deep = product({ id: 'deep', width: 1, depth: 0.4, height: 0.6 });
    reset([wallItem()], room, [tv, deep]);
    useEditorStore.getState().replaceItem('item', deep);
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0, productId: 'deep' });
    expect(itemOf().position).toEqual({ x: 2, y: 1, z: 0.2 });
    expect(useEditorStore.getState().validation!.issues.map((i) => i.code)).not.toContain(
      'WALL_PENETRATION',
    );
  });

  it('keeps a wider replacement inside its wall ends and the bottom under the ceiling', () => {
    const wideTall = product({ id: 'wide-tall', width: 1.6, height: 2 });
    reset([wallItem({ position: { x: 3.4, y: 1, z: 0.05 } })], room, [tv, wideTall]);
    useEditorStore.getState().replaceItem('item', wideTall);
    expect(itemOf().position.x).toBeCloseTo(3.2); // 4 − 1.6 / 2
    expect(itemOf().position.y).toBeCloseTo(0.7); // min(1, 2.7 − 2)
  });

  it('ignores a replacement that does not allow the item’s current anchor', () => {
    reset([wallItem()], room, [tv, sofa]);
    const scene = useEditorStore.getState().scene;
    useEditorStore.getState().replaceItem('item', sofa);
    expect(useEditorStore.getState().scene).toBe(scene);
  });
});

describe('addItem wall height from the category table (D9)', () => {
  const wallDefault = (overrides: Partial<EditorProduct>) =>
    product({ anchorType: 'WALL', allowedAnchors: ['WALL'], mountable: false, ...overrides });

  it('centres a mirror at 1.50 m and puts a wall shelf’s bottom at 1.20 m', () => {
    reset([]);
    const store = useEditorStore.getState();
    const mirror = added(store.addItem(wallDefault({ id: 'mirror', categorySlug: 'ayna', width: 0.58, height: 0.86 })));
    const shelf = added(store.addItem(wallDefault({ id: 'shelf', categorySlug: 'duvar-rafi', height: 0.3 })));
    expect(itemOf(mirror).position.y).toBeCloseTo(1.07); // 1.50 − 0.86 / 2
    expect(itemOf(shelf).position.y).toBeCloseTo(1.2);
  });

  it('falls back to 1.40 m for a category without an entry', () => {
    reset([]);
    const id = added(useEditorStore.getState().addItem(wallDefault({ id: 'clock', categorySlug: 'saat', height: 0.3 })));
    expect(itemOf(id).position.y).toBeCloseTo(1.4);
  });
});

describe('heights under a dropped ceiling edge use the footprint corners too (C7)', () => {
  // A dropped area over x 2.5..3 next to wall 0 (ceiling 2.1 m there, 2.7 m elsewhere).
  const dropped: RoomDocument = {
    ...room,
    ceilingAreas: [{ id: 'drop', x: 2.5, z: 0, width: 0.5, depth: 1, elevation: 0.6 }],
  };

  it('addItem: a wall cabinet whose corner is under the drop starts low enough to fit', () => {
    reset([], dropped);
    // Wall 0's default spot is its centre (x = 2); the 1.2 m cabinet's right corners reach x = 2.6.
    const id = added(useEditorStore
      .getState()
      .addItem(product({ id: 'wall-cabinet', anchorType: 'WALL', allowedAnchors: ['FLOOR', 'WALL'], categorySlug: 'mutfak-dolabi', depth: 0.35, height: 0.9 })));
    expect(itemOf(id).position.y).toBeCloseTo(1.2); // not 1.45: 2.1 − 0.9
    expect(blocks()).toEqual([]);
  });

  it('replaceItem: a taller replacement is clamped under the drop at its corner', () => {
    const tall = product({ id: 'tall', allowedAnchors: ['FLOOR', 'WALL'], height: 1.2 });
    reset([wallItem({ position: { x: 2, y: 1.4, z: 0.05 } })], dropped, [tv, tall]);
    useEditorStore.getState().replaceItem('item', tall);
    expect(itemOf().position.y).toBeCloseTo(0.9); // 2.1 − 1.2, though the centre has 2.7 m
    expect(blocks()).toEqual([]);
  });
});

describe('moveItem order: room clamp first, then the floor height there (C3)', () => {
  it('reads the floor at the clamped point, not where the pointer was', () => {
    // A platform along wall 1 (x 3..4). Dragged past the wall to x = 4.2 the 1 m item is clamped
    // back to x = 3.5, onto the platform; the pointer point itself is outside it.
    const raised: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'platform', x: 3, z: 0, width: 1, depth: 3, elevation: 0.15 }],
    };
    const box = product({ id: 'box', allowedAnchors: ['FLOOR'], width: 1, depth: 1, height: 0.5 });
    reset([floorItem({ productId: 'box', position: { x: 2, y: 0, z: 1.5 } })], raised, [box]);
    useEditorStore.getState().moveItem('item', { x: 4.2, y: 0, z: 1.5 }, undefined, { snap: false });
    expect(itemOf().position).toEqual({ x: 3.5, y: 0.15, z: 1.5 });
  });
});

function added(result: ReturnType<ReturnType<typeof useEditorStore.getState>["addItem"]>): string {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}
