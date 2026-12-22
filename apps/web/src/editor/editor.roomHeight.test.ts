import { beforeEach, describe, expect, it } from 'vitest';
import { type TFunction } from 'i18next';
import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { dropOf, geometricSize, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { findDuplicatePlacement, useEditorStore } from './editor.store';
import { blockedSaveReason } from './issues';
import { roomChangeImpact } from './roomChangeImpact';

/** Task 61 — the design follows a room height change (parts B, E; spec 285 -> 200 cm scenario). */

const door = { id: 'door', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' as const };
const roomOf = (ceilingHeight: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 4),
  ceilingHeight,
  openings: [door],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});

const product = (id: string, overrides: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 0.5,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  mountable: false,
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
const chandelier = product('chandelier', {
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  categorySlug: 'avize',
  fixtureType: 'CHANDELIER',
  width: 0.6,
  depth: 0.6,
  height: 0.6,
});
const spot = product('spot', {
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  categorySlug: 'spot',
  fixtureType: 'SPOT',
  width: 0.1,
  depth: 0.1,
  height: 0.06,
});
const wardrobe = product('wardrobe', { categorySlug: 'gardrop', width: 1.2, depth: 0.6, height: 2.4 });
const ac = product('ac', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  categorySlug: 'klima',
  width: 0.8,
  depth: 0.2,
  height: 0.3,
});
const curtain = product('curtain', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  categorySlug: 'perde',
  width: 1.2,
  depth: 0.05,
  height: 2.1,
});
const shortCurtain = { ...curtain, id: 'short', height: 1.5 };
const tallLamp = { ...chandelier, id: 'tallLamp', height: 1.5 };
const all = [chandelier, spot, wardrobe, ac, curtain, shortCurtain, tallLamp];
const products = Object.fromEntries(all.map((p) => [p.id, p]));

const item = (id: string, productId: string, overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: products[productId]!.anchorType,
  origin: 'MANUAL',
  ...overrides,
});
const onWall = (id: string, productId: string, index: number, along: number, y: number): PlacedItem => {
  const wall = wallsOf(rectangularRoomPolygon(4, 4))[index]!;
  const depth = products[productId]!.depth;
  return item(id, productId, {
    anchor: 'WALL',
    wallIndex: index,
    rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
    position: {
      x: wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (depth / 2),
      y,
      z: wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (depth / 2),
    },
  });
};
const sceneOf = (items: PlacedItem[], extra: Partial<SceneDocument> = {}): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  ...extra,
});

const state = () => useEditorStore.getState();
const itemOf = (id: string, scene: SceneDocument = state().scene!) => scene.items.find((i) => i.id === id)!;
const codes = () => state().validation!.issues.map((i) => i.code);
const dropNow = (id: string) => dropOf(state().room!, itemOf(id), geometricSize(chandelier));

/** The spec's 285 cm probe: chandelier 60 cm with a 30 cm drop, 240 cm wardrobe, AC at 2.40 m, 210 cm door. */
const hung = () => item('c', 'chandelier', { position: { x: 2, y: 1.95, z: 2 } });
const scenario = () => [
  hung(),
  item('w', 'wardrobe', { position: { x: 3.3, y: 0, z: 2 }, rotationY: -Math.PI / 2 }),
  onWall('a', 'ac', 2, 1.5, 2.4),
];

function reset(items: PlacedItem[], r: RoomDocument = roomOf(2.85), extra: Partial<SceneDocument> = {}) {
  useEditorStore.setState({
    room: r,
    scene: sceneOf(items, extra),
    products,
    validationBaseline: new Map(),
    surfaceValidationBaseline: new Map(),
    surfacePick: null,
    placementNotice: null,
    past: [],
    future: [],
    dirty: false,
    dragging: false,
    dragPointerId: null,
    dragStartScene: null,
    selectedId: null,
  });
}
beforeEach(() => reset([]));

