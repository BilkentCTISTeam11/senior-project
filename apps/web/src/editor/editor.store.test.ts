import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { DAY_PRESET, DEFAULT_EXTERIOR, DEFAULT_SPOT_PRODUCT_ID, NIGHT_PRESET, normaliseCurtainRails } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { capturedReplaceRefusal, curtainsOnRail, structureTargetId, VIEWER_ACTIONS, useEditorStore } from './editor.store';
import { resolveOpeningProduct } from './openings';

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

const scene: SceneDocument = {
  schemaVersion: 1,
  roomId: 'room',
  items: [
    {
      id: 'wall',
      productId: 'wall-product',
      variantId: null,
      assetVersion: 1,
      position: { x: 2, y: 1.4, z: 0.1 },
      rotationY: 0,
      anchor: 'WALL',
      wallIndex: 0,
      origin: 'MANUAL',
    },
    {
      id: 'floor',
      productId: 'floor-product',
      variantId: null,
      assetVersion: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    },
  ],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};

const wallProduct: EditorProduct = {
  displayOnly: false,
  id: 'wall-product',
  slug: 'wall-product',
  name: 'Tall mirror',
  price: 0,
  currency: 'TRY',
  width: 0.5,
  depth: 0.2,
  height: 1.7,
  anchorType: 'WALL',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset-wall', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/wall.glb' },
  assetVersions: [],
};

const floorProduct: EditorProduct = {
  ...wallProduct,
  id: 'floor-product',
  anchorType: 'FLOOR',
  width: 1,
  depth: 1,
};

it('a placed-item drag back to its starting pose adds no undo entry', () => {
  const store = useEditorStore.getState();
  store.load({ designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene, products: [wallProduct, floorProduct] });
  const before = useEditorStore.getState();
  const start = before.scene!.items.find((item) => item.id === 'floor')!.position;
  store.setDragging(true, 7);
  store.moveItem('floor', { ...start, x: start.x + 0.5 });
  store.moveItem('floor', start);
  expect(useEditorStore.getState().scene).not.toBe(before.scene);
  store.setDragging(false, 7);
  expect(useEditorStore.getState().scene).toEqual(before.scene);
  expect(useEditorStore.getState().past).toBe(before.past);
  expect(useEditorStore.getState().future).toBe(before.future);
});

it('preserves captured taxonomy fields across loading, scene edits and room updates', () => {
  const capturedRoom: RoomDocument = {
    ...room, source: 'CAPTURE', capturedObjects: [{
      id: 'tv', category: 'electronics.television', rawCategory: 'television',
      anchor: 'WALL', source: 'ROOMPLAN', width: 1, depth: 0.1, height: 0.6,
      position: { x: 2, y: 1, z: 0.1 }, rotationY: 0, visible: true, userCorrected: false,
    }],
  };
  useEditorStore.getState().load({
    designId: 'captured-design', roomId: 'captured-room', name: 'Captured room',
    version: 1, room: capturedRoom, scene, products: [wallProduct, floorProduct],
  });
  const expected = structuredClone(capturedRoom.capturedObjects);
  useEditorStore.getState().rotateItem('floor', Math.PI / 12);
  useEditorStore.getState().undo();
  useEditorStore.getState().redo();
  useEditorStore.getState().setRoom({ ...capturedRoom, ceilingHeight: 3 });
  expect(useEditorStore.getState().room?.capturedObjects).toEqual(expected);
});

const fixtureProduct: EditorProduct = {
  ...wallProduct,
  id: 'fixture-product',
  name: 'Chandelier',
  anchorType: 'CEILING',
  fixtureType: 'CHANDELIER',
};

const fixtureScene: SceneDocument = {
  ...scene,
  items: [
    ...scene.items,
    {
      id: 'lamp',
      productId: 'fixture-product',
      variantId: null,
      assetVersion: 1,
      position: { x: 2, y: 2, z: 1.5 },
      rotationY: 0,
      anchor: 'CEILING',
      origin: 'MANUAL',
    },
  ],
};

describe('item rotation', () => {
  it('ignores both rotation actions for wall items without adding undo history', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    useEditorStore.getState().rotateItem('wall', Math.PI / 12);
    useEditorStore.getState().setRotation('wall', Math.PI / 2);
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().past).toHaveLength(0);

    useEditorStore.getState().rotateItem('floor', Math.PI / 12);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo(Math.PI / 12);
    useEditorStore.getState().setRotation('floor', Math.PI / 2);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo(Math.PI / 2);
  });

  it('sets a precise angle in one undo step and wraps out-of-range degrees', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    useEditorStore.getState().setRotation('floor', (370 * Math.PI) / 180);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((10 * Math.PI) / 180);
    expect(useEditorStore.getState().past).toHaveLength(1);

    useEditorStore.getState().setRotation('floor', (-10 * Math.PI) / 180);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((350 * Math.PI) / 180);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((10 * Math.PI) / 180);
  });

  it('cannot turn a wall item at all: its front always faces the room', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    const store = useEditorStore.getState();
    store.rotateItem('wall', Math.PI / 12);
    store.setRotation('wall', Math.PI);
    expect(useEditorStore.getState().scene?.items[0]?.rotationY).toBe(0);
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(useEditorStore.getState().dirty).toBe(false);
    // Floor items still turn.
    store.rotateItem('floor', Math.PI / 12);
    expect(useEditorStore.getState().past).toHaveLength(1);
  });
});

describe('selection toolbar position', () => {
  it('survives selection changes and loading another design without changing the scene', () => {
    useEditorStore.setState({ toolbarPosition: null, scene, dirty: false });
    useEditorStore.getState().setToolbarPosition({ x: 260, y: 180 });
    useEditorStore.getState().select('wall');
    useEditorStore.getState().select('floor');
    useEditorStore.getState().load({
      designId: 'next-design',
      roomId: 'room',
      name: 'Next design',
      version: 1,
      room,
      scene,
      products: [],
    });

    expect(useEditorStore.getState().toolbarPosition).toEqual({ x: 260, y: 180 });
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().dirty).toBe(false);
  });
});

describe('camera modes', () => {
  it('enters the 3D top view without changing selection or scene', () => {
    useEditorStore.setState({ scene, room, selectedId: 'floor', cameraMode: 'ORBIT' });
    useEditorStore.getState().setCameraMode('TOP_3D');
    const state = useEditorStore.getState();
    expect(state.cameraMode).toBe('TOP_3D');
    expect(state.selectedId).toBe('floor');
    expect(state.scene).toBe(scene);
  });
});

describe('drag history and height bounds', () => {
  it('undoes and redoes a horizontal drag as one step from its starting position', () => {
    useEditorStore.setState({
      scene,
      room,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const store = useEditorStore.getState();
    store.setDragging(true);
    store.moveItem('floor', { x: 2.4, y: 0, z: 2 });
    store.moveItem('floor', { x: 2.8, y: 0, z: 2 });
    store.setDragging(false);

    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().scene?.items[1]?.position.x).toBe(2.8);
    store.undo();
    expect(useEditorStore.getState().scene?.items[1]?.position.x).toBe(2);
    store.redo();
    expect(useEditorStore.getState().scene?.items[1]?.position.x).toBe(2.8);
  });

  it('does not add undo history when a drag ends without movement', () => {
    useEditorStore.setState({
      scene,
      room,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const store = useEditorStore.getState();
    store.setDragging(true);
    store.moveItem('floor', { x: 2, y: 0, z: 2 });
    store.setDragging(false);
    expect(useEditorStore.getState().past).toHaveLength(0);
  });

  it('clamps wall placement and typed or dragged height, with one undo step per drag', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const store = useEditorStore.getState();
    const id = added(store.addItem(wallProduct));
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(1); // 2.7 - 1.7

    store.setDragging(true);
    store.setItemHeight(id, 0.5);
    store.setItemHeight(id, -4); // clamp at floor
    store.setDragging(false);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(0);
    store.undo();
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(1);
    store.redo();
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(0);

    store.setItemHeight(id, 8); // typed value clamps at ceiling
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(1);
  });

  it('places a newly added wall item on the wall, never floating at the room centre', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const store = useEditorStore.getState();
    store.addItem(wallProduct);
    // Wall 0 of rectangularRoomPolygon(4, 3) runs (0,0)->(4,0): its centre is x=2, and the item's
    // depth (0.2 m) sits it 0.1 m off the wall along the inward normal (+z) — not the room's centre
    // (which would be z=1.5, nowhere near any wall).
    expect(useEditorStore.getState().scene?.items[0]).toMatchObject({
      wallIndex: 0,
      position: { x: 2, z: 0.1 },
    });
  });

  it('places and validates a wall mirror using its measured 0.72 × 0.05 × 1.70 m bounds', () => {
    const mirror: EditorProduct = {
      ...wallProduct,
      width: 0.58,
      depth: 0.04,
      height: 0.86,
      asset: { ...wallProduct.asset!, boundsWidth: 0.72, boundsDepth: 0.05, boundsHeight: 1.7 },
    };
    useEditorStore.setState({ scene: { ...scene, items: [] }, room, products: {}, past: [], future: [] });
    const id = added(useEditorStore.getState().addItem(mirror));
    const placed = useEditorStore.getState().scene!.items.find((candidate) => candidate.id === id)!;
    expect(placed.position.z).toBeCloseTo(0.025);
    expect(placed.position.y).toBeCloseTo(1.0);
    expect(useEditorStore.getState().validation?.issues.filter((issue) => issue.severity === 'BLOCK')).toEqual([]);
  });

  it("adapts a wall item's default height to a dropped ceiling frame near its wall (asma tavan)", () => {
    // A 0.5 m-wide frame border with a 0.4 m drop: open (full-height) centre is x/z 0.5..3.5/0.5..2.5;
    // wall 0 (z=0) is inside that border, so its local ceiling is 2.7 - 0.4 = 2.3 m, not the room's
    // full 2.7 m — evaluated at the item's real (on-wall) position now, not the room's centre.
    const framedRoom: RoomDocument = { ...room, ceilingFrame: { width: 0.5, elevation: 0.4 } };
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room: framedRoom,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    useEditorStore.getState().addItem(wallProduct);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(0.6); // 2.3 - 1.7
  });

  it('places ceiling items flush by default and clamps lowered heights', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const ceilingProduct: EditorProduct = {
      ...wallProduct,
      id: 'ceiling-product',
      anchorType: 'CEILING',
      height: 0.5,
    };
    const store = useEditorStore.getState();
    const id = added(store.addItem(ceilingProduct));
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(2.2);
    store.setItemHeight(id, 1.6);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(1.6);
    store.setItemHeight(id, 10);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(2.2);
  });
});

describe('fixed-height items: spots and curtains stay at the ceiling (task 43)', () => {
  const spot: EditorProduct = {
    ...wallProduct,
    id: 'spot',
    anchorType: 'CEILING',
    fixtureType: 'SPOT',
    width: 0.09,
    depth: 0.09,
    height: 0.06,
  };
  const curtain: EditorProduct = {
    ...wallProduct,
    id: 'curtain',
    anchorType: 'WALL',
    categorySlug: 'perde',
    width: 1.4,
    depth: 0.1,
    height: 2.3,
  };
  const reset = () =>
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });
  const yOf = (id: string) =>
    useEditorStore.getState().scene?.items.find((i) => i.id === id)?.position.y;

  it('recesses a spot into the ceiling slab, clamped to its height, in one undo step (54-B)', () => {
    reset();
    const store = useEditorStore.getState();
    const id = added(store.addItem(spot));
    store.setFixtureLight(id, { recess: 0.04 });
    expect(yOf(id)).toBeCloseTo(2.68);
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.recess).toBe(0.04);
    // The spot is 6 cm tall: it never sinks out of sight (2 mm short of the ceiling plane).
    useEditorStore.getState().setFixtureLight(id, { recess: 0.5 });
    expect(yOf(id)).toBeCloseTo(2.698);
    useEditorStore.getState().undo();
    expect(yOf(id)).toBeCloseTo(2.68);
    // Moving it keeps the recess.
    useEditorStore.getState().moveItem(id, { x: 1, y: 0, z: 1 });
    expect(yOf(id)).toBeCloseTo(2.68);
    useEditorStore.getState().setFixtureLight(id, { recess: 0 });
    expect(yOf(id)).toBeCloseTo(2.64);
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.recess).toBeUndefined();
  });

  it('places a spot flush and ignores any height change', () => {
    reset();
    const store = useEditorStore.getState();
    const id = added(store.addItem(spot));
    expect(yOf(id)).toBeCloseTo(2.64);
    store.setItemHeight(id, 1.2);
    expect(yOf(id)).toBeCloseTo(2.64);
    expect(useEditorStore.getState().past).toHaveLength(1); // only the add; no height entry
  });

  // 57-D: a curtain needs a korniş or a rail; a ceiling korniş on wall 0 (its rod 4 cm under the ceiling).
  const withKornis = () => {
    reset();
    useEditorStore.setState({
      scene: {
        ...scene,
        items: [],
        curtainRails: [{ id: 'k', wallIndex: 0, offset: 1, length: 2, height: 2.66, mount: 'CEILING' }],
      },
    });
  };

  it('hangs a curtain from a ceiling korniş instead of at 1.4 m, and keeps it there', () => {
    withKornis();
    const store = useEditorStore.getState();
    const id = added(store.addItem(curtain));
    expect(yOf(id)).toBeCloseTo(0.36); // 2.7 - 0.04 - 2.3
    store.setItemHeight(id, 0);
    expect(yOf(id)).toBeCloseTo(0.36);
  });

  it('refuses a curtain when the room has no korniş or rail (57-D)', () => {
    reset();
    const result = useEditorStore.getState().addItem(curtain);
    expect(result).toEqual({ ok: false, reason: 'editor.curtainRail.needRail' });
    expect(useEditorStore.getState().scene!.items).toHaveLength(0);
    expect(useEditorStore.getState().placementNotice).toBe('editor.curtainRail.needRail');
  });

  it('puts a spot or curtain pulled down in an older design back at the ceiling on load', () => {
    const lowered: SceneDocument = {
      ...scene,
      items: [
        {
          ...scene.items[0]!,
          id: 's',
          productId: 'spot',
          anchor: 'CEILING',
          wallIndex: undefined,
          position: { x: 2, y: 1, z: 1.5 },
        },
        { ...scene.items[0]!, id: 'c', productId: 'curtain', position: { x: 2, y: 0.1, z: 0.05 } },
      ],
    };
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'room',
      name: 'Old design',
      version: 3,
      room,
      scene: lowered,
      products: [spot, curtain],
    });
    expect(yOf('s')).toBeCloseTo(2.64);
    expect(yOf('c')).toBeCloseTo(0.4);
    expect(useEditorStore.getState().dirty).toBe(false);
  });

  it('carries spots and curtains along when the ceiling height changes', () => {
    withKornis();
    const store = useEditorStore.getState();
    const s = added(store.addItem(spot));
    const c = added(store.addItem(curtain));
    store.setRoom({ ...room, ceilingHeight: 3 });
    expect(yOf(s)).toBeCloseTo(2.94);
    // 57-D: the korniş follows the ceiling and its curtain follows the korniş.
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.96);
    expect(yOf(c)).toBeCloseTo(0.66);
  });
});

