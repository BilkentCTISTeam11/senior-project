/**
 * CV2-16g1b-3: an outer-wall door that is not a SURFACE barn can carry a curtain rail, as a window does. One test per generalised
 * place (rail geometry, head under a rail, validation, bindings, daylight). Window behaviour is pinned by `windowRailsUnchanged.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { type CurtainRail, emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  CURTAIN_RAIL_OVERHANG,
  CURTAIN_RAIL_STANDOFF,
  curtainOnRail,
  normaliseCurtainRails,
  openingHeadUnder,
  openingTakesCurtainRail,
  RAIL_CEILING_CLEARANCE,
  railAt,
  railForOpening,
  railForWindow,
  railHeight,
  railOverOpening,
  railOverWindow,
  ROD_DROP,
} from './curtainRails';
import { resolveExterior, WINDOW_FILL_CURTAIN_FACTOR, windowFillLights } from './lighting';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

type Opening = RoomDocument['openings'][number];
const door = (extra: Partial<Opening> = {}): Opening => ({ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT', ...extra });
const win = (extra: Partial<Opening> = {}): Opening => ({ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE', ...extra });
const roomOf = (openings: Opening[], ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight,
  openings,
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const wallOf = (room: RoomDocument, i = 0) => wallsOf(room.floorPolygon)[i]!;
const curtainDims = (w = 1.4, height = 2.5): ProductDims => ({ productId: 'curtain', width: w, depth: 0.12, height, anchorType: 'WALL', categorySlug: 'perde' });
const curtainItem = (id: string, along: number, y = 0.15, wallIndex = 0): SceneDocument['items'][number] => ({
  id,
  productId: 'curtain',
  variantId: null,
  assetVersion: 1,
  position: { x: along, y, z: CURTAIN_RAIL_STANDOFF },
  rotationY: 0,
  anchor: 'WALL',
  wallIndex,
  origin: 'MANUAL',
});

describe('openingTakesCurtainRail', () => {
  it('a window and a door qualify, a plain opening does not', () => {
    expect(openingTakesCurtainRail(win())).toBe(true);
    expect(openingTakesCurtainRail(door())).toBe(true);
    expect(openingTakesCurtainRail({ type: 'OPENING' })).toBe(false);
  });
});

describe('rail over a door (railForOpening)', () => {
  const room = roomOf([door()]);
  it('is the door plus the overhang each side, at ceiling - 0.05 on a wall', () => {
    const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r');
    expect(rail.offset).toBeCloseTo(1.5 - CURTAIN_RAIL_OVERHANG);
    expect(rail.length).toBeCloseTo(0.9 + 2 * CURTAIN_RAIL_OVERHANG);
    expect(rail.height).toBeCloseTo(2.7 - RAIL_CEILING_CLEARANCE);
    expect(rail.mount).toBe('WALL');
  });

  it('a 250 cm curtain hangs with its top at the rod (ceiling 2.6 m, rod 2.55 m)', () => {
    const low = roomOf([door()], 2.6);
    const rail = railForOpening(low.openings[0]!, wallOf(low), low, 'r');
    expect(rail.height).toBeCloseTo(2.55);
    const p = curtainOnRail(rail, wallOf(low), 1.95, 2.5, railHeight(rail, low), 1.4);
    expect(p.y + 2.5).toBeCloseTo(2.55);
  });

  it('the CEILING korniş sits ROD_DROP under the ceiling', () => {
    const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r', 'CEILING');
    expect(rail.height).toBeCloseTo(2.7 - ROD_DROP);
  });

  it('is kept on its wall and trimmed short of a neighbouring rail', () => {
    const edge = roomOf([door({ offset: 0.05 })]);
    const rail = railForOpening(edge.openings[0]!, wallOf(edge), edge, 'r');
    expect(rail.offset).toBe(0);
    const other: CurtainRail = { id: 'o', wallIndex: 0, offset: 0.2, length: 0.35, height: 2.6, mount: 'WALL' };
    const trimmed = railForOpening(door({ offset: 0.7 }), wallOf(edge), edge, 'r', 'WALL', [other]);
    expect(trimmed.offset).toBeCloseTo(0.55);
  });

  it('railForWindow stays the window rule (head + overhang) and is the same function', () => {
    expect(railForWindow).toBe(railForOpening);
    const w = roomOf([win()]);
    expect(railForWindow(w.openings[0]!, wallOf(w), w, 'r').height).toBeCloseTo(2.25);
    expect(railOverWindow).toBe(railOverOpening);
  });

  it('railOverOpening finds the rail over a door', () => {
    const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r');
    expect(railOverOpening([rail], room.openings[0]!)).toBe(rail);
    expect(railOverOpening([{ ...rail, offset: 3.2, length: 0.5 }], room.openings[0]!)).toBeNull();
  });
});

describe('openingHeadUnder counts door heads', () => {
  it('a rod over a door is never lower than the door head; a window rail spanning a door head is raised once', () => {
    const room = roomOf([door()]);
    const low: CurtainRail = { id: 'r', wallIndex: 0, offset: 1.35, length: 1.2, height: 1.0, mount: 'WALL' };
    expect(openingHeadUnder(low, room)).toBeCloseTo(2.1);
    expect(railHeight(low, room)).toBeCloseTo(2.1);
    // A window at 0.9..2.1 beside a door: its rail (offset reaches 0.15 into the door span) must clear the door head.
    const both = roomOf([win({ offset: 0.2, width: 1.2 }), door({ offset: 1.45 })]);
    const winRail: CurtainRail = { id: 'rw', wallIndex: 0, offset: 0.05, length: 1.5, height: 1.5, mount: 'WALL' };
    const first = normaliseCurtainRails(both, { curtainRails: [winRail] });
    expect(first.curtainRails![0]!.height).toBeCloseTo(2.1);
    // once: normalising again changes nothing
    expect(normaliseCurtainRails(both, first)).toBe(first);
  });

  it('a plain OPENING head is not counted', () => {
    const room = roomOf([{ ...door(), type: 'OPENING' as const }]);
    expect(openingHeadUnder({ wallIndex: 0, offset: 1.35, length: 1.2 }, room)).toBeNull();
  });
});

describe('validation: CURTAIN_NOT_ON_WINDOW and a door rail', () => {
  const products = new Map([['curtain', curtainDims()]]);
  const codes = (room: RoomDocument, scene: SceneDocument) => validateScene(room, scene, products, { skipWalkway: true }).issues.map((i) => i.code);

  it('a curtain on a door rail raises no CURTAIN_NOT_ON_WINDOW and no CURTAIN_NOT_ON_RAIL', () => {
    const room = roomOf([door()]);
    const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r');
    const p = curtainOnRail(rail, wallOf(room), 1.95, 2.5, rail.height, 1.4);
    const scene = { ...emptyScene('room'), curtainRails: [rail], items: [curtainItem('c', 1.95, p.y)] };
    const found = codes(room, scene);
    expect(found).not.toContain('CURTAIN_NOT_ON_WINDOW');
    expect(found).not.toContain('CURTAIN_NOT_ON_RAIL');
  });

  it('a curtain on a wall with no window or door still warns; a plain OPENING does not count', () => {
    const none = roomOf([]);
    const scene = { ...emptyScene('room'), items: [curtainItem('c', 1.95)] };
    expect(codes(none, scene)).toContain('CURTAIN_NOT_ON_WINDOW');
    const hole = roomOf([{ ...door(), type: 'OPENING' as const }]);
    expect(codes(hole, scene)).toContain('CURTAIN_NOT_ON_WINDOW');
    const other = roomOf([door({ wallIndex: 1 })]);
    expect(codes(other, scene)).toContain('CURTAIN_NOT_ON_WINDOW');
  });
});

describe('bindings: a rail follows its door', () => {
  const room = roomOf([door()]);
  const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r');
  const products = new Map([['curtain', curtainDims()]]);
  const scene = (): SceneDocument => ({ ...emptyScene('room'), curtainRails: [rail], items: [curtainItem('c', 1.95, rail.height - 2.5)] });
  const withDoor = (patch: Partial<Opening>): RoomDocument => ({ ...room, openings: [{ ...door(), ...patch }] });

  it('moves the rail and its curtain with a moved door', () => {
    const out = reconcileOpeningBindings(room, withDoor({ offset: 2.2 }), scene(), products);
    expect(out.scene.curtainRails![0]!.offset).toBeCloseTo(rail.offset + 0.7);
    expect(out.scene.items[0]!.position.x).toBeCloseTo(1.95 + 0.7);
    expect(out.notes.map((n) => n.code)).toEqual(['RAIL_FOLLOWED_WINDOW', 'CURTAIN_FOLLOWED_RAIL']);
  });

  it('lengthens the rail with a wider door', () => {
    const out = reconcileOpeningBindings(room, withDoor({ width: 1.3 }), scene(), products);
    expect(out.scene.curtainRails![0]!.length).toBeCloseTo(rail.length + 0.4);
  });

  it('leaves the rail where it is when the door is deleted, retyped or moved to another wall', () => {
    const s = scene();
    expect(reconcileOpeningBindings(room, { ...room, openings: [] }, s, products).scene).toBe(s);
    expect(reconcileOpeningBindings(room, withDoor({ wallIndex: 1 }), s, products).scene).toBe(s);
    expect(reconcileOpeningBindings(room, withDoor({ type: 'WINDOW', offset: 2 }), s, products).scene).toBe(s);
  });

  it('a rail over an interior-wall door does not exist: structure openings are not in room.openings and no rail moves', () => {
    const s = scene();
    const withStructure = { ...room, structureOpenings: [{ id: 'sd', structureId: 's', type: 'DOOR' as const, width: 0.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' as const }] };
    const moved = { ...withStructure, structureOpenings: [{ ...withStructure.structureOpenings[0]!, offset: 1.5 }] };
    expect(reconcileOpeningBindings(withStructure, moved, s, products).scene).toBe(s);
  });
});

describe('daylight: a curtain over a door', () => {
  const sun = resolveExterior({ preset: 'DAYLIGHT', fixtureItemId: null, exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
  const room = { ...roomOf([door({ id: 'd', offset: 1.5, width: 1 })]), floorPolygon: rectangularRoomPolygon(8, 6) };
  const rail = railForOpening(room.openings[0]!, wallOf(room), room, 'r');
  const base: SceneDocument = { ...emptyScene('room'), curtainRails: [rail], items: [curtainItem('c', 2)] };
  const fill = (scene: SceneDocument, options: Parameters<typeof windowFillLights>[3]) => windowFillLights(room, scene, sun, options)[0];
  const curtains = new Map([['c', 1.4]]);

  it('dims the fill of an open door by the curtain factor', () => {
    const open = { max: 6, openDoors: { d: true } };
    const bare = fill({ ...base, curtainRails: [], items: [] }, open)!;
    const curtained = fill(base, { ...open, curtains })!;
    expect(curtained.intensity).toBeCloseTo(bare.intensity * WINDOW_FILL_CURTAIN_FACTOR);
  });

  it('dims the fill of a shut glazed door product; a shut solid door gives no fill either way', () => {
    const glazed = { max: 6, fittedOpeningIds: new Set(['d']), glazedOpenings: new Map([['d', 0.6]]) };
    const bare = fill({ ...base, curtainRails: [], items: [] }, glazed)!;
    expect(fill(base, { ...glazed, curtains })!.intensity).toBeCloseTo(bare.intensity * WINDOW_FILL_CURTAIN_FACTOR);
    expect(fill(base, { max: 6, fittedOpeningIds: new Set(['d']), curtains })).toBeUndefined();
  });

  it('a curtain beside the door (off its span) does not dim it, nor one with no rail', () => {
    const open = { max: 6, openDoors: { d: true } };
    const bare = fill({ ...base, curtainRails: [], items: [] }, open)!;
    expect(fill({ ...base, items: [curtainItem('c', 3.8)], curtainRails: [] }, { ...open, curtains })!.intensity).toBeCloseTo(bare.intensity);
    expect(fill({ ...base, curtainRails: [] }, { ...open, curtains })!.intensity).toBeCloseTo(bare.intensity);
    expect(railAt([rail], 0, 2)).toBe(rail);
  });

  it('a plain OPENING is never dimmed by a curtain', () => {
    const hole: RoomDocument = { ...room, openings: [{ ...door(), type: 'OPENING', width: 1, swing: 'NONE' }] };
    const bare = windowFillLights(hole, { ...base, curtainRails: [], items: [] }, sun, { max: 6 })[0]!;
    const curtained = windowFillLights(hole, base, sun, { max: 6, curtains })[0]!;
    expect(curtained.intensity).toBeCloseTo(bare.intensity);
  });
});