describe('setRoom follows a ceiling change (B)', () => {
  it('285 -> 200 cm: chandelier shortened, AC lowered, the too-tall wardrobe is a BLOCK (61-H), the door warns', () => {
    reset(scenario());
    state().setRoom(roomOf(2.0));
    expect(itemOf('c').position.y).toBeCloseTo(1.4, 6);
    expect(itemOf('a').position.y).toBeCloseTo(1.7, 6);
    expect(itemOf('w').position.y).toBe(0);
    const v = state().validation!;
    expect(v.ok).toBe(false);
    expect(v.issues.filter((i) => i.severity === 'BLOCK').map((i) => [i.code, i.itemIds])).toEqual([['TOO_TALL_FOR_ROOM', ['w']]]);
    expect(codes()).toEqual(
      expect.arrayContaining(['TOO_TALL_FOR_ROOM', 'CEILING_ITEM_LOW', 'OPENING_ABOVE_CEILING']),
    );
    expect(codes()).not.toContain('VERTICAL_BOUNDARY');
    expect(state().dirty).toBe(true);
  });

  it('relevels the undo and redo entries with the same rule (S1)', () => {
    const before = sceneOf(scenario());
    reset(scenario());
    useEditorStore.setState({ past: [before], future: [before] });
    state().setRoom(roomOf(2.0));
    expect(itemOf('c', state().past[0]).position.y).toBeCloseTo(1.4, 6);
    expect(itemOf('c', state().future[0]).position.y).toBeCloseTo(1.4, 6);
    state().undo();
    expect(itemOf('c').position.y).toBeCloseTo(1.4, 6); // undo never restores the longer drop
  });

  it('keeps the drop where the bottom stays above 1.90 m, and a user-chosen lower bottom', () => {
    reset([hung(), item('low', 'chandelier', { position: { x: 1, y: 1.7, z: 1 } })]);
    state().setRoom(roomOf(2.8));
    expect(dropNow('c')).toBeCloseTo(0.3, 6);
    state().setRoom(roomOf(2.5));
    expect(itemOf('c').position.y).toBeCloseTo(1.9, 6); // shortened to keep 1.90 m
    expect(itemOf('low').position.y).toBeCloseTo(1.7, 6); // never lowered below where it was
  });

  it('moves no hanging item when the ceiling is unchanged (opening edits, refreshRoom)', () => {
    reset([hung()]);
    const scene = state().scene;
    state().setRoom({ ...roomOf(2.85), openings: [] });
    expect(state().scene).toEqual(scene);
  });

  it('285 -> 200 -> 285 does not restore the original drop (accepted, Q3)', () => {
    reset([hung()]);
    state().setRoom(roomOf(2.0));
    state().setRoom(roomOf(2.85));
    expect(dropNow('c')).toBeCloseTo(0, 6);
    expect(itemOf('c').position.y).toBeCloseTo(2.25, 6);
  });

  it('a ceiling korniş follows the ceiling and its curtain is hung on it (E)', () => {
    const rail = { id: 'r', wallIndex: 2, offset: 1, length: 2, height: 2.81, mount: 'CEILING' as const };
    reset([onWall('k', 'short', 2, 2, 2.81 - 1.5)], roomOf(2.85), { curtainRails: [rail] });
    state().setRoom(roomOf(2.0));
    expect(state().scene!.curtainRails![0]!.height).toBeCloseTo(1.96, 6);
    expect(itemOf('k').position.y).toBeCloseTo(1.96 - 1.5, 6);
  });

  it('a curtain longer than the room rests on the floor and blocks (E, 61-H)', () => {
    const rail = { id: 'r', wallIndex: 2, offset: 1, length: 2, height: 2.81, mount: 'CEILING' as const };
    reset([onWall('k', 'curtain', 2, 2, 2.81 - 2.1)], roomOf(2.85), { curtainRails: [rail] });
    state().setRoom(roomOf(2.0));
    expect(itemOf('k').position.y).toBe(0);
    expect(codes()).toContain('TOO_TALL_FOR_ROOM');
    expect(state().validation!.ok).toBe(false);
  });
});

describe('load lifts items poking through (S5, Q4)', () => {
  it('goes flush, is idempotent, not dirty and not undoable', () => {
    const args = {
      designId: 'd',
      roomId: 'r',
      name: 'n',
      version: 1,
      room: roomOf(2.0),
      scene: sceneOf([hung(), item('fine', 'chandelier', { position: { x: 1, y: 1.0, z: 1 } })]),
      products: all,
    };
    state().load(args);
    expect(itemOf('c').position.y).toBeCloseTo(1.4, 6);
    expect(itemOf('fine').position.y).toBe(1.0);
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    expect(state().validationBaseline.get('c')).toEqual({ productId: 'chandelier', anchor: 'CEILING' });
    const first = state().scene;
    state().load({ ...args, scene: first! });
    expect(state().scene).toEqual(first);
  });
});