describe('validation baseline (CV2-07a)', () => {
  // The category rule no longer offers WALL, but the saved design already has the item on a wall.
  const narrowed: EditorProduct = {
    ...wallProduct,
    height: 0.6,
    anchorType: 'FLOOR',
    allowedAnchors: ['FLOOR'],
  };
  const issuesOf = () =>
    useEditorStore.getState().validation!.issues.map((issue) => [issue.code, issue.severity]);
  const load = () =>
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'room',
      name: 'Saved',
      version: 1,
      room,
      scene,
      products: [narrowed, floorProduct],
    });

  it('only warns for an item kept with its stored product and anchor', () => {
    load();
    expect(issuesOf()).toEqual([['ANCHOR_NO_LONGER_ALLOWED', 'WARNING']]);
    expect(useEditorStore.getState().validation!.ok).toBe(true);
  });

  it('refreshes the baseline from the scene the server stored', () => {
    load();
    useEditorStore.getState().markSaved(2, { ...scene, items: [scene.items[1]!] });
    expect(issuesOf()).toEqual([['ANCHOR_SURFACE', 'BLOCK']]);
    useEditorStore.getState().markSaved(3, scene);
    expect(issuesOf()).toEqual([['ANCHOR_NO_LONGER_ALLOWED', 'WARNING']]);
  });

  it('blocks a different item placed on the no-longer-allowed anchor', () => {
    load();
    useEditorStore.getState().commit((s) => ({
      ...s,
      items: [...s.items, { ...s.items[0]!, id: 'wall-2', position: { x: 3, y: 1.4, z: 0.1 } }],
    }));
    expect(issuesOf()).toContainEqual(['ANCHOR_SURFACE', 'BLOCK']);
  });
});

describe('floor drag snapping', () => {
  const reset = (items = scene.items) =>
    useEditorStore.setState({
      scene: { ...scene, items },
      room,
      products: { 'floor-product': floorProduct, 'wall-product': wallProduct },
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });

  it('snaps a floor item when requested, retaining the floor elevation', () => {
    reset();
    useEditorStore.getState().moveItem('floor', { x: 2, y: 9, z: 0.58 }, undefined, { snap: true });
    expect(useEditorStore.getState().scene?.items[1]?.position).toMatchObject({
      x: 2,
      y: 0,
      z: 0.5005,
    });
  });

  it('keeps default and explicitly disabled moves exact', () => {
    reset();
    const store = useEditorStore.getState();
    store.moveItem('floor', { x: 2, y: 0, z: 0.58 });
    expect(useEditorStore.getState().scene?.items[1]?.position.z).toBe(0.58);
    store.moveItem('floor', { x: 2, y: 0, z: 0.59 }, undefined, { snap: false });
    expect(useEditorStore.getState().scene?.items[1]?.position.z).toBe(0.59);
  });

  it('does not snap wall items or move an orphan surface guest', () => {
    const surface = { ...scene.items[1]!, id: 'surface', anchor: 'SURFACE' as const };
    reset([scene.items[0]!, surface]);
    const store = useEditorStore.getState();
    store.moveItem('wall', { x: 2, y: 1.4, z: 0.58 }, 0, { snap: true });
    store.moveItem('surface', { x: 2, y: 4, z: 0.58 }, undefined, { snap: true });
    expect(useEditorStore.getState().scene?.items[0]?.position.z).toBe(0.58);
    expect(useEditorStore.getState().scene?.items[1]?.position).toMatchObject({ y: 0, z: 2 });
  });
});

describe('room boundary clamp', () => {
  const reset = (items = scene.items) =>
    useEditorStore.setState({
      scene: { ...scene, items },
      room,
      products: {
        'floor-product': floorProduct,
        'wall-product': wallProduct,
        'fixture-product': fixtureProduct,
      },
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });

  it('never lets a floor item cross a wall, even without snap', () => {
    reset();
    // Room is 4 x 3; the 1 x 1 floor item dragged 1 m past the right wall (x = 4) lands
    // with its edge on the wall instead, not outside it.
    useEditorStore.getState().moveItem('floor', { x: 4.5, y: 0, z: 1 }, undefined, { snap: false });
    expect(useEditorStore.getState().scene?.items[1]?.position).toMatchObject({ x: 3.5, z: 1 });
  });

  it('keeps an orphan surface guest at its saved position', () => {
    const surface = { ...scene.items[1]!, id: 'surface', anchor: 'SURFACE' as const };
    reset([scene.items[0]!, surface]);
    useEditorStore.getState().moveItem('surface', { x: 2, y: 0, z: -2 }, undefined);
    expect(useEditorStore.getState().scene?.items[1]?.position.z).toBeCloseTo(2);
  });

  it('clamps a ceiling fixture the same way', () => {
    reset([fixtureScene.items[2]!]);
    useEditorStore.getState().moveItem('lamp', { x: 2, y: 2, z: 4 }, undefined);
    expect(useEditorStore.getState().scene?.items[0]?.position.z).toBeCloseTo(2.9);
  });

  it('leaves a wall item alone: it is already confined to its own wall', () => {
    reset();
    useEditorStore.getState().moveItem('wall', { x: 10, y: 1.4, z: 0.1 }, 0);
    // Clamped by the wall-length logic in the drag handler, not this store-level polygon clamp —
    // here we only assert the store didn't push it toward the room polygon's z bound (z stays 0.1).
    expect(useEditorStore.getState().scene?.items[0]?.position.z).toBe(0.1);
  });
});

describe('opening drafts', () => {
  const reset = (openings: RoomDocument['openings'] = []) =>
    useEditorStore.setState({
      scene: { ...scene },
      room: { ...room, openings },
      products: { 'floor-product': floorProduct, 'wall-product': wallProduct },
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
      draftOpeningId: null,
    });

  it('adds a door centred on an empty wall, and marks it the draft', () => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, 'DOOR');
    expect(id).not.toBeNull();
    expect(useEditorStore.getState().draftOpeningId).toBe(id);
    const added = useEditorStore.getState().room?.openings.find((o) => o.id === id);
    // Wall 0 is 4 m long; a 0.9 m door centres at (4 - 0.9) / 2 = 1.55.
    expect(added).toMatchObject({ wallIndex: 0, type: 'DOOR', width: 0.9, offset: 1.55 });
  });

  it('drags the draft along its wall without touching other openings', () => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, 'DOOR')!;
    useEditorStore.getState().moveOpeningDraft(0.2);
    expect(useEditorStore.getState().room?.openings.find((o) => o.id === id)?.offset).toBe(0.2);
  });

  it.each([
    ['DOOR', 'FLAT'],
    ['WINDOW', 'GRID'],
  ] as const)('re-keys a confirmed %s finish and keeps its final position and size', (type, style) => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, type)!;
    useEditorStore.getState().setOpeningFinish(id, { style });
    useEditorStore.getState().setOpeningFinish(id, { color: 'anthracite' });
    useEditorStore.getState().moveOpeningDraft(0.4);
    useEditorStore.getState().resizeOpeningDraft({
      width: 1.1,
      height: type === 'DOOR' ? 2.2 : 1.3,
      sillHeight: type === 'DOOR' ? 0 : 0.8,
    });
    const draftRoom = useEditorStore.getState().room!;
    const confirmedRoom = {
      ...draftRoom,
      openings: draftRoom.openings.map((o) => ({ ...o, id: 'server-id' })),
    };
    useEditorStore.getState().confirmOpeningDraft(confirmedRoom);
    const confirmed = useEditorStore.getState();
    expect(confirmed.draftOpeningId).toBeNull();
    expect(confirmed.room?.openings[0]).toMatchObject({
      id: 'server-id', offset: 0.4, width: 1.1,
      height: type === 'DOOR' ? 2.2 : 1.3,
      sillHeight: type === 'DOOR' ? 0 : 0.8,
    });
    expect(confirmed.scene?.openings).toEqual([
      { openingId: 'server-id', style, color: 'anthracite' },
    ]);
    expect(confirmed.past.every((entry) =>
      (entry.openings ?? []).every((finish) => finish.openingId !== id))).toBe(true);
    expect(confirmed.dirty).toBe(true);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.openings).toEqual([
      { openingId: 'server-id', style },
    ]);
  });

  it('cancelling a draft removes it, its finish and its undo history entry', () => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, 'DOOR')!;
    useEditorStore.getState().setOpeningFinish(id, { style: 'FLAT' });
    useEditorStore.getState().setOpeningFinish(id, { color: 'navy' });
    useEditorStore.getState().cancelOpeningDraft();
    expect(useEditorStore.getState().draftOpeningId).toBeNull();
    expect(useEditorStore.getState().room?.openings.some((o) => o.id === id)).toBe(false);
    expect(useEditorStore.getState().scene?.openings).toEqual([]);
    expect(useEditorStore.getState().past.every((entry) =>
      (entry.openings ?? []).every((finish) => finish.openingId !== id))).toBe(true);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.openings).toEqual([]);
  });

  it('confirming (clearDraftOpening) keeps the opening but drops the draft flag', () => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, 'WINDOW')!;
    useEditorStore.getState().clearDraftOpening();
    expect(useEditorStore.getState().draftOpeningId).toBeNull();
    expect(useEditorStore.getState().room?.openings.some((o) => o.id === id)).toBe(true);
  });

  it('places a second opening clear of the first, on the same wall', () => {
    reset();
    const doorId = useEditorStore.getState().addOpeningDraft(0, 'DOOR')!;
    useEditorStore.getState().clearDraftOpening();
    const windowId = useEditorStore.getState().addOpeningDraft(0, 'WINDOW');
    expect(windowId).not.toBeNull();
    const openings = useEditorStore.getState().room?.openings ?? [];
    const door = openings.find((o) => o.id === doorId)!;
    const win = openings.find((o) => o.id === windowId)!;
    expect(door.offset + door.width <= win.offset || win.offset + win.width <= door.offset).toBe(
      true,
    );
  });

  it('refuses to add an opening when the wall has no room left for it', () => {
    // Wall 3 (x = 0) is 3 m long; two 1.4 m doors leave only a 0.2 m sliver.
    reset([
      {
        id: 'a',
        wallIndex: 3,
        type: 'DOOR',
        width: 1.4,
        height: 2.1,
        sillHeight: 0,
        offset: 0,
        swing: 'NONE',
      },
      {
        id: 'b',
        wallIndex: 3,
        type: 'DOOR',
        width: 1.4,
        height: 2.1,
        sillHeight: 0,
        offset: 1.6,
        swing: 'NONE',
      },
    ]);
    const id = useEditorStore.getState().addOpeningDraft(3, 'WINDOW');
    expect(id).toBeNull();
    expect(useEditorStore.getState().draftOpeningId).toBeNull();
    expect(useEditorStore.getState().room?.openings).toHaveLength(2);
  });

  it('starts the new opening where the wall was clicked (task 50-B)', () => {
    reset();
    const id = useEditorStore.getState().addOpeningDraft(0, 'DOOR', 3)!;
    // Centred on 3 m: 3 - 0.9 / 2.
    expect(useEditorStore.getState().room?.openings.find((o) => o.id === id)?.offset).toBeCloseTo(2.55);
  });

  it('falls back to a free spot when the clicked point is taken', () => {
    reset([
      { id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 2.4, swing: 'NONE' },
    ]);
    const id = useEditorStore.getState().addOpeningDraft(0, 'DOOR', 3)!;
    const added = useEditorStore.getState().room!.openings.find((o) => o.id === id)!;
    expect(added.offset + added.width).toBeLessThanOrEqual(2.4 + 1e-9);
  });
});

