/**
 * CV2-16g1b-3 review: a curtain hung on a door's rail follows the door when the room is resized (as one on a window does), so it stays on
 * its rail and `CURTAIN_NOT_ON_RAIL` (a BLOCK) cannot start firing because of a room edit. The room form keeps door offsets on a resize
 * (`draftRoomOf` spreads the room; the server keeps the carried-over openings), so the door is where it was and the curtain with it.
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, railForOpening, railHeight } from './curtainRails';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';
import { reprojectWallItems } from './wallReproject';

type Opening = RoomDocument['openings'][number];
const door: Opening = { id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2.0, swing: 'INWARD_LEFT' };
const window: Opening = { id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 3.6, swing: 'NONE' };
const roomOf = (width: number, openings: Opening[]): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(width, 3),
  ceilingHeight: 2.7,
  openings,
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const dims: ProductDims = { productId: 'curtain', width: 1.4, depth: 0.12, height: 2.5, anchorType: 'WALL', categorySlug: 'perde' };
const products = new Map([['curtain', dims]]);

/** Resizes the room the way the editor does (`relevelForRoom`): reproject the wall items, then reconcile the bindings. */
const resize = (oldRoom: RoomDocument, newRoom: RoomDocument, scene: SceneDocument): SceneDocument =>
  reconcileOpeningBindings(oldRoom, newRoom, reprojectWallItems(oldRoom, newRoom, scene, products), products).scene;
const hangOn = (room: RoomDocument, openingId: string, frac = 0.5) => {
  const wall = wallsOf(room.floorPolygon)[0]!;
  const o = room.openings.find((x) => x.id === openingId)!;
  const rail = railForOpening(o, wall, room, 'r');
  const p = curtainOnRail(rail, wall, o.offset + o.width * frac, 2.5, railHeight(rail, room), 1.4);
  const scene: SceneDocument = {
    ...emptyScene('room'),
    curtainRails: [rail],
    items: [{ id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' }],
  };
  return { scene, rail };
};
const blocks = (room: RoomDocument, scene: SceneDocument) =>
  validateScene(room, scene, products, { skipWalkway: true }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

describe('a curtain on a door rail when the room is resized', () => {
  const before = roomOf(5, [door]);

  it('5 m -> 6.5 m with the door where it was: the curtain stays on the door (not scaled along the wall) and on its rail', () => {
    const { scene } = hangOn(before, 'd');
    expect(scene.items[0]!.position.x).toBeCloseTo(2.45);
    const after = roomOf(6.5, [door]);
    const out = resize(before, after, scene);
    expect(out.items[0]!.position.x).toBeCloseTo(2.45);
    expect(blocks(after, out)).toEqual([]);
  });

  it('a curtain off-centre on the door keeps its place relative to the door', () => {
    const { scene } = hangOn(before, 'd', 0.8);
    const x0 = scene.items[0]!.position.x;
    const moved = roomOf(6.5, [{ ...door, offset: 2.4 }]);
    const out = resize(before, moved, scene);
    expect(out.items[0]!.position.x).toBeCloseTo(x0 + 0.4);
    expect(blocks(moved, out)).toEqual([]);
  });

  it('shrinking the room 5 m -> 4 m keeps it on the door too', () => {
    const { scene } = hangOn(before, 'd');
    const after = roomOf(4, [door]);
    const out = resize(before, after, scene);
    expect(out.items[0]!.position.x).toBeCloseTo(2.45);
    expect(blocks(after, out)).toEqual([]);
  });

  it('the old behaviour (proportional placement) is what a curtain over no opening still gets', () => {
    const bare = roomOf(5, []);
    const { scene } = hangOn(roomOf(5, [door]), 'd');
    const out = reprojectWallItems(bare, roomOf(6.5, []), scene, products);
    expect(out.items[0]!.position.x).toBeCloseTo((2.45 / 5) * 6.5);
  });

  it('a curtain on a window next to the door still follows its window, not the door', () => {
    const both = roomOf(5, [door, window]);
    const { scene } = hangOn(both, 'w');
    const x0 = scene.items[0]!.position.x;
    const out = resize(both, roomOf(6.5, [door, window]), scene);
    expect(out.items[0]!.position.x).toBeCloseTo(x0);
  });

  it('a wide curtain on a window rail whose centre lies beside a door follows the window, as on base', () => {
    const w: Opening = { ...window, offset: 2.0 }; // 2.0 .. 3.2
    const d: Opening = { ...door, offset: 3.25 }; // 3.25 .. 4.15
    const both = roomOf(6, [w, d]);
    const wall = wallsOf(both.floorPolygon)[0]!;
    // A user-lengthened window rail 1.85 .. 4.0; a curtain 1.0 m wide centred at 3.3 (over the door's start, past the window).
    const rail = { id: 'r', wallIndex: 0, offset: 1.85, length: 2.15, height: 2.3, mount: 'WALL' as const };
    const p = curtainOnRail(rail, wall, 3.3, 2.5, rail.height, 1.0);
    expect(p.along).toBeCloseTo(3.3);
    const scene: SceneDocument = {
      ...emptyScene('room'),
      curtainRails: [rail],
      items: [{ id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' }],
    };
    const wide: ProductDims = { ...dims, width: 1.0 };
    const moved = roomOf(7.5, [{ ...w, offset: 1.5 }, d]);
    const out = reprojectWallItems(both, moved, scene, new Map([['curtain', wide]]));
    // Room grows and the window moves 0.5 m left: the curtain follows the window (the door did not move).
    expect(out.items[0]!.position.x).toBeCloseTo(2.8);
  });
});