describe('moveItem keeps a hanging drop across a dropped-ceiling edge (S2)', () => {
  const dropped = roomOf(2.85, { ceilingAreas: [{ id: 'a', x: 3, z: 0, width: 1, depth: 4, elevation: 0.3 }] });

  it('outside a drag', () => {
    reset([hung()], dropped);
    state().moveItem('c', { x: 3.5, y: 1.95, z: 2 });
    expect(itemOf('c').position.y).toBeCloseTo(1.65, 6);
    expect(dropNow('c')).toBeCloseTo(0.3, 6);
  });

  it('mid-drag the drop comes from the drag start, so repeated crossings do not accumulate', () => {
    reset([hung()], dropped);
    state().setDragging(true, 1);
    for (const x of [3.5, 2, 3.5, 2.2, 3.6]) state().moveItem('c', { x, y: itemOf('c').position.y, z: 2 });
    expect(dropNow('c')).toBeCloseTo(0.3, 6);
    state().moveItem('c', { x: 2, y: 0.5, z: 2 });
    expect(itemOf('c').position.y).toBeCloseTo(1.95, 6);
    state().setDragging(false, 1);
    expect(state().past).toHaveLength(1);
  });

  it('a height-only move (the orange handle) still sets y', () => {
    reset([hung()], dropped);
    state().setItemHeight('c', 1.5);
    expect(itemOf('c').position.y).toBeCloseTo(1.5, 6);
  });
});

describe('setRotation / rotateItem keep a hanging drop (review N3)', () => {
  // The 60 cm chandelier at (2, 2): its corners reach x = 2.30 square, x = 2.42 turned 45°, inside the area from 2.35.
  const edge = roomOf(2.85, { ceilingAreas: [{ id: 'a', x: 2.35, z: 0, width: 1.65, depth: 4, elevation: 0.3 }] });

  it('a turn that puts a corner under a dropped area keeps the 30 cm drop; turning back restores the height', () => {
    reset([hung()], edge);
    expect(dropNow('c')).toBeCloseTo(0.3, 6);
    state().setRotation('c', Math.PI / 4);
    expect(itemOf('c').position.y).toBeCloseTo(2.55 - 0.6 - 0.3, 6);
    expect(dropNow('c')).toBeCloseTo(0.3, 6);
    expect(state().past).toHaveLength(1);
    state().rotateItem('c', -Math.PI / 4);
    expect(itemOf('c').position.y).toBeCloseTo(1.95, 6);
    expect(state().validation!.issues.filter((i) => i.code === 'VERTICAL_BOUNDARY')).toEqual([]);
  });
});

describe('setItemDrop (61-D store action)', () => {
  it('sets the drop, snapping to 1 cm and flush within 3 cm, one undo entry per commit', () => {
    reset([hung()]);
    state().setItemDrop('c', 0.123);
    expect(dropNow('c')).toBeCloseTo(0.12, 6);
    expect(state().past).toHaveLength(1);
    state().setItemDrop('c', 0.02);
    expect(dropNow('c')).toBeCloseTo(0, 6);
    expect(itemOf('c').position.y).toBeCloseTo(2.25, 6);
    expect(state().past).toHaveLength(2);
  });

  it('clamps so the bottom stays at HANG_MIN_BOTTOM, and clamps at 0 for a tall fixture (N3)', () => {
    reset([hung()]);
    state().setItemDrop('c', 5);
    expect(itemOf('c').position.y).toBeCloseTo(1.0, 6);
    expect(dropNow('c')).toBeCloseTo(2.85 - 0.6 - 1.0, 6);
    useEditorStore.setState({ scene: sceneOf([item('t', 'tallLamp', { position: { x: 2, y: 0.5, z: 2 } })]), room: roomOf(2.0) });
    state().setItemDrop('t', 0.3);
    expect(itemOf('t').position.y).toBeCloseTo(0.5, 6);
  });

  it('is one undo entry for a whole drag, and a no-op for flush fixtures and wall items', () => {
    reset([hung(), item('s', 'spot', { position: { x: 1, y: 2.79, z: 1 } }), onWall('a', 'ac', 2, 1.5, 2.0)]);
    state().setDragging(true, 1);
    for (const d of [0.1, 0.2, 0.4]) state().setItemDrop('c', d);
    state().setDragging(false, 1);
    expect(state().past).toHaveLength(1);
    expect(dropNow('c')).toBeCloseTo(0.4, 6);
    state().setItemDrop('s', 0.5);
    state().setItemDrop('a', 0.5);
    expect(itemOf('s').position.y).toBe(2.79);
    expect(itemOf('a').position.y).toBe(2.0);
  });
});

