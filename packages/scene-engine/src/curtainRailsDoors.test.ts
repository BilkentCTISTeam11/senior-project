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
  openingOfRail,
  openingTakesCurtainRail,
  RAIL_CEILING_CLEARANCE,
  railAt,
  railForOpening,
  railForWindow,
  railHeight,
  railOverOpening,
  railOverWindow,
  railsOverlap,
  ROD_DROP,
} from './curtainRails';
import { resolveExterior, WINDOW_FILL_CURTAIN_FACTOR, windowFillLights } from './lighting';
import { reconcileOpeningBindings } from './openingBindings';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

type Opening = RoomDocument['openings'][number];
const door = (extra: Partial<Opening> = {}): Opening => ({ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT', ...extra });
const win = (extra: Partial<Opening> = {}): Opening => ({ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE', ...extra });
const roomOf = (openings: Opening[], ceilingHeight = 2.7, length = 4): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(length, 3),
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

  it('a door fitted with a SURFACE barn takes none (CV2-16g1b-1a-i); every other mode, no mode and a window qualify', () => {
    expect(openingTakesCurtainRail(door(), { slideMode: 'SURFACE' })).toBe(false);
    for (const slideMode of ['POCKET', 'IN_FRAME', null, undefined])
      expect(openingTakesCurtainRail(door(), { slideMode }), String(slideMode)).toBe(true);
    expect(openingTakesCurtainRail(door(), null)).toBe(true);
    // The product is only read for a door.
    expect(openingTakesCurtainRail(win(), { slideMode: 'SURFACE' })).toBe(true);
    expect(openingTakesCurtainRail({ type: 'OPENING' }, { slideMode: 'POCKET' })).toBe(false);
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

describe('openingHeadUnder counts the head of the door a rail is over, nobody else\'s', () => {
  it('a rod over a door is never lower than the door head', () => {
    const room = roomOf([door()]);
    const low: CurtainRail = { id: 'r', wallIndex: 0, offset: 1.35, length: 1.2, height: 1.0, mount: 'WALL' };
    expect(openingHeadUnder(low, room)).toBeCloseTo(2.1);
    expect(railHeight(low, room)).toBeCloseTo(2.1);
  });

  it('a window rail beside a door is left alone: window head 1.9 m, door 0.1 m from the overhang, rail stays at 2.05 m', () => {
    const w = win({ offset: 2.0, width: 1.2, sillHeight: 0.7 });
    const beside = roomOf([w, door({ offset: 3.2 + 0.15 + 0.1 })], 2.7);
    const rail = railForWindow(w, wallOf(beside), beside, 'rw');
    expect(rail.height).toBeCloseTo(2.05);
    expect(openingHeadUnder(rail, beside)).toBeCloseTo(1.9);
    const normalised = normaliseCurtainRails(beside, { curtainRails: [rail] });
    expect(normalised.curtainRails![0]).toEqual(rail);
    // The door overlapping the overhang by 0.1 m does not raise it either (centre of the rail is not over the door).
    const overlapping = roomOf([w, door({ offset: 3.2 + 0.05 })], 2.7);
    expect(normaliseCurtainRails(overlapping, { curtainRails: [rail] }).curtainRails![0]!.height).toBeCloseTo(2.05);
  });

  it('a user-lengthened window-owned rail whose centre lands over a door is not raised by the door head', () => {
    const w = win({ offset: 2.0, width: 1.2, sillHeight: 0.7 }); // head 1.9
    const d = door({ offset: 3.3, width: 0.9 }); // head 2.1
    const long = roomOf([w, d], 2.7, 6);
    const rail: CurtainRail = { id: 'rw', wallIndex: 0, offset: 1.85, length: 3.65, height: 2.05, mount: 'WALL' }; // centre 3.675, over the door
    expect(openingOfRail(rail, long.openings)).toBe(w);
    expect(openingHeadUnder(rail, long)).toBeCloseTo(1.9);
    expect(railHeight(rail, long)).toBeCloseTo(2.05);
    expect(normaliseCurtainRails(long, { curtainRails: [rail] }).curtainRails![0]).toEqual(rail);
  });

  it('a door rail lengthened to a neighbouring window still clears the door head under its centre', () => {
    const both = roomOf([win({ offset: 0.2, width: 1.2 }), door({ offset: 1.45 })]);
    const rail: CurtainRail = { id: 'r', wallIndex: 0, offset: 1.3, length: 1.2, height: 1.0, mount: 'WALL' };
    expect(openingHeadUnder(rail, both)).toBeCloseTo(2.1);
  });

  it('a plain OPENING head is not counted', () => {
    const room = roomOf([{ ...door(), type: 'OPENING' as const }]);
    expect(openingHeadUnder({ wallIndex: 0, offset: 1.35, length: 1.2 }, room)).toBeNull();
  });
});

describe('who owns a rail (openingOfRail, railOverOpening)', () => {
  const w = win({ offset: 2.0, width: 1.2 }); // 2.0 .. 3.2, rail 1.85 .. 3.35
  const d = door({ offset: 3.45, width: 0.9 }); // 0.1 m past the rail's overhang
  const near = door({ offset: 3.3, width: 0.9 }); // reaches 0.05 into the overhang, centre 3.75 outside
  const room = roomOf([w, d], 2.7, 6);
  const rail = railForOpening(w, wallOf(room), room, 'rw');

  it('a door beside the window does not take the window rail; the window keeps it', () => {
    expect(openingOfRail(rail, room.openings)).toBe(w);
    expect(railOverOpening([rail], d, room.openings)).toBeNull();
    expect(railOverOpening([rail], w, room.openings)).toBe(rail);
    const overlapping = roomOf([w, near], 2.7, 6);
    expect(openingOfRail(rail, overlapping.openings)).toBe(w);
    expect(railOverOpening([rail], near, overlapping.openings)).toBeNull();
    expect(railOverOpening([rail], near)).toBeNull();
  });

  it('a window next to a door rail does not take the door rail', () => {
    const doorRail = railForOpening(d, wallOf(room), room, 'rd'); // 3.3 .. 4.5
    expect(openingOfRail(doorRail, room.openings)).toBe(d);
    expect(railOverOpening([doorRail], w, room.openings)).toBeNull();
    expect(railOverOpening([doorRail], d, room.openings)).toBe(doorRail);
    // without siblings a window still has the rail it overlaps, as always
    expect(railOverOpening([doorRail], win({ offset: 2.2, width: 1.2 }))).toBe(doorRail);
  });

  it('the window wins when both centres lie on a long rail, and an orphan window rail stays the window\'s', () => {
    const long: CurtainRail = { id: 'l', wallIndex: 0, offset: 1.0, length: 4.0, height: 2.4, mount: 'WALL' };
    expect(openingOfRail(long, room.openings)).toBe(w);
    expect(openingOfRail(rail, [d])).toBeNull();
    expect(openingOfRail(rail, [w, door({ id: 'd2', offset: 2.6, width: 0.4, wallIndex: 1 })])).toBe(w);
  });

  it('two windows on one rail: both still find it (their old rule)', () => {
    const w2 = win({ id: 'w2', offset: 3.0, width: 0.8 });
    const two = roomOf([w, w2], 2.7, 6);
    expect(railOverOpening([rail], w2, two.openings)).toBe(rail);
  });

  it('a new door rail beside a window rail is trimmed short of it', () => {
    const doorRail = railForOpening(d, wallOf(room), room, 'rd', 'WALL', [rail]); // wants 3.3 .. 4.5, window rail ends at 3.35
    expect(doorRail.offset).toBeCloseTo(3.35);
    expect(doorRail.offset + doorRail.length).toBeCloseTo(4.5);
    expect(railsOverlap(rail, doorRail)).toBe(false);
    // A door only 0.1 m from the window (its span starts inside the window rail's overhang): the rail starts where the window rail ends.
    const closeDoor = door({ offset: 3.3, width: 0.9 });
    const closeRail = railForOpening(closeDoor, wallOf(room), room, 'rc', 'WALL', [rail]);
    expect(closeRail.offset).toBeCloseTo(3.35);
    expect(closeRail.offset + closeRail.length).toBeCloseTo(4.35);
    expect(railsOverlap(rail, closeRail)).toBe(false);
    expect(railOverOpening([closeRail], closeDoor, [w, closeDoor])).toBe(closeRail);
    const left = railForOpening(w, wallOf(room), room, 'rw2', 'WALL', [doorRail]);
    expect(left.offset + left.length).toBeCloseTo(3.35); // window path untouched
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

describe('a door beside a window on the same wall', () => {
  const w = win({ offset: 2.0, width: 1.2 }); // rail 1.85 .. 3.35
  const d = door({ offset: 3.45, width: 0.9 });
  const room = roomOf([w, d], 2.7, 6);
  const wallRail = railForOpening(w, wallOf(room), room, 'rw');
  const products = new Map([['curtain', curtainDims(2.0)]]);
  const hung = (): SceneDocument => ({ ...emptyScene('room'), curtainRails: [wallRail], items: [curtainItem('c', 2.6, wallRail.height - 2.5)] });

  it('bindings: the window moves its own rail; door edits move no rail and leave the scene as it was', () => {
    const s = hung();
    const movedWindow = reconcileOpeningBindings(room, { ...room, openings: [{ ...w, offset: 2.4 }, d] }, s, products);
    expect(movedWindow.scene.curtainRails![0]!.offset).toBeCloseTo(wallRail.offset + 0.4);
    for (const patch of [{ offset: 3.7 }, { width: 1.3 }, { sillHeight: 0.2 }]) {
      expect(reconcileOpeningBindings(room, { ...room, openings: [w, { ...d, ...patch }] }, s, products).scene).toBe(s);
    }
    expect(reconcileOpeningBindings(room, { ...room, openings: [w] }, s, products).scene).toBe(s);
  });

  it('the rail of the window removed with the door beside it still orphans, never follows the door', () => {
    const s = hung();
    expect(reconcileOpeningBindings(room, { ...room, openings: [d] }, s, products).scene).toBe(s);
  });

  it('daylight: a curtain on the window rail dims the window fill, not an open or glazed door beside it', () => {
    const sun = resolveExterior({ preset: 'DAYLIGHT', fixtureItemId: null, exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
    const big = { ...room, floorPolygon: rectangularRoomPolygon(8, 6) };
    const s = hung();
    const curtains = new Map([['c', 2.0]]);
    const bare = (o: Parameters<typeof windowFillLights>[3]) => windowFillLights(big, { ...s, curtainRails: [], items: [] }, sun, o);
    const open = { max: 6, openDoors: { d: true } };
    const withCurtain = windowFillLights(big, s, sun, { ...open, curtains });
    const without = bare(open);
    expect(withCurtain.find((f) => f.openingId === 'd')!.intensity).toBeCloseTo(without.find((f) => f.openingId === 'd')!.intensity);
    expect(withCurtain.find((f) => f.openingId === 'w')!.intensity).toBeCloseTo(without.find((f) => f.openingId === 'w')!.intensity * WINDOW_FILL_CURTAIN_FACTOR);
  });

  it('validation: a curtain that touches only the door still warns when it hangs on the window rail', () => {
    const narrow = new Map([['curtain', curtainDims(0.2)]]);
    const s: SceneDocument = { ...emptyScene('room'), curtainRails: [wallRail], items: [curtainItem('c', 3.35, 0.15)] };
    const touching = { ...room, openings: [w, { ...d, offset: 3.4 }] };
    const codes = validateScene(touching, s, narrow, { skipWalkway: true }).issues.map((i) => i.code);
    expect(codes).toContain('CURTAIN_NOT_ON_WINDOW');
    expect(codes).not.toContain('CURTAIN_NOT_ON_RAIL');
  });
});