describe('wall pick purpose (task 50-B)', () => {
  const reset = () =>
    useEditorStore.setState({
      scene: { ...scene },
      room: { ...room, openings: [] },
      sheet: 'wall',
      wallTarget: 'all',
      wallPick: false,
      wallPickPurpose: { kind: 'material' },
      openingPickFailed: false,
      draftOpeningId: null,
    });

  it('a material pick sets the wall target and returns to the wall sheet', () => {
    reset();
    useEditorStore.getState().startWallPick();
    expect(useEditorStore.getState()).toMatchObject({ wallPick: true, sheet: null });
    useEditorStore.getState().finishWallPick(2, 1);
    expect(useEditorStore.getState()).toMatchObject({ wallPick: false, sheet: 'wall', wallTarget: 2 });
    expect(useEditorStore.getState().room?.openings).toHaveLength(0);
  });

  it('an opening pick adds the draft on the clicked wall and reopens the openings sheet', () => {
    reset();
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'WINDOW' });
    useEditorStore.getState().finishWallPick(1, 1.5);
    const state = useEditorStore.getState();
    expect(state).toMatchObject({ wallPick: false, sheet: 'openings', wallTarget: 'all', openingPickFailed: false });
    const draft = state.room?.openings.find((o) => o.id === state.draftOpeningId);
    expect(draft).toMatchObject({ wallIndex: 1, type: 'WINDOW' });
    expect(draft!.offset + draft!.width / 2).toBeCloseTo(1.5);
  });

  it('P3-2g-i: picking a hanging wall for an opening stays in pick mode with the hanging reason and adds nothing', () => {
    reset();
    const room = useEditorStore.getState().room!;
    useEditorStore.setState({
      room: { ...room, structures: [{ id: 'beam', kind: 'WALL', shape: 'RECT', x: 2, z: 1, width: 2, depth: 0.1, rotationY: 0, drop: 0.4 }] },
    });
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'DOOR' });
    useEditorStore.getState().finishStructurePick('beam', 1);
    expect(useEditorStore.getState()).toMatchObject({ wallPick: true, openingPickFailed: 'hanging', draftOpeningId: null });
    expect(useEditorStore.getState().room?.structureOpenings ?? []).toHaveLength(0);
    expect(useEditorStore.getState().addStructureOpeningDraft('beam', 'DOOR')).toBeNull();
  });

  it('flags an opening pick on a wall with no room, and cancel returns to the openings sheet', () => {
    reset();
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'DOOR' });
    useEditorStore.getState().finishWallPick(99, 0);
    expect(useEditorStore.getState()).toMatchObject({ sheet: 'openings', openingPickFailed: 'noRoom', draftOpeningId: null });
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'DOOR' });
    expect(useEditorStore.getState().openingPickFailed).toBe(false);
    useEditorStore.getState().cancelWallPick();
    expect(useEditorStore.getState()).toMatchObject({ wallPick: false, sheet: 'openings' });
  });
});

describe('fixture light controls', () => {
  const reset = (sceneToLoad = fixtureScene) =>
    useEditorStore.setState({
      scene: sceneToLoad,
      room,
      products: { 'fixture-product': fixtureProduct, 'wall-product': wallProduct },
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });

  it('creates, merges and clamps fixture entries while ignoring non-fixtures', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { intensity: 5, colorTemp: 1000 });
    expect(useEditorStore.getState().scene?.lighting.fixtures).toEqual([
      { itemId: 'lamp', on: true, intensity: 3, colorTemp: 2000 },
    ]);
    store.setFixtureLight('lamp', { on: false });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toMatchObject({
      on: false,
      intensity: 3,
    });
    store.setFixtureLight('lamp', { colorTemp: null });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.colorTemp).toBeUndefined();
    store.setFixtureLight('wall', { on: false });
    expect(useEditorStore.getState().scene?.lighting.fixtures).toHaveLength(1);
  });

  it('sets, clamps and clears a spot angle override, ignoring it as a no-op when unset (§11)', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { angle: 5 }); // below the 10° floor
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.angle).toBe(10);
    store.setFixtureLight('lamp', { angle: 120 }); // above the 90° ceiling
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.angle).toBe(90);
    store.setFixtureLight('lamp', { angle: null });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.angle).toBeUndefined();
    const before = useEditorStore.getState().past.length;
    store.setFixtureLight('lamp', { angle: null }); // clearing an already-absent angle is not an edit
    expect(useEditorStore.getState().past).toHaveLength(before);
  });

  it('CV2-20: writes the full beam (clamped 10..150) and removes the legacy half-angle in the same step', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { angle: 30 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.angle).toBe(30);
    store.setFixtureLight('lamp', { beam: 36 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toEqual({ itemId: 'lamp', on: true, intensity: 1, beam: 36 });
    store.setFixtureLight('lamp', { beam: 5 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.beam).toBe(10);
    store.setFixtureLight('lamp', { beam: 400 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.beam).toBe(150);
    store.setFixtureLight('lamp', { beam: null });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.beam).toBeUndefined();
    // A legacy angle stays writable on its own (no beam involved).
    store.setFixtureLight('lamp', { angle: 25 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.angle).toBe(25);
  });

  it('CV2-20: choosing the beam a legacy spot already shows (twice its half-angle) is no edit', () => {
    const spotProduct: EditorProduct = { ...fixtureProduct, id: 'plain-spot', name: 'Spot', fixtureType: 'SPOT' };
    reset({ ...fixtureScene, items: [{ ...fixtureScene.items[1]!, id: 'spot', productId: 'plain-spot' }] });
    useEditorStore.setState({ products: { 'plain-spot': spotProduct } });
    const store = useEditorStore.getState();
    // No entry at all: the default half-angle 50 shows 100.
    store.setFixtureLight('spot', { beam: 100 });
    expect(useEditorStore.getState().scene?.lighting.fixtures).toBeUndefined();
    expect(useEditorStore.getState().past).toHaveLength(0);
    // A stored half-angle of 30 shows 60: tapping 60 keeps `angle` and adds no beam, no history step.
    store.setFixtureLight('spot', { angle: 30 });
    const past = useEditorStore.getState().past.length;
    store.setFixtureLight('spot', { beam: 60 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toEqual({ itemId: 'spot', on: true, intensity: 1, angle: 30 });
    expect(useEditorStore.getState().past).toHaveLength(past);
    // Any other beam is an edit and replaces the angle.
    store.setFixtureLight('spot', { beam: 61 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toEqual({ itemId: 'spot', on: true, intensity: 1, beam: 61 });
  });

  it('CV2-20: a beam the product would ignore is not written and the legacy angle stays (spec 6.5)', () => {
    const spotProduct: EditorProduct = { ...fixtureProduct, id: DEFAULT_SPOT_PRODUCT_ID, name: 'Spot', fixtureType: 'SPOT' };
    reset({
      ...fixtureScene,
      items: [{ ...fixtureScene.items[1]!, id: 'spot', productId: DEFAULT_SPOT_PRODUCT_ID }],
    });
    useEditorStore.setState({ products: { [DEFAULT_SPOT_PRODUCT_ID]: spotProduct } });
    const store = useEditorStore.getState();
    store.setFixtureLight('spot', { angle: 30 });
    const past = useEditorStore.getState().past.length;
    store.setFixtureLight('spot', { beam: 45 }); // the slim spot offers 24, 36, 60, 100
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toEqual({ itemId: 'spot', on: true, intensity: 1, angle: 30 });
    expect(useEditorStore.getState().past).toHaveLength(past); // refused: no edit, no history step
    store.setFixtureLight('spot', { beam: 36 });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toEqual({ itemId: 'spot', on: true, intensity: 1, beam: 36 });
  });

  it('CV2-20: sets and clears an optic; CLEAR and null clear it; the same value twice is not an edit', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { optic: 'HONEYCOMB' });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.optic).toBe('HONEYCOMB');
    const before = useEditorStore.getState().past.length;
    store.setFixtureLight('lamp', { optic: 'HONEYCOMB' });
    expect(useEditorStore.getState().past).toHaveLength(before);
    store.setFixtureLight('lamp', { optic: 'CLEAR' });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.optic).toBeUndefined();
    store.setFixtureLight('lamp', { optic: 'WASH' });
    store.setFixtureLight('lamp', { optic: null });
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.optic).toBeUndefined();
    const settled = useEditorStore.getState().past.length;
    store.setFixtureLight('lamp', { optic: null, beam: null });
    expect(useEditorStore.getState().past).toHaveLength(settled);
  });

  it('turns a slider drag into one undo entry from its pre-drag scene', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { intensity: 0.5 }, { transient: true });
    store.setFixtureLight('lamp', { intensity: 1.5 }, { transient: true });
    store.setFixtureLight('lamp', { intensity: 1.5 });
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]?.intensity).toBe(1.5);
    store.undo();
    expect(useEditorStore.getState().scene?.lighting.fixtures).toBeUndefined();
  });

  it('does not record a second, identical edit when the slider is released and then blurred', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { intensity: 1.5 }, { transient: true });
    store.setFixtureLight('lamp', { intensity: 1.5 }); // pointer up
    const afterRelease = useEditorStore.getState();
    store.setFixtureLight('lamp', { intensity: 1.5 }); // blur reports the same value again
    const afterBlur = useEditorStore.getState();
    expect(afterBlur.past).toHaveLength(1);
    expect(afterBlur.scene).toBe(afterRelease.scene);
    // A no-op patch on a lamp with no entry yet is not an edit either.
    reset();
    useEditorStore.getState().setFixtureLight('lamp', { intensity: 1 });
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(useEditorStore.getState().dirty).toBe(false);
  });

  it('makes toggles undoable and restores removed fixture entries', () => {
    reset();
    const store = useEditorStore.getState();
    store.setFixtureLight('lamp', { on: false });
    expect(useEditorStore.getState().past).toHaveLength(1);
    store.undo();
    expect(useEditorStore.getState().scene?.lighting.fixtures).toBeUndefined();

    store.setFixtureLight('lamp', { on: false });
    store.removeItem('lamp');
    expect(useEditorStore.getState().scene?.lighting.fixtures).toEqual([]);
    store.undo();
    expect(useEditorStore.getState().scene?.lighting.fixtures?.[0]).toMatchObject({
      itemId: 'lamp',
      on: false,
    });
  });

  it('loads legacy scenes without creating a fixtures array or dirty state', () => {
    reset();
    useEditorStore.getState().load({
      designId: 'legacy',
      roomId: 'room',
      name: 'Legacy',
      version: 1,
      room,
      scene: fixtureScene,
      products: [fixtureProduct],
    });
    expect(useEditorStore.getState().scene?.lighting.fixtures).toBeUndefined();
    expect(useEditorStore.getState().dirty).toBe(false);
  });
});

describe('exterior light controls', () => {
  const reset = (sceneToLoad = scene) =>
    useEditorStore.setState({
      scene: sceneToLoad,
      room,
      products: {},
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });

  it('turns a transient sun drag into one undo entry and clamps values', () => {
    reset();
    const store = useEditorStore.getState();
    store.setExteriorLight({ azimuth: -10, elevation: 1, intensity: 4 }, { transient: true });
    store.setExteriorLight({ azimuth: 135, elevation: 35, intensity: 1.5 }, { transient: true });
    store.setExteriorLight({ azimuth: 135, elevation: 35, intensity: 1.5 });
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().scene?.lighting.exterior).toMatchObject({
      azimuth: 135,
      elevation: 35,
      intensity: 1.5,
    });
    store.undo();
    expect(useEditorStore.getState().scene?.lighting.exterior).toBeUndefined();
  });

  it('does not dirty an untouched legacy scene and reset removes the exterior key', () => {
    reset();
    const store = useEditorStore.getState();
    store.setExteriorLight(DEFAULT_EXTERIOR);
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(useEditorStore.getState().dirty).toBe(false);
    store.setExteriorLight({ azimuth: 120, colorTemp: 2700 });
    expect(useEditorStore.getState().scene?.lighting.exterior).toBeDefined();
    store.resetExteriorLight();
    expect(useEditorStore.getState().scene?.lighting.exterior).toBeUndefined();
  });

  it('switches day/night mode as one undo step, clearing colour back to daylight on return (§12)', () => {
    reset();
    const store = useEditorStore.getState();
    store.setExteriorLight({ azimuth: 200, elevation: 40 });
    expect(useEditorStore.getState().past).toHaveLength(1);

    store.setExteriorLight({ mode: 'MOON', ...NIGHT_PRESET });
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(useEditorStore.getState().scene?.lighting.exterior).toMatchObject({
      mode: 'MOON',
      intensity: NIGHT_PRESET.intensity,
      colorTemp: NIGHT_PRESET.colorTemp,
      azimuth: 200, // the sun/moon's own position survives the mode switch
      elevation: 40,
    });

    store.setExteriorLight({ mode: 'SUN', ...DAY_PRESET });
    expect(useEditorStore.getState().past).toHaveLength(3);
    const exterior = useEditorStore.getState().scene?.lighting.exterior;
    expect(exterior?.mode).toBe('SUN');
    expect(exterior?.intensity).toBe(DAY_PRESET.intensity);
    expect(exterior?.colorTemp).toBeUndefined(); // cleared, not left at the moon's 6500 K

    // Re-selecting the mode it is already in is not an edit.
    store.setExteriorLight({ mode: 'SUN', ...DAY_PRESET });
    expect(useEditorStore.getState().past).toHaveLength(3);

    store.undo();
    expect(useEditorStore.getState().scene?.lighting.exterior?.mode).toBe('MOON');
  });
});

