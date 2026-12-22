import { beforeEach, describe, expect, it } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

/** CV2-12: wall guard, addItem WALL path, room resize keeps wall items attached, load fallback, host body pick. */

const roomOf = (width: number, depth: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(width, depth),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const small = roomOf(5, 4);
const big = roomOf(8, 6);

const product = (id: string, overrides: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 0.1,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  mountable: true,
  categorySlug: 'kutu-sepet',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb` },
  assetVersions: [],
  ...overrides,
});
const mirror = product('mirror', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  mountable: false,
  categorySlug: 'ayna',
  width: 0.8,
  depth: 0.05,
  height: 1.2,
});
const curtain = product('curtain', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  mountable: false,
  categorySlug: 'perde',
  width: 1.6,
  depth: 0.1,
  height: 2.3,
});
const shelf = product('shelf', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  mountable: false,
  categorySlug: 'duvar-rafi',
  width: 1,
  depth: 0.25,
  height: 0.04,
  carriesItems: true,
});
const lamp = product('lamp', {
  anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE'],
  mountable: false,
  width: 0.3,
  depth: 0.3,
  height: 0.5,
});
const sofa = product('sofa', {
  allowedAnchors: ['FLOOR'],
  mountable: false,
  categorySlug: 'kanepe',
  width: 2,
  depth: 0.9,
  height: 0.85,
  carriesItems: true,
});
const bed = product('bed', {
  allowedAnchors: ['FLOOR', 'WALL'],
  categorySlug: 'yatak-basligi',
  width: 1.6,
  depth: 2.15,
  height: 1.57,
});
const tv = product('tv', {
  anchorType: 'SURFACE',
  allowedAnchors: ['WALL', 'SURFACE'],
  categorySlug: 'televizyon',
  width: 0.9,
  depth: 0.3,
  height: 0.55,
});
const tall = product('tall', {
  allowedAnchors: ['FLOOR', 'WALL'],
  categorySlug: 'mutfak-dolabi',
  width: 0.6,
  depth: 0.58,
  height: 2.1,
});
const banner = product('banner', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  mountable: false,
  categorySlug: 'tablo',
  width: 6,
  depth: 0.05,
  height: 0.5,
});
const all = [mirror, curtain, shelf, lamp, sofa, bed, tv, tall, banner];

const item = (id: string, productId: string, overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...overrides,
});
const wallAt = (
  r: RoomDocument,
  p: EditorProduct,
  id: string,
  index: number,
  along: number,
  y = 1.2,
): PlacedItem => {
  const wall = wallsOf(r.floorPolygon)[index]!;
  return item(id, p.id, {
    anchor: 'WALL',
    wallIndex: index,
    rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
    position: {
      x: wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (p.depth / 2),
      y,
      z: wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (p.depth / 2),
    },
  });
};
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
const state = () => useEditorStore.getState();
const itemOf = (id: string) => state().scene!.items.find((i) => i.id === id)!;
const alongOf = (r: RoomDocument, it: PlacedItem) => {
  const wall = wallsOf(r.floorPolygon)[it.wallIndex!]!;
  return (
    (it.position.x - wall.start[0]) * wall.dir[0] + (it.position.z - wall.start[1]) * wall.dir[1]
  );
};
const codes = () => state().validation!.issues.map((i) => i.code);

function reset(items: PlacedItem[], r: RoomDocument = small) {
  useEditorStore.setState({
    room: r,
    scene: sceneOf(items),
    products: Object.fromEntries(all.map((p) => [p.id, p])),
    validationBaseline: new Map(),
    surfaceValidationBaseline: new Map(),
    surfacePick: null,
    placementNotice: null,
    past: [],
    future: [],
    dirty: false,
    dragging: false,
    dragStartScene: null,
    selectedId: null,
  });
}
beforeEach(() => reset([]));

describe('wall guard in setItemAnchor (CV2-12a)', () => {
  it('refuses a rule-granted wall for a bed-sized product and says why', () => {
    reset([item('b', 'bed', { position: { x: 2.5, y: 0, z: 2 } })]);
    expect(state().setItemAnchor('b', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.mount.tooDeep');
    expect(itemOf('b').anchor).toBe('FLOOR');
    expect(state().past).toHaveLength(0);
  });

  it('refuses a tall kitchen unit and a TV without a stand-less variant', () => {
    reset([item('t', 'tall'), item('v', 'tv')]);
    expect(state().setItemAnchor('t', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.mount.tooTall');
    const deep = { ...tall, id: 'deep', height: 0.8 };
    useEditorStore.setState({
      products: { ...state().products, deep },
      scene: sceneOf([item('d', 'deep', { position: { x: 2.5, y: 0, z: 2 } })]),
    });
    expect(state().setItemAnchor('d', 'WALL')).toBe(true); // 0.58 m deep and 0.8 m high is a legitimate wall cabinet
    const slim = { ...tall, id: 'slim', depth: 0.37 };
    useEditorStore.setState({ products: { ...state().products, slim } });
    useEditorStore.setState({ scene: sceneOf([item('s', 'slim')]) });
    expect(state().setItemAnchor('s', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.mount.tooTall');
    useEditorStore.setState({ scene: sceneOf([item('v', 'tv', { anchor: 'FLOOR' })]) });
    expect(state().setItemAnchor('v', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.mount.needsVariant');
  });

  it('never applies the size rules to a product that is itself a wall product', () => {
    const wallCabinet = product('wc', {
      anchorType: 'WALL',
      categorySlug: 'mutfak-dolabi',
      depth: 0.37,
      height: 0.72,
      width: 0.8,
    });
    useEditorStore.setState({ products: { ...state().products, wc: wallCabinet } });
    useEditorStore.setState({
      scene: sceneOf([item('w', 'wc', { position: { x: 2.5, y: 0, z: 1 } })]),
    });
    expect(state().setItemAnchor('w', 'WALL')).toBe(true);
    expect(itemOf('w').anchor).toBe('WALL');
  });

  it('says there is no wall when none is long enough', () => {
    const wide = product('wide', {
      anchorType: 'WALL',
      allowedAnchors: ['FLOOR', 'WALL'],
      width: 6,
      depth: 0.1,
    });
    useEditorStore.setState({ products: { ...state().products, wide } });
    useEditorStore.setState({
      scene: sceneOf([item('w', 'wide', { position: { x: 2.5, y: 0, z: 2 } })]),
    });
    expect(state().setItemAnchor('w', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.mount.noWall');
  });
});

describe('recovery: an item on a wall it may no longer use can be lowered (CV2-12a)', () => {
  it('standOnFloor takes a saved wall bed down to the floor even though WALL is no longer allowed', () => {
    const narrowed = { ...bed, allowedAnchors: ['FLOOR' as const] };
    const saved = wallAt(small, narrowed, 'b', 0, 2.5, 1.27);
    useEditorStore.setState({
      products: { ...state().products, bed: narrowed },
      scene: sceneOf([saved]),
      room: small,
    });
    expect(state().setItemAnchor('b', 'FLOOR')).toBe(true);
    expect(itemOf('b')).toMatchObject({ anchor: 'FLOOR', position: { y: 0 } });
    expect(itemOf('b').wallIndex).toBeUndefined();
  });
});

describe('addItem on the WALL path (CV2-12a)', () => {
  it('puts a wall product on the first wall long enough, flush and whole', () => {
    const wide = product('w4', {
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      mountable: false,
      width: 4.5,
      depth: 0.05,
      height: 0.5,
    });
    // 5 x 4: wall 0 (5 m) fits 4.5 m, but clamped inside its ends.
    const result = state().addItem(wide);
    expect(result.ok).toBe(true);
    const added = state().scene!.items[0]!;
    expect(added.wallIndex).toBe(0);
    expect(alongOf(small, added)).toBeCloseTo(2.5, 6); // 4.5 wide on 5: clamped to [2.25, 2.75]
    const short = roomOf(3, 3);
    reset([], short);
    const next = state().addItem(wide);
    expect(next).toEqual({ ok: false, reason: 'editor.mount.noWall' });
    expect(state().scene!.items).toHaveLength(0);
    expect(state().placementNotice).toBe('editor.mount.noWall');
    const mid = roomOf(3, 6);
    reset([], mid);
    expect(state().addItem({ ...wide, width: 5 }).ok).toBe(true);
    expect(state().scene!.items[0]!.wallIndex).toBe(1); // wall 0 is 3 m, wall 1 is 6 m
  });

  it('refuses mid-air when no wall fits, and with an explicit point uses the nearest wall that fits', () => {
    const wide = product('w7', {
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      mountable: false,
      width: 7,
      depth: 0.05,
      height: 0.5,
    });
    expect(state().addItem(wide).ok).toBe(false);
    reset([], big);
    const near = product('w2', {
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      mountable: false,
      width: 1,
      depth: 0.05,
      height: 0.5,
    });
    expect(state().addItem(near, { x: 7.8, z: 3 }).ok).toBe(true);
    expect(state().scene!.items[0]!.wallIndex).toBe(1);
    expect(alongOf(big, state().scene!.items[0]!)).toBeCloseTo(3, 6);
  });
});

describe('setRoom keeps wall items attached (CV2-12b)', () => {
  it('grows 5x4 -> 8x6: a mirror stays centred on its wall, with its guests', () => {
    const m = wallAt(small, mirror, 'm', 2, 2.5);
    const s = wallAt(small, shelf, 's', 1, 2);
    const guest = item('g', 'lamp', {
      anchor: 'SURFACE',
      parentItemId: 's',
      position: { x: s.position.x, y: 1.24, z: s.position.z },
    });
    reset([m, s, guest]);
    state().setRoom(big);
    expect(alongOf(big, itemOf('m'))).toBeCloseTo(4, 6);
    expect(itemOf('m').position.z).toBeCloseTo(6 - 0.025, 6);
    expect(alongOf(big, itemOf('s'))).toBeCloseTo(3, 6); // 2/4 of wall 1
    expect(itemOf('g').position.x).toBeCloseTo(itemOf('s').position.x, 6);
    expect(itemOf('g').position.z).toBeCloseTo(itemOf('s').position.z, 6);
    expect(codes()).not.toContain('WALL_ITEM_DETACHED');
    expect(state().dirty).toBe(true);
  });

  it('keeps a wall item that no longer fits, centred, with a warning and no block', () => {
    reset([wallAt(big, banner, 'b', 1, 3)], big);
    state().setRoom(roomOf(8, 3));
    expect(state().scene!.items).toHaveLength(1);
    expect(alongOf(roomOf(8, 3), itemOf('b'))).toBeCloseTo(1.5, 6);
    expect(codes()).toContain('WALL_TOO_SHORT');
    expect(
      state().validation!.issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.includes('b')),
    ).toEqual([]);
  });

  it('a sofa against a wall moves with it; a free one stays', () => {
    reset([
      item('a', 'sofa', { position: { x: 1.5, y: 0, z: 4 - 0.45 }, rotationY: Math.PI }),
      item('f', 'sofa', { position: { x: 2.5, y: 0, z: 2 } }),
    ]);
    state().setRoom(big);
    expect(itemOf('a').position.z).toBeCloseTo(6 - 0.45, 6);
    expect(itemOf('a').position.x).toBeCloseTo(2.4, 6);
    expect(itemOf('f').position).toEqual({ x: 2.5, y: 0, z: 2 });
  });

  it('applies to the undo and redo stacks, so no entry holds a detached wall item', () => {
    reset([wallAt(small, mirror, 'm', 1, 2)]);
    state().moveItem('m', { x: 4.95, y: 1.2, z: 1.5 });
    state().setRoom(big);
    state().undo();
    expect(codes()).not.toContain('WALL_ITEM_DETACHED');
    expect(itemOf('m').position.x).toBeCloseTo(8 - 0.025, 6);
    state().redo();
    expect(itemOf('m').position.x).toBeCloseTo(8 - 0.025, 6);
    for (const entry of [...state().past, ...state().future]) {
      const m = entry.items.find((i) => i.id === 'm')!;
      expect(m.position.x).toBeCloseTo(8 - 0.025, 6);
    }
  });

  it('runs reproject before pin: a curtain is pinned under the dropped ceiling at its new place', () => {
    const dropped = roomOf(8, 6, {
      ceilingAreas: [{ id: 'd', x: 5.5, z: 0, width: 2.5, depth: 6, elevation: 0.3 }],
    });
    reset([wallAt(small, curtain, 'c', 0, 4.5, 0.4)]);
    state().setRoom(dropped);
    expect(itemOf('c').position.x).toBeCloseTo(7.2, 6);
    expect(itemOf('c').position.y).toBeCloseTo(2.4 - 2.3, 6);
    expect(codes()).not.toContain('VERTICAL_BOUNDARY');
  });

  it('is identity for an unchanged polygon (opening or structure edits) and for the same call twice', () => {
    reset([wallAt(small, mirror, 'm', 1, 2)]);
    const scene = state().scene;
    state().setRoom({ ...small, openings: [] });
    expect(state().scene).toEqual(scene);
    state().setRoom(big);
    const once = state().scene;
    state().setRoom(big);
    expect(state().scene).toEqual(once);
  });
});

describe('load repairs only detached wall items and does not dirty the design (CV2-12b)', () => {
  it('re-attaches a stale wall item, keeps the saved baseline and is not an edit', () => {
    const stale = wallAt(small, mirror, 'm', 1, 2); // hangs at the old x = 5 wall in the 8 x 6 room
    const fine = wallAt(big, mirror, 'k', 0, 3);
    state().load({
      designId: 'd',
      roomId: 'r',
      name: 'n',
      version: 1,
      room: big,
      scene: sceneOf([stale, fine]),
      products: all,
    });
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    expect(alongOf(big, itemOf('m'))).toBeCloseTo(2, 6);
    expect(itemOf('m').position.x).toBeCloseTo(8 - 0.025, 6);
    expect(itemOf('k')).toBe(state().scene!.items[1]);
    expect(codes()).not.toContain('WALL_ITEM_DETACHED');
    expect(state().validationBaseline.get('m')).toEqual({ productId: 'mirror', anchor: 'WALL' });
    state().commit((s) => ({ ...s, floor: { key: 'floor/other' } }));
    expect(state().dirty).toBe(true);
    expect(itemOf('m').position.x).toBeCloseTo(8 - 0.025, 6); // the first save carries the repaired item
  });
});

describe('host pick by body (CV2-12c)', () => {
  it('a ray into the front of the TV unit selects it and previews the TV at its spot', () => {
    const unit = product('unit', {
      categorySlug: 'tv-unitesi',
      allowedAnchors: ['FLOOR'],
      mountable: false,
      carriesItems: true,
      width: 1.4,
      depth: 0.42,
      height: 0.6,
    });
    useEditorStore.setState({ products: { ...state().products, unit } });
    reset([item('u', 'unit', { position: { x: 2.5, y: 0, z: 1 } })]);
    useEditorStore.setState({ products: { ...state().products, unit } });
    expect(state().addItem({ ...tv, allowedAnchors: ['SURFACE'] }).ok).toBe(true);
    const before = state().surfacePick!;
    expect(before.spots.map((s) => s.hostId)).toEqual(['u']);
    // From the room towards the unit's front face, at 30 cm: not a top-plane hit, a body hit.
    state().previewSurface({ x: 2.5, y: 0.3, z: 3.5 }, { x: 0, y: 0, z: -1 });
    const after = state().surfacePick!;
    expect(after.reason).toBeNull();
    expect(after.preview).not.toBeNull();
    expect(after.preview!.parentItemId).toBe('u');
    expect(after.preview!.position.y).toBeCloseTo(0.6, 6);
    // A ray that misses every host still explains.
    state().previewSurface({ x: 0.2, y: 0.3, z: 3.5 }, { x: 0, y: 0, z: -1 });
    expect(state().surfacePick!.reason).toBe('editor.surface.tapHost');
  });
});

describe('review additions (CV2-12 F6, F8, F9)', () => {
  it('addItem with a drop point outside every usable wall falls back to the first wall that fits (not "no wall")', () => {
    const near = product('near', {
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      mountable: false,
      width: 1,
      depth: 0.05,
      height: 0.5,
    });
    expect(state().addItem(near, { x: -3, z: 9 }).ok).toBe(true); // a point far outside the 5 x 4 room
    expect(state().scene!.items[0]!.wallIndex).toBeDefined();
    const added = state().scene!.items[0]!;
    expect(codes()).not.toContain('WALL_PENETRATION');
    expect(alongOf(small, added)).toBeGreaterThanOrEqual(0.5 - 1e-9);
  });

  const bundleOf = (members: EditorProduct[]) =>
    product('set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: members.map((m) => ({
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0,
        rotationDelta: 0,
        product: m,
      })),
    });
  it('addBundle puts a WALL member on a wall long enough for it, and refuses the whole set when none is', () => {
    const wide = product('wide4', {
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      mountable: false,
      width: 4.5,
      depth: 0.05,
      height: 0.5,
    });
    reset([], roomOf(3, 6)); // wall 0 is 3 m: the 4.5 m member goes on wall 1 (6 m)
    expect(state().addBundle(bundleOf([wide])).ok).toBe(true);
    expect(state().scene!.items[0]!.wallIndex).toBe(1);
    expect(codes()).not.toContain('WALL_PENETRATION');
    reset([], roomOf(3, 3));
    expect(state().addBundle(bundleOf([wide]))).toEqual({
      ok: false,
      reason: 'editor.mount.noWall',
    });
    expect(state().scene!.items).toHaveLength(0);
  });

  it('a tap near the edge of a unit top is pulled inside the support range instead of "does not fit"', () => {
    const unit = product('unit', {
      categorySlug: 'tv-unitesi',
      allowedAnchors: ['FLOOR'],
      mountable: false,
      carriesItems: true,
      width: 1.4,
      depth: 0.5,
      height: 0.6,
    });
    useEditorStore.setState({ products: { ...state().products, unit } });
    reset([item('u', 'unit', { position: { x: 2.5, y: 0, z: 1 } })]);
    useEditorStore.setState({ products: { ...state().products, unit } });
    expect(state().addItem({ ...tv, allowedAnchors: ['SURFACE'] }).ok).toBe(true);
    // The unit spans x 1.8..3.2; a tap at x 3.15 would put a 0.9 m TV 0.4 m past the edge: now it is clamped in.
    state().previewSurface({ x: 3.15, y: 3, z: 1 }, { x: 0, y: -1, z: 0 });
    const pick = state().surfacePick!;
    expect(pick.reason).toBeNull();
    expect(pick.preview!.position.x).toBeLessThanOrEqual(3.2 - 0.9 / 2 + 0.05 + 1e-9);
    expect(pick.preview!.position.y).toBeCloseTo(0.6, 6);
  });

  it('keeps the past/future stacks consistent for a floor item against a moved wall (Q8)', () => {
    reset([item('a', 'sofa', { position: { x: 1.5, y: 0, z: 4 - 0.45 }, rotationY: Math.PI })]);
    state().moveItem('a', { x: 1.5, y: 0, z: 4 - 0.45 });
    state().setRoom(big);
    state().undo();
    expect(itemOf('a').position.z).toBeCloseTo(6 - 0.45, 6);
    state().redo();
    for (const entry of [...state().past, ...state().future, state().scene!]) {
      const a = entry.items.find((i) => i.id === 'a')!;
      expect(a.position.z).toBeCloseTo(6 - 0.45, 6);
      expect(a.position.x).toBeCloseTo(2.4, 6);
    }
  });
});
