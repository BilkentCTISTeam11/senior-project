/**
 * CV2-16g1b-0: a door whose fitted product SLIDES has no swing arc (`effectiveFit` reads INWARD_LEFT/RIGHT on a SLIDING pick as "stacks
 * left/right"). The floor arc and its DOOR_SWING BLOCK stay for every hinged door, bit-identically: `__golden__/hinged-doors.json` was
 * generated from main before the change (`effectiveFit` table, `doorSwingPolygon`, and which floor probes `validateScene` blocks).
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { doorSwingPolygon } from './geometry';
import { effectiveFit, type OpeningFitContext, type OpeningFitSpec } from './openingProducts';
import { slidingDoorIds, validateScene, type ProductDims } from './validation';

const polygon = rectangularRoomPolygon(4, 3);
const SWINGS = ['NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const;
type Swing = (typeof SWINGS)[number];

const roomOf = (swing: Swing, width = 1.6): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset: 1, swing },
    { id: 'win', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const spec = (extra: Partial<NonNullable<ProductDims['openingSpec']>> = {}): NonNullable<ProductDims['openingSpec']> => ({
  openingType: 'DOOR',
  operation: 'SINGLE_LEAF',
  sillHeight: 0,
  stackHint: null,
  slideDepth: null,
  width: 1.6,
  height: 2.1,
  ...extra,
});
const doorProduct = (extra: Partial<NonNullable<ProductDims['openingSpec']>> = {}): ProductDims => ({
  productId: 'doorp',
  width: 1.6,
  depth: 0.1,
  height: 2.1,
  anchorType: 'WALL',
  openingSpec: spec(extra),
});
const slider = (extra: Partial<NonNullable<ProductDims['openingSpec']>> = {}) => doorProduct({ operation: 'SLIDING', slideDepth: 0.1, stackHint: 'LEFT', ...extra });
const crate: ProductDims = { productId: 'crate', width: 0.2, depth: 0.2, height: 0.8, anchorType: 'FLOOR' };
const shelf: ProductDims = { productId: 'shelf', width: 0.4, depth: 0.1, height: 0.3, anchorType: 'WALL' };

const sceneOf = (items: SceneDocument['items'], openings: SceneDocument['openings'] = []): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  openings,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const floorAt = (id: string, productId: string, x: number, z: number): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
});
const wallAt = (id: string, x: number, z: number, y: number): SceneDocument['items'][number] => ({
  ...floorAt(id, 'shelf', x, z),
  position: { x, y, z },
  anchor: 'WALL',
  wallIndex: 0,
});
const catalogue = (...dims: ProductDims[]) => new Map(dims.map((d) => [d.productId, d]));
const run = (room: RoomDocument, scene: SceneDocument, dims: ProductDims[], options = {}) =>
  validateScene(room, scene, catalogue(...dims), { skipWalkway: true, ...options });
const codes = (r: ReturnType<typeof validateScene>, code: string) => r.issues.filter((i) => i.code === code);

// The door spans x 1..2.6 on wall 0 (z = 0); a quarter disc of radius 1.6 swings into the room. A left-stacked slider keeps x 1..1.8, z 0..0.1.
const PROBES = [1.1, 1.5, 1.9, 2.3, 2.5].flatMap((x) => [0.3, 0.8, 1.3, 1.9].map((z) => [x, z] as const));
const probeScene = (finish: SceneDocument['openings']): SceneDocument =>
  sceneOf(PROBES.map(([x, z], i) => floorAt(`p${i}`, 'crate', x, z)), finish);
const blockedProbes = (r: ReturnType<typeof validateScene>) =>
  codes(r, 'DOOR_SWING').flatMap((i) => i.itemIds).sort();

describe('hinged doors are bit-identical (golden from main)', () => {
  const finish = [{ openingId: 'door', productId: 'doorp' }];

  it('effectiveFit, doorSwingPolygon and the blocked floor probes match the golden file', async () => {
    const context: OpeningFitContext = { wallLength: 4, ceilingHeight: 2.7, siblings: [] };
    const fit: Record<string, unknown> = {};
    for (const operation of ['SINGLE_LEAF', 'DOUBLE_LEAF'] as const)
      for (const swing of SWINGS)
        for (const [w, h] of [[0.9, 2.05], [0.92, 2.05], [1.2, 2.2]] as const)
          for (const withContext of [false, true]) {
            const s: OpeningFitSpec = { openingType: 'DOOR', operation, sillHeight: null, stackHint: null };
            const opening = { type: 'DOOR' as const, width: 0.9, height: 2.05, sillHeight: 0, offset: 1, swing };
            fit[`${operation}/${swing}/${w}x${h}/${withContext ? 'ctx' : 'bare'}`] = effectiveFit(s, { width: w, height: h }, opening, withContext ? context : undefined);
          }
    const arcs: Record<string, unknown> = {};
    for (const swing of SWINGS) {
      const polygonOf = doorSwingPolygon(polygon, { wallIndex: 0, offset: 1, width: 1.6, swing });
      const blocked: Record<string, string[]> = {};
      for (const operation of ['none', 'SINGLE_LEAF', 'DOUBLE_LEAF', 'TILT_TURN', 'FIXED'] as const) {
        const dims = operation === 'none' ? [crate] : [crate, doorProduct({ operation })];
        const scene = probeScene(operation === 'none' ? [] : finish);
        blocked[operation] = blockedProbes(run(roomOf(swing), scene, dims));
      }
      arcs[swing] = { polygon: polygonOf, blocked };
    }
    await expect(JSON.stringify({ fit, arcs }, null, 1) + '\n').toMatchFileSnapshot('__golden__/hinged-doors.json');
  });

  it('keeps the quarter-disc block for an inward hinged door and none for outward or no swing', () => {
    expect(blockedProbes(run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, doorProduct()]))).not.toEqual([]);
    expect(blockedProbes(run(roomOf('INWARD_RIGHT'), probeScene(finish), [crate, doorProduct()]))).not.toEqual([]);
    expect(blockedProbes(run(roomOf('OUTWARD_LEFT'), probeScene(finish), [crate, doorProduct()]))).toEqual([]);
    expect(blockedProbes(run(roomOf('NONE'), probeScene(finish), [crate, doorProduct()]))).toEqual([]);
  });
});

describe('a sliding product has no swing arc (CV2-16g1b-0)', () => {
  const finish = [{ openingId: 'door', productId: 'doorp' }];

  it('blocks no floor probe on INWARD_LEFT or INWARD_RIGHT, where the same swing blocks with a hinged product', () => {
    for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT'] as const) {
      const hinged = run(roomOf(swing), probeScene(finish), [crate, doorProduct()]);
      expect(blockedProbes(hinged).length).toBeGreaterThan(0);
      const result = run(roomOf(swing), probeScene(finish), [crate, slider({ stackHint: swing.endsWith('LEFT') ? 'LEFT' : 'RIGHT' })]);
      expect(codes(result, 'DOOR_SWING')).toEqual([]);
      expect(result.ok).toBe(true);
    }
  });

  it('keeps the walkway-wide door front WARNING (it is not an arc)', () => {
    const result = run(roomOf('INWARD_LEFT'), sceneOf([floorAt('near', 'crate', 2.3, 0.3)], finish), [crate, slider()]);
    expect(codes(result, 'DOOR_SWING')).toEqual([]);
    expect(codes(result, 'DOOR_CLEARANCE')).toEqual([expect.objectContaining({ severity: 'WARNING', itemIds: ['near'] })]);
  });

  it('still applies the sliding clearance rectangle to a tall floor item and a wall item', () => {
    // x 1..1.8, z 0..0.1 for a left stack
    const items = [floorAt('f', 'crate', 1.4, 0.05), wallAt('w', 1.4, 0.05, 1)];
    const result = run(roomOf('INWARD_LEFT'), sceneOf(items, finish), [crate, shelf, slider()], { previousOpeningProducts: new Map() });
    expect(codes(result, 'DOOR_SWING')).toEqual([]);
    expect(codes(result, 'DOOR_SLIDE_CLEARANCE').map((i) => [i.itemIds[0], i.severity])).toEqual([['f', 'BLOCK'], ['w', 'BLOCK']]);
    expect(result.ok).toBe(false);
  });

  it('keeps the arc for a door with no product, with a product of the other opening type, and when the product is not sliding', () => {
    expect(blockedProbes(run(roomOf('INWARD_LEFT'), probeScene([]), [crate, slider()]))).not.toEqual([]);
    const wrongType = run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, slider({ openingType: 'WINDOW' })]);
    expect(blockedProbes(wrongType)).not.toEqual([]);
    expect(blockedProbes(run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, doorProduct({ operation: 'DOUBLE_LEAF' })]))).not.toEqual([]);
  });

  it('keeps the arc of a hinged door while another door of the room slides', () => {
    const room = roomOf('INWARD_LEFT');
    room.openings.push({ id: 'door2', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' });
    // door2 is on the x = 4 wall; a probe 0.6 m in front of it is in its arc, not in door's
    const scene = sceneOf([floorAt('b', 'crate', 3.5, 0.9)], [{ openingId: 'door', productId: 'doorp' }]);
    expect(codes(run(room, scene, [crate, slider()]), 'DOOR_SWING')).toEqual([expect.objectContaining({ itemIds: ['b'] })]);
  });

  it('drops the arc of a sliding door with a slide mode in an interior wall and judges its clearance on face 0 (CV2-16g1b-1a-ii)', () => {
    const room: RoomDocument = {
      ...roomOf('NONE'),
      floorPolygon: rectangularRoomPolygon(5, 3),
      openings: [],
      structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.5, width: 3, depth: 0.1, rotationY: 0 }],
      structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' }],
    };
    // The door spans x 1.5..2.3 of the wall at z = 1.5; INWARD opens toward +z, so a crate 0.5 m in front of it is in the arc.
    const scene = (finish: SceneDocument['openings']) => sceneOf([floorAt('c', 'crate', 1.9, 2.0)], finish);
    const withSlider = run(room, scene([{ openingId: 'sd', productId: 'doorp' }]), [crate, slider({ width: 0.8, height: 2, slideMode: 'IN_FRAME' })]);
    expect(codes(withSlider, 'DOOR_SWING')).toHaveLength(0);
    // a NULL-mode sliding product (a vendor's) keeps the legacy arc there, as before 1a-ii
    expect(codes(run(room, scene([{ openingId: 'sd', productId: 'doorp' }]), [crate, slider({ width: 0.8, height: 2 })]), 'DOOR_SWING')).toHaveLength(1);
    expect(codes(run(room, scene([{ openingId: 'sd', productId: 'doorp' }]), [crate, doorProduct({ width: 0.8, height: 2 })]), 'DOOR_SWING')).toHaveLength(1);
    expect(codes(run(room, scene([]), [crate]), 'DOOR_SWING')).toHaveLength(1);
    // Its clearance: the half-opening it stacks to (x 1.5..1.9), 0.1 m deep on face 0 (z 1.55..1.65).
    const near = sceneOf([floorAt('n', 'crate', 1.7, 1.7)], [{ openingId: 'sd', productId: 'doorp' }]);
    expect(codes(run(room, near, [crate, slider({ width: 0.8, height: 2, slideMode: 'IN_FRAME' })]), 'DOOR_SLIDE_CLEARANCE')).toEqual([expect.objectContaining({ itemIds: ['n'], severity: 'WARNING' })]);
  });

  it('keeps the arc for a sliding product with no slide depth (its clearance zone is empty)', () => {
    for (const slideDepth of [null, 0, undefined]) {
      const result = run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, slider({ slideDepth })]);
      expect(blockedProbes(result).length).toBeGreaterThan(0);
    }
  });

  it('keeps the arc for a delisted sliding product, as the editor does, and drops it again when the product is available (CV2-16g1b-1a-i)', () => {
    const delisted = slider({ available: false });
    expect(blockedProbes(run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, delisted])).length).toBeGreaterThan(0);
    expect(codes(run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, delisted]), 'DOOR_SWING').length).toBeGreaterThan(0);
    expect([...slidingDoorIds(roomOf('INWARD_LEFT'), sceneOf([], finish), catalogue(delisted))]).toEqual([]);
    // Available (explicit or absent) is the G1b-0 behaviour: no arc.
    for (const available of [true, undefined]) {
      expect(blockedProbes(run(roomOf('INWARD_LEFT'), probeScene(finish), [crate, slider({ available })]))).toEqual([]);
      expect([...slidingDoorIds(roomOf('INWARD_LEFT'), sceneOf([], finish), catalogue(slider({ available })))]).toEqual(['door']);
    }
  });

  it('a delisted sliding product is treated as hinged: no DOOR_SLIDE_CLEARANCE zone either (CV2-16g1b-1a-i)', () => {
    const items = [floorAt('f', 'crate', 1.4, 0.05), wallAt('w', 1.4, 0.05, 1)];
    const opts = { previousOpeningProducts: new Map() };
    const live = run(roomOf('INWARD_LEFT'), sceneOf(items, finish), [crate, shelf, slider()], opts);
    expect(codes(live, 'DOOR_SLIDE_CLEARANCE')).toHaveLength(2);
    const gone = run(roomOf('INWARD_LEFT'), sceneOf(items, finish), [crate, shelf, slider({ available: false })], opts);
    expect(codes(gone, 'DOOR_SLIDE_CLEARANCE')).toEqual([]);
  });

  it('judges an opening by its first finish, like the editor does, when a scene holds two', () => {
    const two = [{ openingId: 'door', productId: 'doorp' }, { openingId: 'door', productId: 'hinged2' }];
    const hinged2 = { ...doorProduct(), productId: 'hinged2' };
    expect([...slidingDoorIds(roomOf('INWARD_LEFT'), sceneOf([], two), catalogue(slider(), hinged2))]).toEqual(['door']);
    expect([...slidingDoorIds(roomOf('INWARD_LEFT'), sceneOf([], [...two].reverse()), catalogue(slider(), hinged2))]).toEqual([]);
  });

  it('slidingDoorIds names only door openings whose product slides', () => {
    const room = roomOf('INWARD_LEFT');
    const both = [{ openingId: 'door', productId: 'doorp' }, { openingId: 'win', productId: 'doorp' }];
    expect([...slidingDoorIds(room, sceneOf([], both), catalogue(slider()))]).toEqual(['door']);
    expect([...slidingDoorIds(room, sceneOf([], both), catalogue(doorProduct()))]).toEqual([]);
    expect([...slidingDoorIds(room, sceneOf([], []), catalogue(slider()))]).toEqual([]);
  });
});