describe('raised floor levels', () => {
  const raisedRoom: RoomDocument = {
    ...room,
    raisedAreas: [{ id: 'platform', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.15 }],
  };
  const floorProduct: EditorProduct = {
    ...wallProduct,
    id: 'floor-product',
    anchorType: 'FLOOR',
    width: 0.4,
    depth: 0.4,
    height: 0.5,
  };

  it('adds a floor item at the platform level and crosses the step in one undo entry', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room: raisedRoom,
      products: {},
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });
    const store = useEditorStore.getState();
    const id = added(store.addItem(floorProduct, { x: 2, z: 1.8 }));
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(0.15);
    expect(useEditorStore.getState().past).toHaveLength(1);
    store.setDragging(true);
    store.moveItem(id, { x: 3.5, y: 0.15, z: 1.8 });
    store.moveItem(id, { x: 3.6, y: 0.15, z: 1.8 });
    store.setDragging(false);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(0);
    expect(useEditorStore.getState().past).toHaveLength(2);
    store.undo();
    expect(useEditorStore.getState().scene?.items[0]?.position).toMatchObject({ x: 2, y: 0.15 });
    store.redo();
    expect(useEditorStore.getState().scene?.items[0]?.position).toMatchObject({ x: 3.6, y: 0 });
  });

  it('relevels floors while preserving orphan surface geometry without an undo entry', () => {
    const surface = { ...scene.items[1]!, id: 'surface', anchor: 'SURFACE' as const };
    useEditorStore.setState({
      scene: { ...scene, items: [scene.items[0]!, scene.items[1]!, surface] },
      room,
      products: { 'floor-product': floorProduct },
      past: [],
      future: [],
      dirty: false,
    });
    useEditorStore.getState().setRoom(raisedRoom);
    const state = useEditorStore.getState();
    expect(state.scene?.items.map((item) => item.position.y)).toEqual([1.4, 0.15, 0]);
    expect(state.dirty).toBe(true);
    expect(state.past).toHaveLength(0);
    expect(state.lastChangeAt).toBeTypeOf('number');
    useEditorStore.getState().setRoom(room);
    expect(useEditorStore.getState().scene?.items.map((item) => item.position.y)).toEqual([
      1.4, 0, 0,
    ]);
    expect(useEditorStore.getState().past).toHaveLength(0);
  });
});

describe('replacing a placed item', () => {
  const raisedRoom: RoomDocument = {
    ...room,
    raisedAreas: [{ id: 'platform', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.15 }],
  };
  const tallerFloorProduct: EditorProduct = { ...floorProduct, id: 'floor-product-2', height: 0.9 };
  const tallWallProduct: EditorProduct = { ...wallProduct, id: 'wall-product-tall', height: 2 };
  const shortWallProduct: EditorProduct = { ...wallProduct, id: 'wall-product-short', height: 1 };
  const lowCeilingProduct: EditorProduct = {
    ...fixtureProduct,
    id: 'ceiling-product-2',
    height: 0.5,
  };
  const plainCeilingProduct: EditorProduct = {
    ...fixtureProduct,
    id: 'ceiling-plain',
    fixtureType: 'NONE',
  };

  const reset = (
    sceneToLoad: SceneDocument = scene,
    roomToLoad: RoomDocument = room,
    productsToLoad: Record<string, EditorProduct> = {
      'floor-product': floorProduct,
      'wall-product': wallProduct,
      'fixture-product': fixtureProduct,
    },
  ) =>
    useEditorStore.setState({
      scene: sceneToLoad,
      room: roomToLoad,
      products: productsToLoad,
      past: [],
      future: [],
      dirty: false,
      dragging: false,
      dragStartScene: null,
    });

  it('keeps the item id, resets the variant, and recomputes a stale floor elevation from the room', () => {
    // The item's stored y (0) is stale for its (2, 2) position on this raised room — replace must
    // recompute it, not merely carry the old value forward.
    const items = [{ ...scene.items[1]!, position: { x: 2, y: 0, z: 1.5 }, variantId: 'v1' }];
    reset({ ...scene, items }, raisedRoom);
    useEditorStore.getState().replaceItem('floor', tallerFloorProduct);
    const state = useEditorStore.getState();
    const item = state.scene!.items[0]!;
    expect(item.id).toBe('floor');
    expect(item.productId).toBe('floor-product-2');
    expect(item.variantId).toBeNull();
    expect(item.position).toMatchObject({ x: 2, y: 0.15, z: 1.5 });
  });

  it("clamps a wall item to the new, taller product's ceiling limit", () => {
    reset(); // 'wall' item sits at y = 1.4 in a 2.7 m room
    useEditorStore.getState().replaceItem('wall', tallWallProduct);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBeCloseTo(0.7); // 2.7 - 2
  });

  it('leaves a wall item alone when the new, shorter product still fits at its current height', () => {
    reset(); // 'wall' item sits at y = 1.4; maxY for a 1 m product is 2.7 - 1 = 1.7
    useEditorStore.getState().replaceItem('wall', shortWallProduct);
    expect(useEditorStore.getState().scene?.items[0]?.position.y).toBe(1.4);
  });

  it('re-attaches a wall item that has no wall index to its nearest wall when it is replaced (B5)', () => {
    // A thin print flush on wall 0 whose wall index was never stored: a deeper replacement must not poke through the wall.
    const thin: EditorProduct = { ...wallProduct, id: 'thin-print', width: 0.4, depth: 0.013, height: 0.4 };
    const clock: EditorProduct = { ...wallProduct, id: 'clock', width: 0.3, depth: 0.06, height: 0.3 };
    const { wallIndex: _wallIndex, ...legacy } = scene.items[0]!;
    reset(
      { ...scene, items: [{ ...legacy, productId: 'thin-print', position: { x: 2.5, y: 1.4, z: 0.0065 } }] },
      room,
      { 'thin-print': thin, clock },
    );
    const result = useEditorStore.getState().replaceItem('wall', clock);
    expect(result.ok).toBe(true);
    const item = useEditorStore.getState().scene!.items[0]!;
    expect(item).toMatchObject({ productId: 'clock', wallIndex: 0, rotationY: 0 });
    expect(item.position.x).toBeCloseTo(2.5);
    expect(item.position.z).toBeCloseTo(0.03); // back face flush, half the new depth
    expect(useEditorStore.getState().validation!.issues.map((i) => i.code)).not.toContain('ROOM_BOUNDARY');
  });

  it('refuses to replace a wall item that has no wall index when no wall can hold the replacement', () => {
    const wide: EditorProduct = { ...wallProduct, id: 'too-wide', width: 6, depth: 0.05, height: 0.4 };
    const { wallIndex: _wallIndex, ...legacy } = scene.items[0]!;
    reset({ ...scene, items: [{ ...legacy, position: { x: 2, y: 1.4, z: 0.1 } }] }, room, {
      'wall-product': wallProduct,
      'too-wide': wide,
    });
    const before = useEditorStore.getState().scene;
    expect(useEditorStore.getState().replaceItem('wall', wide)).toEqual({ ok: false, reason: 'editor.mount.noWall' });
    expect(useEditorStore.getState().scene).toBe(before);
  });

  it('keeps a replaced wall item flush on a non-first wall and re-faces it (B5)', () => {
    const clock: EditorProduct = { ...wallProduct, id: 'clock', width: 0.3, depth: 0.06, height: 0.3 };
    reset(
      { ...scene, items: [{ ...scene.items[0]!, wallIndex: 2, rotationY: 0, position: { x: 1, y: 1.4, z: 2.9 } }] },
      room,
      { 'wall-product': wallProduct, clock },
    );
    expect(useEditorStore.getState().replaceItem('wall', clock).ok).toBe(true);
    const item = useEditorStore.getState().scene!.items[0]!;
    expect(item.wallIndex).toBe(2);
    expect(item.position.z).toBeCloseTo(2.97); // wall z = 3, centre half the depth in front
    expect(item.rotationY).toBeCloseTo(Math.PI);
    expect(useEditorStore.getState().validation!.issues.map((i) => i.code)).not.toContain('ROOM_BOUNDARY');
  });

  it('puts a ceiling item flush again for the new product, like a fresh add', () => {
    reset(fixtureScene, room, { 'fixture-product': fixtureProduct, 'wall-product': wallProduct });
    useEditorStore.getState().replaceItem('lamp', lowCeilingProduct);
    expect(useEditorStore.getState().scene?.items[2]?.position.y).toBeCloseTo(2.2); // 2.7 - 0.5
  });

  it('clears the fixture light override when the new product is not a fixture', () => {
    reset(
      {
        ...fixtureScene,
        lighting: {
          ...fixtureScene.lighting,
          fixtureItemId: 'lamp',
          fixtures: [{ itemId: 'lamp', on: false, intensity: 2 }],
        },
      },
      room,
      { 'fixture-product': fixtureProduct, 'wall-product': wallProduct },
    );
    useEditorStore.getState().replaceItem('lamp', plainCeilingProduct);
    const state = useEditorStore.getState();
    expect(state.scene?.lighting.fixtureItemId).toBeNull();
    expect(state.scene?.lighting.fixtures).toEqual([]);
  });

  it('is a single undo step that restores the previous product', () => {
    reset();
    useEditorStore.getState().replaceItem('floor', tallerFloorProduct);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().scene?.items[1]?.productId).toBe('floor-product-2');
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.items[1]?.productId).toBe('floor-product');
  });

  it('is a no-op for an item id that does not exist', () => {
    reset();
    useEditorStore.getState().replaceItem('missing', tallerFloorProduct);
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().past).toHaveLength(0);
  });
});

describe('marking a save as done (B7)', () => {
  const reset = () =>
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false, name: 'Tasarım', version: 1 });

  it('clears the dirty flag when nothing changed while the request was in flight', () => {
    reset();
    useEditorStore.getState().moveItem('floor', { x: 1, y: 0, z: 1 });
    const sent = useEditorStore.getState();
    expect(sent.dirty).toBe(true);
    sent.markSaved(2, sent.scene!, { scene: sent.scene!, name: sent.name });
    expect(useEditorStore.getState().dirty).toBe(false);
    expect(useEditorStore.getState().version).toBe(2);
  });

  it('stays dirty when an item was moved after the request left, so the move is not lost', () => {
    reset();
    useEditorStore.getState().moveItem('floor', { x: 1, y: 0, z: 1 });
    const sent = useEditorStore.getState(); // what the PUT carried
    useEditorStore.getState().moveItem('floor', { x: 2, y: 0, z: 2 }); // edited while the save was pending
    sent.markSaved(2, sent.scene!, { scene: sent.scene!, name: sent.name });
    const after = useEditorStore.getState();
    expect(after.version).toBe(2); // the next save is based on the version just stored
    expect(after.dirty).toBe(true);
    expect(after.scene!.items[1]!.position).toMatchObject({ x: 2, z: 2 });
  });

  it('stays dirty when the name was changed after the request left', () => {
    reset();
    const sent = useEditorStore.getState();
    useEditorStore.getState().setName('Yeni ad');
    sent.markSaved(2, scene, { scene: sent.scene!, name: sent.name });
    expect(useEditorStore.getState().dirty).toBe(true);
  });
});

describe('adding products', () => {
  it('places a product that has a 3D model', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    const before = useEditorStore.getState().scene!.items.length;
    useEditorStore.getState().addItem(wallProduct);
    expect(useEditorStore.getState().scene!.items).toHaveLength(before + 1);
  });

  it('refuses a product without a 3D model and leaves the scene untouched', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    const before = useEditorStore.getState().scene!.items.length;
    useEditorStore.getState().addItem({ ...wallProduct, asset: null });
    useEditorStore.getState().addItem({
      ...wallProduct,
      asset: { id: 'asset-empty', version: 1, tier: 'TIER_1', glbUrl: null },
    });
    const state = useEditorStore.getState();
    expect(state.scene!.items).toHaveLength(before);
    expect(state.past).toHaveLength(0);
    expect(state.dirty).toBe(false);
  });
});

describe('adding a bundle (task 19)', () => {
  const sofaProduct: EditorProduct = { ...floorProduct, id: 'sofa-product', name: 'Sofa' };
  const tableProduct: EditorProduct = { ...floorProduct, id: 'table-product', name: 'Table' };
  const bundleProduct: EditorProduct = {
    ...floorProduct,
    id: 'bundle-product',
    name: 'Living room set',
    isBundle: true,
    asset: null,
    bundleMembers: [
      { offsetX: 0, offsetY: 0, offsetZ: -0.5, rotationDelta: 0, product: sofaProduct },
      { offsetX: 1.2, offsetY: 0, offsetZ: 0.2, rotationDelta: Math.PI / 4, product: tableProduct },
    ],
  };

  it('places every member at base + its own offset, in one undo step', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dirty: false,
    });
    const result = useEditorStore.getState().addBundle(bundleProduct, { x: 2, z: 1.5 });
    expect(result.ok).toBe(true);
    const ids = result.ok ? result.value : [];
    const state = useEditorStore.getState();
    expect(ids).toHaveLength(2);
    expect(state.scene!.items).toHaveLength(2);
    expect(state.past).toHaveLength(1); // a single commit for the whole group
    expect(state.scene!.items[0]).toMatchObject({
      id: ids[0],
      productId: 'sofa-product',
      position: { x: 2, z: 1 },
      rotationY: 0,
    });
    expect(state.scene!.items[1]).toMatchObject({
      id: ids[1],
      productId: 'table-product',
      position: { x: 3.2, z: 1.7 },
      rotationY: Math.PI / 4,
    });
    // Each member is registered as an ordinary product — the bundle carries no memory in the scene.
    expect(state.products['sofa-product']).toBeDefined();
    expect(state.products['table-product']).toBeDefined();
  });

  it('uses measured bounds for a wall-mounted bundle member', () => {
    const mirror: EditorProduct = {
      ...wallProduct,
      width: 0.58,
      depth: 0.04,
      height: 0.86,
      asset: { ...wallProduct.asset!, boundsWidth: 0.72, boundsDepth: 0.05, boundsHeight: 1.7 },
    };
    useEditorStore.setState({ scene: { ...scene, items: [] }, room, products: {}, past: [], future: [] });
    const ids = useEditorStore.getState().addBundle({
      ...bundleProduct,
      bundleMembers: [{ offsetX: 0.4, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: mirror }],
    });
    expect(ids).toMatchObject({ ok: true, value: [expect.any(String)] });
    const placed = useEditorStore.getState().scene!.items[0]!;
    expect(placed.position.x).toBeCloseTo(2.4);
    expect(placed.position.y).toBeCloseTo(1);
    expect(placed.position.z).toBeCloseTo(0.025);
    expect(useEditorStore.getState().validation?.issues.filter((issue) => issue.severity === 'BLOCK')).toEqual([]);
  });

  it('undoes the whole group at once', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dirty: false,
    });
    useEditorStore.getState().addBundle(bundleProduct);
    expect(useEditorStore.getState().scene!.items).toHaveLength(2);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.items).toHaveLength(0);
  });

  it('refuses a bundle with no members, or with a member missing a 3D model', () => {
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room,
      products: {},
      past: [],
      future: [],
      dirty: false,
    });
    const store = useEditorStore.getState();

    expect(store.addBundle({ ...bundleProduct, bundleMembers: [] })).toMatchObject({ ok: false });
    expect(useEditorStore.getState().scene!.items).toHaveLength(0);
    expect(useEditorStore.getState().past).toHaveLength(0);

    const brokenMember = { ...tableProduct, asset: null };
    expect(
      store.addBundle({
        ...bundleProduct,
        bundleMembers: [
          bundleProduct.bundleMembers![0]!,
          { ...bundleProduct.bundleMembers![1]!, product: brokenMember },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(useEditorStore.getState().scene!.items).toHaveLength(0);
    expect(useEditorStore.getState().past).toHaveLength(0);
  });
});