describe('placement refuses a new too-tall product (S4)', () => {
  it('addItem refuses a 240 cm wardrobe in a 200 cm room', () => {
    reset([], roomOf(2.0));
    const result = state().addItem(wardrobe, { x: 2, z: 2 });
    expect(result).toEqual({ ok: false, reason: 'editor.tooTallForRoom' });
    expect(state().scene!.items).toHaveLength(0);
    expect(state().placementNotice).toBe('editor.tooTallForRoom');
  });

  it('an existing too-tall item still moves, but cannot be duplicated', () => {
    reset([item('w', 'wardrobe', { position: { x: 1, y: 0, z: 2 }, rotationY: Math.PI / 2 })], roomOf(2.0));
    state().moveItem('w', { x: 1.2, y: 0, z: 2.2 });
    expect(itemOf('w').position.x).toBeCloseTo(1.2, 6);
    expect(
      findDuplicatePlacement(state().room!, state().scene!, products, itemOf('w'), { copyId: 'copy' }),
    ).toBeNull();
  });

  it('replaceItem refuses a too-tall replacement', () => {
    reset([item('k', 'ac', { anchor: 'FLOOR', position: { x: 2, y: 0, z: 2 } })], roomOf(2.0));
    const tallSwap = { ...wardrobe, id: 'tallSwap' };
    expect(state().replaceItem('k', tallSwap)).toEqual({ ok: false, reason: 'editor.tooTallForRoom' });
  });
});

describe('roomChangeImpact (B4)', () => {
  it('counts what the 285 -> 200 cm edit does, without touching the store', () => {
    const rail = { id: 'r', wallIndex: 1, offset: 1, length: 2, height: 2.81, mount: 'CEILING' as const };
    reset(scenario(), roomOf(2.85), { curtainRails: [rail] });
    const before = state().scene;
    const impact = roomChangeImpact(roomOf(2.85), roomOf(2.0), state().scene!, products);
    expect(state().scene).toBe(before);
    expect(impact.aboveCeiling).toEqual(['w']);
    expect(impact.capturedAbove).toEqual([]);
    expect(impact.openings).toEqual(['door']);
    expect(impact.shortened).toEqual(['c']);
    expect(impact.loweredWallItems).toEqual(['a']);
    expect(impact.railsLowered).toEqual(['r']);
    // The wardrobe's TOO_TALL is the only new BLOCK and is reported once, as above the ceiling.
    expect(impact.newBlocks).toBe(1);
    expect(impact.blocked).toEqual([]);
    expect(itemOf('c', impact.scene).position.y).toBeCloseTo(1.4, 6);
  });

  it('is empty for an unchanged ceiling', () => {
    reset(scenario());
    const impact = roomChangeImpact(roomOf(2.85), roomOf(2.85), state().scene!, products);
    expect(impact).toMatchObject({ aboveCeiling: [], capturedAbove: [], openings: [], blocked: [], shortened: [], loweredWallItems: [], railsLowered: [], newIssues: [] });
  });
});

describe('autosave error names the real BLOCK (S7)', () => {
  const t = ((key: string, options?: { defaultValue?: string }) => `${key}|${options?.defaultValue ?? ''}`) as unknown as TFunction;
  it('uses the first BLOCK of details.issues, else null', () => {
    const details = {
      ok: false,
      issues: [
        { code: 'CEILING_ITEM_LOW', severity: 'WARNING', itemIds: ['w'], message: 'low' },
        { code: 'VERTICAL_BOUNDARY', severity: 'BLOCK', itemIds: ['x'], message: 'above' },
      ],
    };
    expect(blockedSaveReason(t, details)).toBe('editor.issues.VERTICAL_BOUNDARY|above');
    // 61-H: an above-ceiling VERTICAL_BOUNDARY gets its own copy.
    const above = { issues: [{ ...details.issues[1], details: { reason: 'above-ceiling' } }] };
    expect(blockedSaveReason(t, above)).toBe('editor.issues.VERTICAL_BOUNDARY_ABOVE|above');
    expect(blockedSaveReason(t, { issues: [details.issues[0]] })).toBeNull();
    expect(blockedSaveReason(t, undefined)).toBeNull();
    expect(blockedSaveReason(t, 'nope')).toBeNull();
  });
});
