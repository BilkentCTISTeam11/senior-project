import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { DAY_PRESET, DEFAULT_EXTERIOR, NIGHT_PRESET } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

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
    const id = store.addItem(wallProduct);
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
    const id = useEditorStore.getState().addItem(mirror);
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
    const id = store.addItem(ceilingProduct);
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

  it('places a spot flush and ignores any height change', () => {
    reset();
    const store = useEditorStore.getState();
    const id = store.addItem(spot);
    expect(yOf(id)).toBeCloseTo(2.64);
    store.setItemHeight(id, 1.2);
    expect(yOf(id)).toBeCloseTo(2.64);
    expect(useEditorStore.getState().past).toHaveLength(1); // only the add; no height entry
  });

  it('hangs a curtain from the ceiling instead of at 1.4 m, and keeps it there', () => {
    reset();
    const store = useEditorStore.getState();
    const id = store.addItem(curtain);
    expect(yOf(id)).toBeCloseTo(0.4); // 2.7 - 2.3
    store.setItemHeight(id, 0);
    expect(yOf(id)).toBeCloseTo(0.4);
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
    reset();
    const store = useEditorStore.getState();
    const s = store.addItem(spot);
    const c = store.addItem(curtain);
    store.setRoom({ ...room, ceilingHeight: 3 });
    expect(yOf(s)).toBeCloseTo(2.94);
    expect(yOf(c)).toBeCloseTo(0.7);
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

  it('does not snap wall or surface items', () => {
    const surface = { ...scene.items[1]!, id: 'surface', anchor: 'SURFACE' as const };
    reset([scene.items[0]!, surface]);
    const store = useEditorStore.getState();
    store.moveItem('wall', { x: 2, y: 1.4, z: 0.58 }, 0, { snap: true });
    store.moveItem('surface', { x: 2, y: 4, z: 0.58 }, undefined, { snap: true });
    expect(useEditorStore.getState().scene?.items[0]?.position.z).toBe(0.58);
    expect(useEditorStore.getState().scene?.items[1]?.position).toMatchObject({ y: 0, z: 0.58 });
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

  it('clamps a surface item the same way, since it has no anchor-specific escape hatch', () => {
    const surface = { ...scene.items[1]!, id: 'surface', anchor: 'SURFACE' as const };
    reset([scene.items[0]!, surface]);
    useEditorStore.getState().moveItem('surface', { x: 2, y: 0, z: -2 }, undefined);
    expect(useEditorStore.getState().scene?.items[1]?.position.z).toBeCloseTo(0.5);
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
    const id = store.addItem(floorProduct, { x: 2, z: 1.8 });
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

  it('relevels floor and surface items after a room change without an undo entry', () => {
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
    expect(state.scene?.items.map((item) => item.position.y)).toEqual([1.4, 0.15, 0.15]);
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
      { offsetX: 0.8, offsetY: 0, offsetZ: 0.2, rotationDelta: Math.PI / 4, product: tableProduct },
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
    const ids = useEditorStore.getState().addBundle(bundleProduct, { x: 2, z: 1.5 });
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
      position: { x: 2.8, z: 1.7 },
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
    expect(ids).toHaveLength(1);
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

    expect(store.addBundle({ ...bundleProduct, bundleMembers: [] })).toEqual([]);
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
    ).toEqual([]);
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
    useEditorStore.setState({ measurements: { room: false, dimensions: false, spacing: false } });
    const store = useEditorStore.getState();
    store.toggleMeasurement('dimensions');
    expect(useEditorStore.getState().measurements).toEqual({
      room: false,
      dimensions: true,
      spacing: false,
    });
    store.toggleMeasurement('room');
    store.toggleMeasurement('spacing');
    expect(useEditorStore.getState().measurements).toEqual({
      room: true,
      dimensions: true,
      spacing: true,
    });
    store.toggleMeasurement('dimensions');
    expect(useEditorStore.getState().measurements).toEqual({
      room: true,
      dimensions: false,
      spacing: true,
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
  const id = store.addItem(floorProduct); expect(useEditorStore.getState().selectedId).toBe(id);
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