describe('plan zoom', () => {
  const reset = () =>
    useEditorStore.setState({
      cameraMode: 'FLOOR_PLAN',
      planZoom: 1,
      zoomAtLimit: { in: false, out: false },
      cameraRequest: null,
    });

  it('zooms the plan in and out and stops at the bounds, flagging the limit', () => {
    reset();
    const store = () => useEditorStore.getState();
    for (let i = 0; i < 40; i++) store().requestCamera('zoomIn');
    expect(store().planZoom).toBe(3);
    expect(store().zoomAtLimit).toEqual({ in: true, out: false });
    for (let i = 0; i < 80; i++) store().requestCamera('zoomOut');
    expect(store().planZoom).toBe(0.5);
    expect(store().zoomAtLimit).toEqual({ in: false, out: true });
  });

  it('a reset request and re-entering the plan both return to the default zoom', () => {
    reset();
    useEditorStore.getState().requestCamera('zoomIn');
    expect(useEditorStore.getState().planZoom).toBeGreaterThan(1);
    useEditorStore.getState().requestCamera('reset');
    expect(useEditorStore.getState().planZoom).toBe(1);

    useEditorStore.getState().requestCamera('zoomIn');
    useEditorStore.getState().setCameraMode('ORBIT');
    useEditorStore.getState().setCameraMode('FLOOR_PLAN');
    expect(useEditorStore.getState().planZoom).toBe(1);
    expect(useEditorStore.getState().zoomAtLimit).toEqual({ in: false, out: false });
  });

  it('leaves the plan zoom alone when a 3D view handles the request', () => {
    reset();
    useEditorStore.getState().setCameraMode('ORBIT');
    useEditorStore.getState().requestCamera('zoomIn');
    expect(useEditorStore.getState().planZoom).toBe(1);
    expect(useEditorStore.getState().cameraRequest?.kind).toBe('zoomIn');
  });
});

describe('removing an item that carries others', () => {
  it('prunes the lamp overrides of the children it removes with it', () => {
    const parent = { ...fixtureScene.items[0]!, id: 'parent' };
    const child = { ...fixtureScene.items[0]!, id: 'child', parentItemId: 'parent' };
    useEditorStore.setState({
      scene: {
        ...fixtureScene,
        items: [parent, child],
        lighting: {
          ...fixtureScene.lighting,
          fixtureItemId: 'child',
          fixtures: [
            { itemId: 'parent', on: true, intensity: 1 },
            { itemId: 'child', on: false, intensity: 2 },
          ],
        },
      },
      room,
      products: { 'fixture-product': fixtureProduct, 'wall-product': wallProduct },
      past: [],
      future: [],
    });
    useEditorStore.getState().removeItem('parent');
    const next = useEditorStore.getState().scene!;
    expect(next.items).toHaveLength(0);
    expect(next.lighting.fixtures).toEqual([]);
    expect(next.lighting.fixtureItemId).toBeNull();
  });
});

describe('measurement choices', () => {
  it('switches room, product dimensions and product spacing independently', () => {
    useEditorStore.setState({ measurements: { room: false, dimensions: false, spacing: false, person: false } });
    const store = useEditorStore.getState();
    store.toggleMeasurement('dimensions');
    expect(useEditorStore.getState().measurements).toEqual({
      room: false,
      dimensions: true,
      spacing: false,
      person: false,
    });
    store.toggleMeasurement('room');
    store.toggleMeasurement('spacing');
    expect(useEditorStore.getState().measurements).toEqual({
      room: true,
      dimensions: true,
      spacing: true,
      person: false,
    });
    store.toggleMeasurement('dimensions');
    expect(useEditorStore.getState().measurements).toEqual({
      room: true,
      dimensions: false,
      spacing: true,
      person: false,
    });
    // HUMAN-01: the human figure is a fourth, independent choice.
    store.toggleMeasurement('person');
    expect(useEditorStore.getState().measurements).toEqual({
      room: true,
      dimensions: false,
      spacing: true,
      person: true,
    });
  });
});

describe('elevation wall bookkeeping', () => {
  it('starts at the first wall on load and is clamped when the room loses walls', () => {
    useEditorStore.setState({ elevationWall: 3 });
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'r',
      name: 'n',
      version: 1,
      room,
      scene: fixtureScene,
      products: [fixtureProduct, wallProduct],
    });
    expect(useEditorStore.getState().elevationWall).toBe(0);
    useEditorStore.getState().setElevationWall(3);
    useEditorStore.getState().setRoom({
      ...room,
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 3],
      ],
    });
    expect(useEditorStore.getState().elevationWall).toBe(2);
  });
});

describe('ceiling material', () => {
  it('sets the ceiling as one undo step, and undo / redo restore it', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    expect(useEditorStore.getState().scene?.ceiling).toBeUndefined();

    useEditorStore.getState().setCeiling('ceiling/paint-sage');
    expect(useEditorStore.getState().scene?.ceiling).toEqual({ key: 'ceiling/paint-sage' });
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().dirty).toBe(true);

    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.ceiling).toBeUndefined();
    useEditorStore.getState().redo();
    expect(useEditorStore.getState().scene?.ceiling).toEqual({ key: 'ceiling/paint-sage' });
  });

  it('leaves floor, walls and everything else untouched', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    useEditorStore.getState().setCeiling('ceiling/wood-veneer');
    const next = useEditorStore.getState().scene!;
    expect(next.floor).toEqual(scene.floor);
    expect(next.defaultWall).toEqual(scene.defaultWall);
    expect(next.walls).toEqual(scene.walls);
    expect(next.items).toEqual(scene.items);
  });
});

describe('baseboard (§13)', () => {
  const reset = () =>
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });

  it('is absent until turned on, then defaults to 10 cm, as one undo step', () => {
    reset();
    expect(useEditorStore.getState().scene?.baseboard).toBeUndefined();
    useEditorStore.getState().setBaseboardMaterial('wall/paint-white');
    expect(useEditorStore.getState().scene?.baseboard).toEqual({
      key: 'wall/paint-white',
      height: 0.1,
      thickness: 0.015,
    });
    expect(useEditorStore.getState().past).toHaveLength(1);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.baseboard).toBeUndefined();
  });

  it('changing the colour while on keeps the current height and thickness', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardMaterial('wall/paint-white');
    store.setBaseboardHeight(0.15);
    store.setBaseboardThickness(0.025);
    store.setBaseboardMaterial('wall/paint-sage');
    expect(useEditorStore.getState().scene?.baseboard).toEqual({
      key: 'wall/paint-sage',
      height: 0.15,
      thickness: 0.025,
    });
  });

  it('turning it back off removes the field entirely, not just an "off" flag', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardMaterial('wall/paint-white');
    store.setBaseboardMaterial(null);
    expect(useEditorStore.getState().scene?.baseboard).toBeUndefined();
    expect('baseboard' in useEditorStore.getState().scene!).toBe(false);
  });

  it('clamps the height to the realistic skirting-board range', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardMaterial('wall/paint-white');
    store.setBaseboardHeight(0.5);
    expect(useEditorStore.getState().scene?.baseboard?.height).toBeCloseTo(0.2);
    store.setBaseboardHeight(0.01);
    expect(useEditorStore.getState().scene?.baseboard?.height).toBeCloseTo(0.04);
  });

  it('clamps thickness to 8–30 mm and ignores edits while off', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardThickness(0.02);
    expect(useEditorStore.getState().past).toHaveLength(0);
    store.setBaseboardMaterial('wall/paint-white');
    store.setBaseboardThickness(0.1);
    expect(useEditorStore.getState().scene?.baseboard?.thickness).toBeCloseTo(0.03);
    store.setBaseboardThickness(0.001);
    expect(useEditorStore.getState().scene?.baseboard?.thickness).toBeCloseTo(0.008);
  });

  it('turns a thickness drag into one undo entry', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardMaterial('wall/paint-white');
    store.setBaseboardThickness(0.02, { transient: true });
    store.setBaseboardThickness(0.03, { transient: true });
    store.setBaseboardThickness(0.03);
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(useEditorStore.getState().scene?.baseboard?.thickness).toBeCloseTo(0.03);
    store.undo();
    expect(useEditorStore.getState().scene?.baseboard?.thickness).toBeCloseTo(0.015);
  });

  it('is a no-op while off (no field to update, no undo entry)', () => {
    reset();
    useEditorStore.getState().setBaseboardHeight(0.15);
    expect(useEditorStore.getState().scene?.baseboard).toBeUndefined();
    expect(useEditorStore.getState().past).toHaveLength(0);
  });

  it('turns a height drag into one undo entry from its pre-drag value', () => {
    reset();
    const store = useEditorStore.getState();
    store.setBaseboardMaterial('wall/paint-white'); // 1 undo entry so far
    store.setBaseboardHeight(0.12, { transient: true });
    store.setBaseboardHeight(0.18, { transient: true });
    store.setBaseboardHeight(0.18);
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(useEditorStore.getState().scene?.baseboard?.height).toBeCloseTo(0.18);
    store.undo();
    expect(useEditorStore.getState().scene?.baseboard?.height).toBeCloseTo(0.1);
  });
});

describe('hover state', () => {
  it('sets and clears the hovered item independently of selection', () => {
    useEditorStore.setState({ scene, room, products: {}, selectedId: null, hoveredItemId: null });
    useEditorStore.getState().setHoveredItem('floor');
    expect(useEditorStore.getState().hoveredItemId).toBe('floor');
    expect(useEditorStore.getState().selectedId).toBeNull();
    useEditorStore.getState().setHoveredItem(null);
    expect(useEditorStore.getState().hoveredItemId).toBeNull();
  });

  it('clears the hovered item once it is removed from the scene', () => {
    useEditorStore.setState({
      scene,
      room,
      products: { 'floor-product': floorProduct, 'wall-product': wallProduct },
      selectedId: null,
      hoveredItemId: 'floor',
      past: [],
      future: [],
    });
    useEditorStore.getState().removeItem('floor');
    expect(useEditorStore.getState().hoveredItemId).toBeNull();
  });

  it('tracks the hovered non-item handle and camera-orbit state independently', () => {
    useEditorStore.setState({ hoveredHandle: null, orbiting: false });
    useEditorStore.getState().setHoveredHandle('height');
    expect(useEditorStore.getState().hoveredHandle).toBe('height');
    useEditorStore.getState().setOrbiting(true);
    expect(useEditorStore.getState().orbiting).toBe(true);
    expect(useEditorStore.getState().hoveredHandle).toBe('height'); // unrelated to orbiting
  });
});

