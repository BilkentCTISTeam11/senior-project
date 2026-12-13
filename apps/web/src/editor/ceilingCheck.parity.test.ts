import { beforeEach, describe, expect, it } from 'vitest';
import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { ceilingOverflows, newCeilingOffenders, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { dimsOf, emptyFurnitureBaseline, recessRootGeometryMapOf, relevelForRoom, useEditorStore, validateEditorScene } from './editor.store';
import { roomChangeImpact } from './roomChangeImpact';

/**
 * Task 61-H (architect 1): one model. The server's room-save check (`ceilingOverflows`: the validator's predicate on the
 * load pipeline) must name the same items as the validator after the editor's own adaptations, both on a room edit
 * (`relevelForRoom`, what `setRoom` commits) and on a later load of the design under the new room.
 */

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
const wall = (id: string, height: number, extra: Partial<EditorProduct> = {}) =>
  product(id, { anchorType: 'WALL', allowedAnchors: ['WALL'], categorySlug: 'tablo', width: 0.8, depth: 0.2, height, ...extra });
const all = [
  product('chandelier', { anchorType: 'CEILING', allowedAnchors: ['CEILING'], categorySlug: 'avize', fixtureType: 'CHANDELIER', width: 0.6, depth: 0.6, height: 0.6 }),
  product('wardrobe', { categorySlug: 'gardrop', width: 1.2, depth: 0.6, height: 2.4 }),
  product('tall', { categorySlug: 'gardrop', width: 1.2, depth: 0.6, height: 2.1 }),
  wall('ac', 0.3, { categorySlug: 'klima' }),
  wall('panel', 2.5),
  wall('shelf', 0.3, { categorySlug: 'duvar-rafi', depth: 0.25, carriesItems: true }),
  product('vase', { anchorType: 'SURFACE', allowedAnchors: ['SURFACE'], categorySlug: 'vazo', width: 0.2, depth: 0.2, height: 0.3 }),
];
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
  const w = wallsOf(rectangularRoomPolygon(4, 4))[index]!;
  const depth = products[productId]!.depth;
  return item(id, productId, {
    anchor: 'WALL',
    wallIndex: index,
    rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]),
    position: {
      x: w.start[0] + w.dir[0] * along + w.inwardNormal[0] * (depth / 2),
      y,
      z: w.start[1] + w.dir[1] * along + w.inwardNormal[1] * (depth / 2),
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

const aboveIds = (issues: { code: string; itemIds: string[]; details?: Record<string, unknown> }[]) =>
  [
    ...new Set(
      issues
        .filter((i) => i.code === 'TOO_TALL_FOR_ROOM' || (i.code === 'VERTICAL_BOUNDARY' && i.details?.reason === 'above-ceiling'))
        .flatMap((i) => i.itemIds),
    ),
  ].sort();

const loadArgs = (room: RoomDocument, scene: SceneDocument, readOnly = false) => ({
  designId: 'd',
  roomId: 'room',
  name: 'n',
  version: 1,
  room,
  scene,
  products: all,
  readOnly,
});

/** The three views of the same edit: server helper, room-edit relevel and a later load. */
function views(oldRoom: RoomDocument, newRoom: RoomDocument, scene: SceneDocument) {
  const server = [...ceilingOverflows(newRoom, scene, dimsOf(products), recessRootGeometryMapOf(products)).keys()].sort();
  const relevelled = relevelForRoom(oldRoom, newRoom, scene, products);
  const edit = aboveIds(validateEditorScene(newRoom, relevelled, products, new Map(), new Map(), emptyFurnitureBaseline(), { skipWalkway: true }).issues);
  useEditorStore.getState().load(loadArgs(newRoom, scene));
  const load = aboveIds(useEditorStore.getState().validation!.issues);
  const impact = roomChangeImpact(oldRoom, newRoom, scene, products).aboveCeiling.sort();
  return { server, edit, load, impact };
}

beforeEach(() => useEditorStore.setState({ room: null, scene: null, designId: null }));

describe('ceilingOverflows parity with relevelForRoom and load (61-H)', () => {
  it('the spec scenario, 285 -> 200: only the wardrobe', () => {
    const scene = sceneOf([
      item('c', 'chandelier', { position: { x: 2, y: 1.95, z: 2 } }),
      item('w', 'wardrobe', { position: { x: 3.3, y: 0, z: 2 }, rotationY: -Math.PI / 2 }),
      onWall('a', 'ac', 2, 1.5, 2.4),
    ]);
    const v = views(roomOf(2.85), roomOf(2.0), scene);
    expect(v).toEqual({ server: ['w'], edit: ['w'], load: ['w'], impact: ['w'] });
  });

  it('a SURFACE guest on a lowered wall shelf: helper, relevel and load agree', () => {
    const scene = sceneOf([
      onWall('sh', 'shelf', 2, 2, 1.9),
      { ...onWall('v', 'vase', 2, 2, 2.2), anchor: 'SURFACE', wallIndex: undefined, rotationY: 0, parentItemId: 'sh' },
    ]);
    // Sanity: in the 285 cm room the vase sits on the shelf with no vertical issue.
    expect(views(roomOf(2.85), roomOf(2.85), scene).server).toEqual([]);
    const v = views(roomOf(2.85), roomOf(2.0), scene);
    expect(v).toEqual({ server: ['v'], edit: ['v'], load: ['v'], impact: ['v'] });
    // The shelf went down 20 cm (top at the 2.00 m ceiling) and the vase followed it: re-supported, not left behind.
    expect(ceilingOverflows(roomOf(2.0), scene, dimsOf(products)).get('v')).toBeCloseTo(0.3, 6);
    const loaded = useEditorStore.getState().scene!.items;
    expect(loaded.find((i) => i.id === 'sh')!.position.y).toBeCloseTo(1.7, 6);
    expect(loaded.find((i) => i.id === 'v')!.position.y).toBeCloseTo(2.0, 6);
    const relevelled = relevelForRoom(roomOf(2.85), roomOf(2.0), scene, products).items;
    expect(relevelled.find((i) => i.id === 'v')!.position.y).toBeCloseTo(2.0, 6);
  });

  it('a ceiling-frame edit over wall items: the AC is lowered (no error), a 2.50 m panel pokes out', () => {
    const scene = sceneOf([onWall('a', 'ac', 2, 1.5, 2.4), onWall('p', 'panel', 1, 2, 0.2)]);
    const framed = roomOf(2.85, { ceilingFrame: { width: 0.4, elevation: 0.5 } });
    const v = views(roomOf(2.85), framed, scene);
    expect(v).toEqual({ server: ['p'], edit: ['p'], load: ['p'], impact: ['p'] });
  });

  it('a raised-area podium under a wardrobe', () => {
    const podium = { id: 'podium', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 };
    const scene = sceneOf([item('t', 'tall', { position: { x: 2, y: 0.3, z: 2 } })]);
    const v = views(roomOf(2.85, { raisedAreas: [podium] }), roomOf(2.3, { raisedAreas: [podium] }), scene);
    expect(v).toEqual({ server: ['t'], edit: ['t'], load: ['t'], impact: ['t'] });
    // New with the edit: the server names it.
    expect(newCeilingOffenders(roomOf(2.85, { raisedAreas: [podium] }), roomOf(2.3, { raisedAreas: [podium] }), scene, dimsOf(products)).items).toEqual(['t']);
  });
});

describe('review 3: a podium removed in the same edit as a lower ceiling', () => {
  it('server, relevel, load and the form agree (the item is judged on the floor)', () => {
    const podium = { id: 'podium', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 };
    const scene = sceneOf([item('t', 'tall', { position: { x: 2, y: 0.3, z: 2 } })]);
    expect(views(roomOf(2.85, { raisedAreas: [podium] }), roomOf(2.2), scene)).toEqual({ server: [], edit: [], load: [], impact: [] });
    expect(views(roomOf(2.85, { raisedAreas: [podium] }), roomOf(2.0), scene)).toEqual({ server: ['t'], edit: ['t'], load: ['t'], impact: ['t'] });
    expect(newCeilingOffenders(roomOf(2.85, { raisedAreas: [podium] }), roomOf(2.2), scene, dimsOf(products)).items).toEqual([]);
  });
});

describe('a legacy design with an item above the ceiling still loads (H3)', () => {
  it('loads editable with the BLOCK shown, and read-only (shared view)', () => {
    const scene = sceneOf([item('w', 'wardrobe', { position: { x: 2, y: 0, z: 2 } })]);
    useEditorStore.getState().load(loadArgs(roomOf(2.0), scene));
    let s = useEditorStore.getState();
    expect(s.scene!.items.map((i) => i.id)).toEqual(['w']);
    expect(s.validation!.ok).toBe(false);
    expect(s.validation!.issues).toContainEqual(expect.objectContaining({ code: 'TOO_TALL_FOR_ROOM', severity: 'BLOCK' }));
    expect(s.dirty).toBe(false);
    useEditorStore.getState().load(loadArgs(roomOf(2.0), scene, true));
    s = useEditorStore.getState();
    expect(s.readOnly).toBe(true);
    expect(s.scene!.items.map((i) => i.id)).toEqual(['w']);
    expect(s.validation!.ok).toBe(false);
  });
});

describe('CV2-04g: a recessed ceiling guest across a ceiling change', () => {
  const asset = { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/rec.glb', recessShape: 'CIRCLE', recessDepth: 0.065, boundsHeight: 0.068 };
  const rec = product('rec', {
    anchorType: 'CEILING', allowedAnchors: ['CEILING'], categorySlug: 'spot', fixtureType: 'SPOT', width: 0.1, depth: 0.1, height: 0.068,
    resolvedRecessDepth: 0.065, recessEligible: true, recessPlacementReason: null, asset, currentValidatedAsset: asset,
  });
  const pool = { ...products, rec };
  const guestScene = (ceiling: number) =>
    sceneOf([{ id: 'g', productId: 'rec', variantId: null, assetVersion: 1, position: { x: 2, y: ceiling - 0.068 + 0.065, z: 2 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' }]);

  it('the room-change impact does not flag a guest when the ceiling changes by less than its depth, and server, relevel and load agree', () => {
    const scene = guestScene(2.85);
    const newRoom = roomOf(2.82);
    expect(roomChangeImpact(roomOf(2.85), newRoom, scene, pool).aboveCeiling).toEqual([]);
    expect([...ceilingOverflows(newRoom, scene, dimsOf(pool), recessRootGeometryMapOf(pool)).keys()]).toEqual([]);
    // The relevel re-pins at the product depth (not flush), as the server's adaptForLoad does.
    const relevelled = relevelForRoom(roomOf(2.85), newRoom, scene, pool);
    expect(relevelled.items.find((i) => i.id === 'g')!.position.y).toBeCloseTo(2.82 - 0.068 + 0.065, 9);
    const after = validateEditorScene(newRoom, relevelled, pool, new Map(), new Map(), emptyFurnitureBaseline(), { skipWalkway: true });
    expect(aboveIds(after.issues)).toEqual([]);
  });
});