describe('per-design captured edits', () => {
  const capturedRoom: RoomDocument = {
    ...room,
    capturedObjects: [
      {
        id: 'scan',
        category: 'appliances.refrigerator',
        anchor: 'FLOOR',
        width: 0.6,
        depth: 0.7,
        height: 1.8,
        position: { x: 2, y: 0, z: 1.5 },
        rotationY: 0.4,
        visible: true,
        userCorrected: false,
        colorHex: '#eeeeee',
      },
    ],
  };
  const original: SceneDocument = { ...scene, items: [] };
  const reset = (r = capturedRoom, s = original) => {
    useEditorStore
      .getState()
      .load({
        designId: 'd',
        roomId: 'r',
        name: 'D',
        version: 1,
        room: r,
        scene: s,
        products: [floorProduct, wallProduct, fixtureProduct],
      });
  };
  const oneUndo = (action: () => void) => {
    const before = useEditorStore.getState().scene;
    const count = useEditorStore.getState().past.length;
    action();
    const after = useEditorStore.getState().scene;
    expect(after).not.toEqual(before);
    expect(useEditorStore.getState().past).toHaveLength(count + 1);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene).toEqual(before);
    useEditorStore.getState().redo();
    expect(useEditorStore.getState().scene).toEqual(after);
  };
  it('mutually excludes selections and clears captured selection on load and invalid redo', () => {
    reset();
    const store = useEditorStore.getState();
    store.select('item');
    store.selectCaptured('scan');
    expect(useEditorStore.getState()).toMatchObject({
      selectedId: null,
      selectedCapturedId: 'scan',
    });
    store.select('item');
    expect(useEditorStore.getState().selectedCapturedId).toBeNull();
    store.selectCaptured('missing');
    expect(useEditorStore.getState().selectedId).toBe('item');
    store.selectCaptured('scan');
    store.hideCaptured('scan', true);
    store.undo();
    store.selectCaptured('scan');
    store.redo();
    expect(useEditorStore.getState().selectedCapturedId).toBeNull();
    reset();
    expect(useEditorStore.getState().selectedCapturedId).toBeNull();
  });
  it('hide/show, colour/clear, rotate, absolute angle, nudge and reset each use one undo step', () => {
    reset();
    const store = useEditorStore.getState();
    oneUndo(() => store.hideCaptured('scan', true));
    oneUndo(() => store.hideCaptured('scan', false));
    expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
    oneUndo(() => store.colorCaptured('scan', '#123456'));
    oneUndo(() => store.colorCaptured('scan'));
    oneUndo(() => store.rotateCaptured('scan', Math.PI / 12));
    oneUndo(() => store.setCapturedRotation('scan', 1));
    oneUndo(() => store.nudgeCaptured('scan', 0.05, -0.01));
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.move).toMatchObject({
      dx: 0.05,
      dz: -0.01,
    });
    oneUndo(() => store.resetCaptured('scan'));
    expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
    expect(useEditorStore.getState().room).toEqual(capturedRoom);
    reset(capturedRoom, original);
    expect(useEditorStore.getState().scene).toEqual(original);
  });
  it('rejects empty/no-op writes and drops zero deltas without changing legacy payload', () => {
    reset();
    const store = useEditorStore.getState();
    store.resetCaptured('scan');
    store.hideCaptured('scan', false);
    store.colorCaptured('scan');
    store.colorCaptured('scan', '#ABCDEF');
    store.nudgeCaptured('scan', 0, 0);
    expect(useEditorStore.getState().past).toHaveLength(0);
    store.nudgeCaptured('scan', 0.05, 0);
    store.nudgeCaptured('scan', -0.05, 0);
    expect(useEditorStore.getState().scene).toEqual(original);
    expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
  });
  it.each(['structure.column', 'openings.door', 'surfaces.floor.wood'])(
    'allows only hide and colour for %s',
    (category) => {
      reset({
        ...capturedRoom,
        capturedObjects: [{ ...capturedRoom.capturedObjects[0]!, category }],
      });
      const store = useEditorStore.getState();
      store.nudgeCaptured('scan', 1, 1);
      store.rotateCaptured('scan', 1);
      store.startReplaceCaptured('scan');
      expect(store.replaceCaptured('scan', floorProduct)).toBeNull();
      expect(useEditorStore.getState().past).toHaveLength(0);
      expect(useEditorStore.getState().replaceTarget).toBeNull();
      oneUndo(() => store.colorCaptured('scan', '#123456'));
      oneUndo(() => store.hideCaptured('scan', true));
    },
  );
  it.each(['WALL', 'CEILING'] as const)(
    'prevents movement and rotation for %s captures',
    (anchor) => {
      reset({
        ...capturedRoom,
        capturedObjects: [{ ...capturedRoom.capturedObjects[0]!, anchor }],
      });
      const store = useEditorStore.getState();
      store.nudgeCaptured('scan', 1, 1);
      store.rotateCaptured('scan', 1);
      expect(useEditorStore.getState().past).toHaveLength(0);
    },
  );
  it('replaces in one commit and prunes only the removed replacement link; undo restores both', () => {
    reset();
    const store = useEditorStore.getState();
    store.colorCaptured('scan', '#123456');
    store.startReplaceCaptured('scan');
    expect(useEditorStore.getState().replaceTarget).toEqual({ kind: 'captured', id: 'scan' });
    let id: string | null = null;
    oneUndo(() => {
      id = store.replaceCaptured('scan', floorProduct);
      expect(useEditorStore.getState()).toMatchObject({ selectedId: id, selectedCapturedId: null });
    });
    expect(useEditorStore.getState().selectedId).toBeNull();
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]).toMatchObject({
      replacedByItemId: id,
    });
    oneUndo(() => store.removeItem(id!));
    expect(useEditorStore.getState().scene?.items).toHaveLength(0);
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]).toEqual({
      capturedId: 'scan',
      colorHex: '#123456',
    });
    store.undo();
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.replacedByItemId).toBe(id);
  });
  it('removes an otherwise empty replacement edit inside delete and restores it with undo', () => {
    reset();
    const store = useEditorStore.getState();
    const id = store.replaceCaptured('scan', floorProduct)!;
    store.removeItem(id);
    expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
    store.undo();
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.replacedByItemId).toBe(id);
  });
  describe('a scanned wall item is replaced through the anchors the product allows (CV2-07a)', () => {
    const wallScan = (width = 0.9): RoomDocument => ({
      ...capturedRoom,
      capturedObjects: [
        {
          ...capturedRoom.capturedObjects[0]!,
          category: 'electronics.television',
          anchor: 'WALL',
          width,
          depth: 0.08,
          height: 0.6,
          position: { x: 2, y: 1.2, z: 0.04 },
        },
      ],
    });
    // The default is SURFACE, a wall mount is allowed too (a screen or picture stands on a unit or hangs).
    const tv: EditorProduct = {
      ...wallProduct,
      id: 'tv-product',
      categorySlug: 'tablo',
      anchorType: 'SURFACE',
      allowedAnchors: ['WALL', 'SURFACE'],
      width: 1.2,
      depth: 0.08,
      height: 0.7,
    };
    it('places a SURFACE-default product on the wall the scan stood on', () => {
      reset(wallScan());
      const store = useEditorStore.getState();
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', tv)).toBeNull();
      const id = store.replaceCaptured('scan', tv);
      expect(id).not.toBeNull();
      const item = useEditorStore.getState().scene!.items.find((i) => i.id === id)!;
      expect(item).toMatchObject({ productId: 'tv-product', anchor: 'WALL', wallIndex: 0 });
      expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.replacedByItemId).toBe(id);
    });
    it('still refuses a product that does not allow the scanned anchor, with its own reason', () => {
      reset(wallScan());
      const floorOnly = { ...tv, anchorType: 'FLOOR' as const, allowedAnchors: ['FLOOR' as const] };
      expect(useEditorStore.getState().replaceCaptured('scan', floorOnly)).toBeNull();
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', floorOnly)).toBe('editor.replaceAnchorRefused');
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', tv, 0)).toBe('editor.placementLimit');
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', { ...tv, isBundle: true })).toBe('editor.surface.bundleRefused');
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', { ...tv, asset: null })).toBe('editor.no3dModel');
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'missing', tv)).toBe('common.error');
    });
    it('applies the wall-mount rules of addItem: a product wider than every wall is refused with the same reason', () => {
      reset(wallScan());
      const wide: EditorProduct = { ...tv, anchorType: 'WALL', allowedAnchors: ['WALL'], width: 9 };
      const added = useEditorStore.getState().addItem(wide);
      expect(added).toEqual({ ok: false, reason: 'editor.mount.noWall' });
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', wide)).toBe('editor.mount.noWall');
      expect(useEditorStore.getState().replaceCaptured('scan', wide)).toBeNull();
      expect(useEditorStore.getState().scene?.items).toHaveLength(0);
      // Same rule as the mount switch for a non-wall default: a deep unit is refused as too deep.
      const deep: EditorProduct = { ...tv, allowedAnchors: ['WALL', 'SURFACE'], depth: 0.9 };
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', deep)).toBe('editor.mount.tooDeep');
    });
    it('keeps main\'s rule that a television with a visible stand is not hung without a wall variant', () => {
      reset(wallScan());
      const television = { ...tv, categorySlug: 'televizyon' };
      expect(capturedReplaceRefusal({ room: wallScan(), scene: original }, 'scan', television)).toBe('editor.mount.needsVariant');
      expect(useEditorStore.getState().replaceCaptured('scan', television)).toBeNull();
    });
  });
  it('blocks quota, bundles, missing models and wrong anchors; openSheet clears both replace kinds', () => {
    reset();
    const store = useEditorStore.getState();
    expect(store.replaceCaptured('scan', floorProduct, 0)).toBeNull();
    expect(store.replaceCaptured('scan', wallProduct)).toBeNull();
    expect(store.replaceCaptured('scan', { ...floorProduct, anchorType: 'SURFACE' })).toBeNull();
    expect(store.replaceCaptured('scan', { ...floorProduct, isBundle: true })).toBeNull();
    expect(store.replaceCaptured('scan', { ...floorProduct, asset: null })).toBeNull();
    expect(useEditorStore.getState().past).toHaveLength(0);
    store.startReplaceCaptured('scan');
    store.openSheet(null);
    expect(useEditorStore.getState().replaceTarget).toBeNull();
    store.startReplace('floor');
    store.openSheet(null);
    expect(useEditorStore.getState().replaceTarget).toBeNull();
  });
});

it('clears missing placed-item selection on undo and redo', () => {
  const store = useEditorStore.getState();
  store.load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...scene, items: [] }, products: [floorProduct] });
  const placed = store.addItem(floorProduct);
  const id = placed.ok ? placed.value : '';
  expect(useEditorStore.getState().selectedId).toBe(id);
  store.undo(); expect(useEditorStore.getState().selectedId).toBeNull();
  store.redo(); store.select(id); store.removeItem(id); store.undo(); store.select(id); store.redo();
  expect(useEditorStore.getState().selectedId).toBeNull();
});
it('lets colour and movement edits take effect after loading a stale replacement link', () => {
  const capturedRoom = { ...room, capturedObjects: [{ id: 'scan', category: 'seating.sofa', width: 1, depth: 1, height: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: false }] };
  const store = useEditorStore.getState();
  store.load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: capturedRoom, scene: { ...scene, items: [], capturedEdits: [{ capturedId: 'scan', replacedByItemId: 'missing' }] }, products: [] });
  store.colorCaptured('scan', '#123456');
  expect(useEditorStore.getState().scene?.capturedEdits).toEqual([{ capturedId: 'scan', colorHex: '#123456' }]);
  store.nudgeCaptured('scan', 0.05, 0);
  expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.move?.dx).toBe(0.05);
  store.undo(); store.undo(); expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.replacedByItemId).toBe('missing');
});

describe('catalog shortcuts', () => {
  it('opens a branch or whole tree and clears replacement state', () => {
    useEditorStore.getState().startReplace('item');
    useEditorStore.getState().openCatalog('dekorasyon');
    expect(useEditorStore.getState()).toMatchObject({ sheet: 'catalog', catalogBranch: 'dekorasyon', replaceTarget: null });
    useEditorStore.getState().openCatalog();
    expect(useEditorStore.getState()).toMatchObject({ sheet: 'catalog', catalogBranch: null });
  });
  it('clears branch when another sheet or replacement starts', () => {
    useEditorStore.getState().openCatalog('aydinlatma');
    useEditorStore.getState().openSheet('lighting');
    expect(useEditorStore.getState().catalogBranch).toBeNull();
    useEditorStore.getState().openCatalog('dekorasyon');
    useEditorStore.getState().startReplace('item');
    expect(useEditorStore.getState()).toMatchObject({ sheet: 'catalog', catalogBranch: null, replaceTarget: { kind: 'item', id: 'item' } });
    useEditorStore.getState().openSheet(null);
  });
});

it('starts a fresh catalog session on repeated explicit whole-tree and branch opens', () => {
  const initial = useEditorStore.getState().catalogSession;
  useEditorStore.getState().openCatalog();
  useEditorStore.getState().openCatalog();
  expect(useEditorStore.getState().catalogSession).toBe(initial + 2);
  useEditorStore.getState().openCatalog('dekorasyon');
  useEditorStore.getState().openCatalog('dekorasyon');
  expect(useEditorStore.getState().catalogSession).toBe(initial + 4);
  useEditorStore.getState().startReplace('item');
  expect(useEditorStore.getState().catalogSession).toBe(initial + 5);
  useEditorStore.getState().openSheet('catalog');
  expect(useEditorStore.getState().catalogSession).toBe(initial + 6);
  useEditorStore.getState().openSheet(null);
});

function added(result: ReturnType<ReturnType<typeof useEditorStore.getState>["addItem"]>): string {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe('opening products (task 50-A)', () => {
  const doorProduct: EditorProduct = {
    ...wallProduct,
    id: 'door-product',
    name: 'Panel Kapı',
    width: 0.9,
    height: 2.05,
    depth: 0.045,
    opening: { productId: 'door-product', openingType: 'DOOR', operation: 'SINGLE_LEAF' },
  };
  const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.05, sillHeight: 0, offset: 1, swing: 'NONE' as const };
  const reset = (openings: SceneDocument['openings'] = []) =>
    useEditorStore.setState({
      scene: { ...scene, openings },
      room: { ...room, openings: [door] },
      products: { 'door-product': doorProduct },
      past: [],
      future: [],
      dirty: false,
    });

  it('fits a product into an opening, keeps its style, and undoes in one step', () => {
    reset([{ openingId: 'd', style: 'FLAT' }]);
    useEditorStore.getState().setOpeningProduct('d', { productId: 'door-product' });
    expect(useEditorStore.getState().scene?.openings).toEqual([
      { openingId: 'd', style: 'FLAT', productId: 'door-product' },
    ]);
    const s = useEditorStore.getState();
    expect(resolveOpeningProduct(s.scene!, door, s.products)?.product.id).toBe('door-product');
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.openings).toEqual([{ openingId: 'd', style: 'FLAT' }]);
  });

  it('taking the product out drops a finish that had nothing else', () => {
    reset([{ openingId: 'd', productId: 'door-product', variantId: 'v' }]);
    useEditorStore.getState().setOpeningProduct('d', null);
    expect(useEditorStore.getState().scene?.openings).toEqual([]);
  });

  it('does not resolve a product of the wrong type or one no longer available', () => {
    const s = { openings: [{ openingId: 'd', productId: 'door-product' }] };
    expect(resolveOpeningProduct(s, { ...door, type: 'WINDOW' }, { 'door-product': doorProduct })).toBeNull();
    expect(
      resolveOpeningProduct(s, door, { 'door-product': { ...doorProduct, available: false } }),
    ).toBeNull();
    expect(resolveOpeningProduct(s, door, {})).toBeNull();
  });
});

describe('doors/windows in interior walls (task 50-E)', () => {
  // Room 4 x 3; a 3 m interior wall along x from (0.5, 1.5) to (3.5, 1.5), crossed at x = 2.5.
  const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0 };
  const crossing = { ...wall, id: 'x', x: 2.5, width: 1, rotationY: Math.PI / 2 };
  const column = { id: 'c', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0 };
  const reset = (structures = [wall, column]) =>
    useEditorStore.setState({
      scene: { ...scene },
      room: { ...room, openings: [], structures, structureOpenings: [] },
      sheet: null,
      wallPick: false,
      wallPickPurpose: { kind: 'material' },
      openingPickFailed: false,
      draftOpeningId: null,
    });

  it('adds a draft door where the interior wall was clicked', () => {
    reset();
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'DOOR' });
    useEditorStore.getState().finishStructurePick('iw', 1);
    const state = useEditorStore.getState();
    expect(state).toMatchObject({ wallPick: false, sheet: 'openings', openingPickFailed: false });
    const draft = state.room?.structureOpenings?.find((o) => o.id === state.draftOpeningId);
    expect(draft).toMatchObject({ structureId: 'iw', type: 'DOOR', width: 0.9 });
    expect(draft!.offset).toBeCloseTo(0.55);
    expect(state.room?.openings).toEqual([]);
  });

  it('keeps a new door out of a junction with a crossing wall', () => {
    reset([wall, crossing]);
    // Clicked right on the junction (2 m along the wall): moved clear of it.
    const id = useEditorStore.getState().addStructureOpeningDraft('iw', 'DOOR', 2)!;
    const draft = useEditorStore.getState().room!.structureOpenings!.find((o) => o.id === id)!;
    expect(draft.offset + draft.width <= 1.95 + 1e-9 || draft.offset >= 2.05 - 1e-9).toBe(true);
  });

  it('refuses a column, staying in pick mode with a notice', () => {
    reset();
    useEditorStore.getState().startWallPick({ kind: 'opening', type: 'WINDOW' });
    useEditorStore.getState().finishStructurePick('c', 0.1);
    expect(useEditorStore.getState()).toMatchObject({ wallPick: true, openingPickFailed: 'column', draftOpeningId: null });
  });

  it('drags, resizes and cancels the interior-wall draft like an outer-wall one', () => {
    reset();
    const id = useEditorStore.getState().addStructureOpeningDraft('iw', 'WINDOW')!;
    useEditorStore.getState().moveOpeningDraft(0.3);
    useEditorStore.getState().resizeOpeningDraft({ width: 1, height: 1.1, sillHeight: 0.8 });
    expect(useEditorStore.getState().room!.structureOpenings![0]).toMatchObject({ id, offset: 0.3, width: 1, sillHeight: 0.8 });
    useEditorStore.getState().cancelOpeningDraft();
    expect(useEditorStore.getState().room!.structureOpenings).toEqual([]);
    expect(useEditorStore.getState().draftOpeningId).toBeNull();
  });

  it('re-keys the draft to the id the server gives it on confirm', () => {
    reset();
    const id = useEditorStore.getState().addStructureOpeningDraft('iw', 'DOOR')!;
    useEditorStore.getState().setOpeningFinish(id, { style: 'FLAT' });
    const draft = useEditorStore.getState().room!.structureOpenings![0]!;
    const confirmed = { ...useEditorStore.getState().room!, structureOpenings: [{ ...draft, id: 'server-id' }] };
    useEditorStore.getState().confirmOpeningDraft(confirmed);
    const state = useEditorStore.getState();
    expect(state.draftOpeningId).toBeNull();
    expect(state.room!.structureOpenings![0]!.id).toBe('server-id');
    expect(state.scene!.openings).toEqual([{ openingId: 'server-id', style: 'FLAT' }]);
  });
});

describe('column and interior wall material (51-B)', () => {
  const reset = () =>
    useEditorStore.setState({ scene: { ...scene }, room: { ...room }, past: [], future: [], dirty: false });

  it('paints one structure with a key or a product, undoes, and resets to the default', () => {
    reset();
    useEditorStore.getState().setStructureMaterial('iw', 'wall/paint-sage');
    useEditorStore.getState().setStructureMaterial('c', { key: 'wall/paint-white', productId: 'p' });
    expect(useEditorStore.getState().scene?.structureFinishes).toEqual([
      { structureId: 'iw', material: { key: 'wall/paint-sage' } },
      { structureId: 'c', material: { key: 'wall/paint-white', productId: 'p' } },
    ]);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.structureFinishes).toEqual([
      { structureId: 'iw', material: { key: 'wall/paint-sage' } },
    ]);
    useEditorStore.getState().setStructureMaterial('iw', null);
    expect(useEditorStore.getState().scene).not.toHaveProperty('structureFinishes');
  });
});

describe('wall sheet targets columns and interior walls (53-C)', () => {
  const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
  it('a material pick on a structure targets it in the wall sheet', () => {
    useEditorStore.setState({ scene: { ...scene }, room: { ...room, structures: [wall] }, sheet: null, wallPick: false });
    useEditorStore.getState().startWallPick();
    useEditorStore.getState().finishStructurePick('iw', 1);
    const state = useEditorStore.getState();
    expect(state).toMatchObject({ wallPick: false, sheet: 'wall', wallTarget: 'structure:iw' });
    expect(structureTargetId(state.wallTarget)).toBe('iw');
    expect(structureTargetId(2)).toBeNull();
    expect(structureTargetId('all')).toBeNull();
  });
});

describe('curtain rails (54-C)', () => {
  const curtain: EditorProduct = {
    ...wallProduct,
    id: 'curtain',
    anchorType: 'WALL',
    categorySlug: 'perde',
    width: 1.4,
    depth: 0.1,
    height: 2.1,
  };
  const window = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
  const reset = () =>
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room: { ...room, openings: [window] },
      products: { curtain },
      past: [],
      future: [],
      dirty: false,
    });
  const curtainItem = () => useEditorStore.getState().scene!.items.find((i) => i.productId === 'curtain')!;

  it('adds a rail over a window and hangs a curtain under it on the rod, in front of the sill', () => {
    reset();
    expect(useEditorStore.getState().addCurtainRail('w')).toBe(true);
    const rail = useEditorStore.getState().scene!.curtainRails![0]!;
    expect(rail).toMatchObject({ wallIndex: 0, offset: 1.25, mount: 'WALL' });
    expect(rail.height).toBeCloseTo(2.25);
    const id = added(useEditorStore.getState().addItem(curtain));
    // Dragged anywhere on wall 0, it snaps onto the rail.
    useEditorStore.getState().moveItem(id, { x: 3.9, y: 1, z: 0.05 }, 0);
    const item = curtainItem();
    // 57-D review: the whole 1.4 m curtain stays on the 1.25..2.75 rail (centre at most 2.05).
    expect(item.position.x).toBeCloseTo(2.05);
    expect(item.position.y).toBeCloseTo(0.15);
    expect(item.position.z).toBeGreaterThan(0.12 + 0.05);
    // 57-D: it never leaves its rail for a wall without one.
    useEditorStore.getState().moveItem(id, { x: 3.95, y: 1, z: 1.5 }, 1);
    expect(curtainItem()).toMatchObject({ wallIndex: 0 });
    expect(curtainItem().position.x).toBeCloseTo(2.05);
  });

  it('grows a rail about its centre, removes it in one undo step each', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w');
    const railId = useEditorStore.getState().scene!.curtainRails![0]!.id;
    useEditorStore.getState().setCurtainRailLength(railId, 2.5);
    expect(useEditorStore.getState().scene!.curtainRails![0]).toMatchObject({ length: 2.5, offset: 0.75 });
    useEditorStore.getState().removeCurtainRail(railId);
    expect(useEditorStore.getState().scene).not.toHaveProperty('curtainRails');
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.curtainRails).toHaveLength(1);
  });

  it('flags a curtain without a rail as blocking', () => {
    // 57-D: one can no longer be placed without a rail, but an older design may hold one.
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'room',
      name: 'Old',
      version: 1,
      room: { ...room, openings: [window] },
      scene: { ...scene, items: [{ ...scene.items[0]!, id: 'c', productId: 'curtain', position: { x: 2, y: 0.15, z: 0.27 } }] },
      products: [curtain],
    });
    const issues = useEditorStore.getState().validation?.issues.map((i) => i.code) ?? [];
    expect(issues).toContain('CURTAIN_NOT_ON_RAIL');
  });

  it('refuses a curtain without a rail, and one as a floor or ceiling item (57-D)', () => {
    reset();
    expect(useEditorStore.getState().addItem(curtain)).toEqual({ ok: false, reason: 'editor.curtainRail.needRail' });
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    expect(useEditorStore.getState().addItem({ ...curtain, anchorType: 'FLOOR' })).toEqual({
      ok: false,
      reason: 'editor.curtainRail.only',
    });
    const id = added(useEditorStore.getState().addItem(curtain));
    expect(useEditorStore.getState().setItemAnchor(id, 'FLOOR')).toBe(false);
    expect(curtainItem().anchor).toBe('WALL');
  });

  it('adds a ceiling korniş under the ceiling; one rail per window (57-D)', () => {
    reset();
    expect(useEditorStore.getState().addCurtainRail('w', 'CEILING')).toBe(true);
    expect(useEditorStore.getState().addCurtainRail('w', 'WALL')).toBe(false);
    expect(useEditorStore.getState().addCurtainRail('w', 'CEILING')).toBe(false);
    const rails = useEditorStore.getState().scene!.curtainRails!;
    expect(rails).toHaveLength(1);
    expect(rails[0]).toMatchObject({ mount: 'CEILING' });
    expect(rails[0]!.height).toBeCloseTo(2.66);
    const id = added(useEditorStore.getState().addItem(curtain));
    expect(curtainItem().id).toBe(id);
    expect(curtainItem().position.y).toBeCloseTo(0.56); // 2.66 - 2.1
  });

  it('toggles the mount in place and moves the curtains with it, one undo step (57-D)', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    const railId = useEditorStore.getState().scene!.curtainRails![0]!.id;
    added(useEditorStore.getState().addItem(curtain));
    useEditorStore.getState().setCurtainRailMount(railId, 'WALL');
    const rail = useEditorStore.getState().scene!.curtainRails![0]!;
    expect(rail).toMatchObject({ id: railId, mount: 'WALL' });
    // The rail starts where the korniş was, kept CEILING_CLEARANCE under the ceiling.
    expect(rail.height).toBeCloseTo(2.65);
    expect(curtainItem().position.y).toBeCloseTo(0.55);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.curtainRails![0]).toMatchObject({ mount: 'CEILING' });
    expect(curtainItem().position.y).toBeCloseTo(0.56);
  });

  it('sets a wall rail height, clamped to the window head and the ceiling; a korniş ignores it (57-D)', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'WALL');
    const railId = useEditorStore.getState().scene!.curtainRails![0]!.id;
    added(useEditorStore.getState().addItem(curtain));
    useEditorStore.getState().setCurtainRailHeight(railId, 2.4);
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.4);
    expect(curtainItem().position.y).toBeCloseTo(0.3);
    useEditorStore.getState().setCurtainRailHeight(railId, 1);
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.1); // window head
    useEditorStore.getState().setCurtainRailHeight(railId, 5);
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.65);
    expect(curtainItem().position.y).toBeCloseTo(0.55);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.1);
    useEditorStore.getState().setCurtainRailMount(railId, 'CEILING');
    const past = useEditorStore.getState().past.length;
    useEditorStore.getState().setCurtainRailHeight(railId, 2.2);
    expect(useEditorStore.getState().past).toHaveLength(past);
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.66);
  });

  it('removes a rail with its curtains in one step; undo restores both (57-D)', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    const railId = useEditorStore.getState().scene!.curtainRails![0]!.id;
    const id = added(useEditorStore.getState().addItem(curtain));
    const state = useEditorStore.getState();
    expect(curtainsOnRail(state.scene!, state.room!, state.products, railId)).toEqual([id]);
    useEditorStore.getState().removeCurtainRail(railId);
    expect(useEditorStore.getState().scene).not.toHaveProperty('curtainRails');
    expect(useEditorStore.getState().scene!.items.some((i) => i.id === id)).toBe(false);
    expect(useEditorStore.getState().selectedId).toBeNull();
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.curtainRails).toHaveLength(1);
    expect(useEditorStore.getState().scene!.items.some((i) => i.id === id)).toBe(true);
  });

  it('puts a curtain pulled flush to the wall back on its rail on load (57-D)', () => {
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'room',
      name: 'Old',
      version: 1,
      room: { ...room, openings: [window] },
      scene: {
        ...scene,
        curtainRails: [{ id: 'k', wallIndex: 0, offset: 1.25, length: 1.5, height: 1, mount: 'CEILING' }],
        items: [{ ...scene.items[0]!, id: 'c', productId: 'curtain', position: { x: 2, y: 0, z: 0.05 } }],
      },
      products: [curtain],
    });
    const item = curtainItem();
    expect(item.position.z).toBeCloseTo(0.22);
    expect(item.position.y).toBeCloseTo(0.56);
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.66);
    expect(useEditorStore.getState().validation?.issues.map((i) => i.code)).not.toContain('WALL_ITEM_DETACHED');
    expect(useEditorStore.getState().dirty).toBe(false);
  });

  it('re-hangs a curtain on its korniş when a ceiling area is dropped over it (57-D)', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    added(useEditorStore.getState().addItem(curtain));
    const r = useEditorStore.getState().room!;
    useEditorStore.getState().setRoom({ ...r, ceilingAreas: [{ id: 'a', x: 1, z: 0, width: 2, depth: 1, elevation: 0.2 }] });
    expect(useEditorStore.getState().scene!.curtainRails![0]!.height).toBeCloseTo(2.46);
    expect(curtainItem().position.y).toBeCloseTo(0.36);
  });
});

describe('curtain rails: 57-D review fixes', () => {
  const curtain: EditorProduct = { ...wallProduct, id: 'curtain', categorySlug: 'perde', width: 1.4, depth: 0.1, height: 2.1 };
  const window = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
  const reset = (r: RoomDocument = { ...room, openings: [window] }) =>
    useEditorStore.setState({
      scene: { ...scene, items: [] },
      room: r,
      products: { curtain },
      past: [],
      future: [],
      dirty: false,
      selectedId: null,
      placementNotice: null,
    });
  const curtainItem = () => useEditorStore.getState().scene!.items.find((i) => i.productId === 'curtain' || i.productId === 'short')!;
  const rails = () => useEditorStore.getState().scene!.curtainRails!;

  it('replaces into a curtain on the rail rod, not flush on the wall', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'WALL');
    const id = added(useEditorStore.getState().addItem(curtain));
    const short: EditorProduct = { ...curtain, id: 'short', width: 0.6, depth: 0.3, height: 1.8 };
    useEditorStore.getState().moveItem(id, { x: 1.3, y: 1, z: 0.1 }, 0);
    expect(useEditorStore.getState().replaceItem(id, short)).toEqual({ ok: true, value: undefined });
    const item = curtainItem();
    expect(item.productId).toBe('short');
    // At the rail standoff (not depth / 2 = 0.15 from the wall), its top at the 2.25 m rod.
    expect(item.position.z).toBeCloseTo(0.22);
    expect(item.position.y).toBeCloseTo(0.45);
    // Fully on the rail: the 0.6 m curtain is centred at least 0.3 from its 1.25 start.
    expect(item.position.x).toBeGreaterThanOrEqual(1.55 - 1e-9);
    expect(useEditorStore.getState().validation?.issues.filter((i) => i.itemIds.includes(id)).map((i) => i.code) ?? []).toEqual([]);
  });

  it('hangs a legacy floor curtain back on a rail when it is put on the wall; refuses with no rail', () => {
    const legacy = { ...scene.items[0]!, id: 'c', productId: 'curtain', anchor: 'FLOOR' as const, wallIndex: undefined, position: { x: 2, y: 0, z: 1 } };
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 'Old', version: 1,
      room: { ...room, openings: [window] },
      scene: { ...scene, items: [legacy] },
      products: [curtain],
    });
    // Unchanged since it was saved: a warning, the design still saves.
    expect(useEditorStore.getState().validation?.issues).toContainEqual(
      expect.objectContaining({ code: 'CURTAIN_NOT_ON_RAIL', severity: 'WARNING' }),
    );
    expect(useEditorStore.getState().setItemAnchor('c', 'WALL')).toBe(false);
    expect(useEditorStore.getState().placementNotice).toBe('editor.curtainRail.needRail');
    expect(useEditorStore.getState().setItemAnchor('c', 'SURFACE')).toBe(false);
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    expect(useEditorStore.getState().setItemAnchor('c', 'WALL')).toBe(true);
    const item = curtainItem();
    expect(item).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
    expect(item.position.z).toBeCloseTo(0.22);
    expect(item.position.y).toBeCloseTo(0.56); // 2.66 - 2.1
    expect(useEditorStore.getState().validation?.issues.map((i) => i.code)).not.toContain('CURTAIN_NOT_ON_RAIL');
  });

  it('stores a wall rail height in whole cm, then clamped; normalisation keeps it', () => {
    // Ceiling 2.375: the clamp is 2.325, not a whole cm; it is stored as is.
    reset({ ...room, ceilingHeight: 2.375, openings: [window] });
    useEditorStore.getState().addCurtainRail('w', 'WALL');
    const id = rails()[0]!.id;
    useEditorStore.getState().setCurtainRailHeight(id, 2.2049);
    expect(rails()[0]!.height).toBe(2.2);
    useEditorStore.getState().setCurtainRailHeight(id, 3);
    const stored = rails()[0]!.height;
    expect(stored).toBeCloseTo(2.325);
    const s = useEditorStore.getState();
    expect(normaliseCurtainRails(s.room!, s.scene!)).toBe(s.scene);
  });

  it('spreads several curtains of one bundle along the rail', () => {
    reset();
    useEditorStore.getState().addCurtainRail('w', 'CEILING');
    const panel: EditorProduct = { ...curtain, id: 'panel', width: 0.7 };
    const result = useEditorStore.getState().addBundle({
      ...wallProduct,
      id: 'pair',
      isBundle: true,
      asset: null,
      bundleMembers: [
        { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: panel },
        { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: panel },
      ],
    });
    expect(result.ok).toBe(true);
    const xs = useEditorStore.getState().scene!.items.map((i) => i.position.x).sort();
    // Rail 1.25..2.75: each panel centred in its own half, both fully on the rail.
    expect(xs[0]).toBeCloseTo(1.625);
    expect(xs[1]).toBeCloseTo(2.375);
  });

  it('trims a new rail short of the next window rail on the same wall', () => {
    const second = { ...window, id: 'w2', offset: 2.8, width: 0.8 };
    reset({ ...room, openings: [window, second] });
    expect(useEditorStore.getState().addCurtainRail('w', 'WALL')).toBe(true);
    expect(useEditorStore.getState().addCurtainRail('w2', 'CEILING')).toBe(true);
    const [a, b] = rails();
    expect(a!.offset + a!.length).toBeCloseTo(2.75);
    expect(b!.offset).toBeCloseTo(2.75);
    expect(b!.offset + b!.length).toBeCloseTo(3.75);
  });

  it('tells the user when a curtain off every rail is moved to a wall without one', () => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 'Old', version: 1,
      room: { ...room, openings: [window] },
      scene: { ...scene, items: [{ ...scene.items[0]!, id: 'c', productId: 'curtain', position: { x: 2, y: 0.15, z: 0.27 } }] },
      products: [curtain],
    });
    useEditorStore.getState().moveItem('c', { x: 3.9, y: 1, z: 1 }, 1);
    expect(useEditorStore.getState().placementNotice).toBe('editor.curtainRail.needRail');
  });
});

describe('door swing and open view (55)', () => {
  it('a new door opens inward from its left jamb; a window has no swing', () => {
    useEditorStore.setState({ scene: { ...scene }, room: { ...room, openings: [] }, draftOpeningId: null });
    const doorId = useEditorStore.getState().addOpeningDraft(0, 'DOOR')!;
    expect(useEditorStore.getState().room!.openings.find((o) => o.id === doorId)!.swing).toBe('INWARD_LEFT');
    useEditorStore.getState().setOpeningDraftSwing('OUTWARD_RIGHT');
    expect(useEditorStore.getState().room!.openings.find((o) => o.id === doorId)!.swing).toBe('OUTWARD_RIGHT');
    useEditorStore.getState().cancelOpeningDraft();
    const windowId = useEditorStore.getState().addOpeningDraft(0, 'WINDOW')!;
    expect(useEditorStore.getState().room!.openings.find((o) => o.id === windowId)!.swing).toBe('NONE');
  });

  it('shows a door open or shut without touching the design or its history', () => {
    useEditorStore.setState({ scene: { ...scene }, past: [], openDoors: {} });
    useEditorStore.getState().toggleDoorOpen('d');
    expect(useEditorStore.getState().openDoors).toEqual({ d: true });
    useEditorStore.getState().toggleDoorOpen('d');
    expect(useEditorStore.getState().openDoors).toEqual({});
    expect(useEditorStore.getState().past).toHaveLength(0);
  });
});

describe('read-only sharing guard', () => {
  it('blocks every editing action before any scene, room, selection or history mutation', () => {
    const store = useEditorStore.getState();
    store.load({ designId: 'shared', roomId: 'room', name: 'Shared', version: 0, room, scene, products: [], readOnly: true });
    const before = useEditorStore.getState();
    for (const [name, action] of Object.entries(before)) {
      if (typeof action !== 'function' || VIEWER_ACTIONS.has(name)) continue;
      Reflect.apply(action, undefined, [() => { throw new Error(`Editing action ${name} escaped the guard`); }]);
      expect(useEditorStore.getState(), name).toBe(before);
    }
    store.openSheet('catalog');
    expect(useEditorStore.getState().sheet).toBeNull();
    store.openSheet('cost');
    expect(useEditorStore.getState().sheet).toBe('cost');
    store.setCameraMode('FLOOR_PLAN');
    expect(useEditorStore.getState().cameraMode).toBe('FLOOR_PLAN');
    store.enterWalkthrough(); store.exitWalkthrough();
    expect(useEditorStore.getState().cameraMode).toBe('FLOOR_PLAN');
    expect(useEditorStore.getState().scene).toBe(before.scene);
    expect(useEditorStore.getState().room).toBe(before.room);
    store.load({ designId: 'normal', roomId: 'room', name: 'Normal', version: 1, room, scene, products: [] });
    expect(useEditorStore.getState().readOnly).toBe(false);
    store.setFloor('floor/changed');
    expect(useEditorStore.getState().scene?.floor.key).toBe('floor/changed');
  });
});

describe('openings follow the room edit (CV2-16d0b)', () => {
  const curtain: EditorProduct = { ...wallProduct, id: 'curtain', anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.1, height: 2.1 };
  const win = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
  const roomWith = (patch: Partial<typeof win>): RoomDocument => ({ ...room, openings: [{ ...win, ...patch }] });
  const railed = (): SceneDocument => ({
    ...scene,
    items: [
      { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2, y: 0.15, z: 0.22 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
    ],
    curtainRails: [{ id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.25, mount: 'WALL' }],
    openings: [{ openingId: 'w', color: 'white' }],
  });
  const loadIt = (sceneDoc: SceneDocument) =>
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 3, room: roomWith({}), scene: sceneDoc, products: [curtain] });

  it('moving the window in setRoom moves the rail and curtain, and the undo history follows', () => {
    loadIt(railed());
    useEditorStore.setState({ past: [railed()] });
    useEditorStore.getState().setRoom(roomWith({ offset: 2 }));
    const state = useEditorStore.getState();
    expect(state.past[0]!.curtainRails![0]!.offset).toBeCloseTo(1.85);
    expect(state.past[0]!.items[0]!.position.x).toBeCloseTo(2.6);
    expect(state.scene!.curtainRails![0]!.offset).toBeCloseTo(1.85);
    expect(state.scene!.items[0]!.position.x).toBeCloseTo(2.6);
    expect(state.dirty).toBe(true);
    expect(state.validation!.issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL')).toEqual([]);
  });

  it('narrowing the window keeps the curtain on its rail (no CURTAIN_NOT_ON_RAIL)', () => {
    loadIt(railed());
    useEditorStore.getState().setRoom(roomWith({ width: 0.4, offset: 1.8 }));
    const state = useEditorStore.getState();
    const rail = state.scene!.curtainRails![0]!;
    expect(rail.length).toBeCloseTo(0.7);
    expect(state.scene!.items[0]!.position.x).toBeGreaterThanOrEqual(rail.offset - 1e-9);
    expect(state.scene!.items[0]!.position.x).toBeLessThanOrEqual(rail.offset + rail.length + 1e-9);
    expect(state.validation!.issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL')).toEqual([]);
  });

  it('deleting the window prunes its finish and leaves the rail and curtain in place', () => {
    loadIt(railed());
    const before = useEditorStore.getState().scene!;
    useEditorStore.getState().setRoom({ ...room, openings: [] });
    const after = useEditorStore.getState().scene!;
    expect(after.openings).toEqual([]);
    expect(after.curtainRails).toEqual(before.curtainRails);
    expect(after.items[0]!.position).toEqual(before.items[0]!.position);
  });

  it('load prunes nothing and is not dirty', () => {
    loadIt({ ...railed(), openings: [{ openingId: 'w', color: 'white' }, { openingId: 'gone', color: 'oak' }] });
    const state = useEditorStore.getState();
    expect(state.scene!.openings).toHaveLength(2);
    expect(state.dirty).toBe(false);
    expect(state.past).toEqual([]);
  });

  it('adopts only the version: the local scene and history stay', () => {
    loadIt(railed());
    useEditorStore.getState().setRoom(roomWith({ offset: 2 }));
    const before = useEditorStore.getState();
    useEditorStore.getState().adoptDesignVersion(4);
    const state = useEditorStore.getState();
    expect(state.version).toBe(4);
    expect(state.scene).toBe(before.scene);
    expect(state.past).toBe(before.past);
    expect(state.dirty).toBe(true);
  });
});
