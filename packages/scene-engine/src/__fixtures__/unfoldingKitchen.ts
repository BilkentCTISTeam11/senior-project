import type { CapturedObject, KitchenRun, PlacedItem, RoomDocument, RoomStructure, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../effectiveRoom';
import { deriveRuns } from '../runs/layout';
import { CATALOG, lineDims, lineMember } from '../runs/parts.testkit';
import { runParts } from '../runs/parts';
import { faced, item, rectRoom, roomOf, run, sceneOf } from '../runs/runs.testkit';
import type { ProductDims } from '../validation';
import type { UnfoldingProduct, UnfoldingWall, WallUnfoldingInput } from '../wallUnfolding';

/**
 * PRO-V2-13 §9 (test-only): the test kitchen, an L kitchen of the standard line, and small rooms that each show one property. The walls of
 * `rectRoom` are: 0 along z = 0 (seen from inside, x goes to the right), 1 on the right, 2 opposite, 3 on the left.
 */
const DIMS: Record<string, [width: number, depth: number, height: number, slug: string, anchor?: ProductDims['anchorType']]> = {
  ovenUnit: [0.595, 0.55, 0.595, 'firin'], washer: [0.598, 0.55, 0.82, 'bulasik-makinesi'], cooler: [0.54, 0.545, 1.772, 'buzdolabi'],
  bowl: [0.5, 0.4, 0.2, 'evye', 'SURFACE'], vase: [0.1, 0.1, 0.3, 'dekor', 'SURFACE'], hob: [0.58, 0.51, 0.05, 'ocak', 'SURFACE'], tap: [0.06, 0.2, 0.32, 'batarya', 'SURFACE'], basin: [0.4, 0.3, 0.15, 'lavabo', 'SURFACE'],
  table: [1.2, 0.8, 0.75, 'masa'], sofa: [2, 0.9, 0.8, 'koltuk'], chair: [0.45, 0.5, 0.85, 'sandalye'], wardrobe: [1.2, 0.6, 2.1, 'gardirop'],
  clock: [0.3, 0.05, 0.3, 'duvar-saati', 'WALL'], curtain: [1.4, 0.08, 2.2, 'perde', 'WALL'], lamp: [0.3, 0.3, 0.2, 'spot', 'CEILING'],
};
const NAMES: Record<string, string> = {
  base: 'Alt dolap', sink: 'Evye altı', drawer: 'Çekmeceli alt', oven: 'Fırın altı', dishwasher: 'Bulaşık makinesi kapağı', cornerL: 'L köşe alt', blind: 'Kör köşe alt',
  wall: 'Üst dolap', wallShort: 'Üst dolap kısa', wallCorner: 'Köşe üst', shelf: 'Açık raf', wallFiller: 'Üst dolgu', tall: 'Boy dolap', tallOven: 'Fırın boy',
  fridge: 'Buzdolabı boy', filler: 'Alt dolgu', endPanel: 'Yan panel', tallFiller: 'Boy dolgu',
  ovenUnit: 'Ankastre fırın 60', washer: 'Bulaşık makinesi', cooler: 'Buzdolabı', bowl: 'Evye', vase: 'Vazo', hob: 'Ocak', tap: 'Batarya', basin: 'Lavabo', table: 'Yemek masası', sofa: 'Kanepe', chair: 'Sandalye',
  wardrobe: 'Gardırop', clock: 'Duvar saati', curtain: 'Fon perde', lamp: 'Spot',
};
const dims: ReadonlyMap<string, ProductDims> = new Map([
  ...lineDims,
  ...Object.entries(DIMS).map(([id, [width, depth, height, categorySlug, anchorType = 'FLOOR']]) => [id, { productId: id, width, depth, height, anchorType, categorySlug }] as const),
]);
const products: ReadonlyMap<string, UnfoldingProduct> = new Map(Object.entries(NAMES).map(([id, name]) => [id, { name, vendorName: id in DIMS ? 'Örnek Mağaza' : null, variants: [] }]));

/** Any room and scene as the drawing gets them: the design merged in, the poses of the runs derived. */
export function unfoldingInput(room: RoomDocument, scene: SceneDocument, extra: Partial<WallUnfoldingInput> = {}): WallUnfoldingInput {
  const effective = effectiveRoom(room, scene);
  const derived = deriveRuns(effective, scene, dims, CATALOG);
  return { room: effective, scene: derived.scene, dims, templates: CATALOG, products, layout: derived.layout, parts: runParts(effective, derived.scene, derived.layout, CATALOG, dims), roomName: 'Mutfak', ...extra };
}

export const placed = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  item(id, productId, { position: { x, y: 0, z }, anchor: DIMS[productId]?.[4] ?? 'FLOOR', ...extra });
/** In the frame of the host: the poses of a run carry its guests along (`deriveRuns`). */
const inSlot = (id: string, productId: string, hostItemId: string, key: string, at: [number, number, number]): PlacedItem => placed(id, productId, at[0], at[2], { position: { x: at[0], y: at[1], z: at[2] }, slot: { hostItemId, key } });
const child = (id: string, productId: string, parentItemId: string, at: [number, number, number]): PlacedItem => placed(id, productId, at[0], at[2], { position: { x: at[0], y: at[1], z: at[2] }, parentItemId });
export const opening = (id: string, wallIndex: number, type: 'DOOR' | 'WINDOW' | 'OPENING', offset: number, width: number, height: number, sillHeight = 0): RoomDocument['openings'][number] =>
  ({ id, wallIndex, type, offset, width, height, sillHeight, swing: 'NONE' });
const wide = (width: number) => ({ size: { width } });

/** An interior wall of 3 m from x = 1 to x = 4, 10 cm thick, with a door 190 to 270 cm from its start; from its start 40 60 75 cm on side A and 50 60 70 cm on side B. */
export function partition(structure: Partial<RoomStructure> = {}, extra: Partial<RoomDocument> = {}): WallUnfoldingInput {
  const face = (side: 'A' | 'B') => ({ wall: { structureId: 'part', side } });
  const wall: RoomStructure = { id: 'part', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 3, depth: 0.1, rotationY: 0, ...structure };
  const room = rectRoom(5, 4, {
    structures: [wall], structureOpenings: [{ id: 'door', structureId: 'part', type: 'DOOR', offset: 1.9, width: 0.8, height: 2.05, sillHeight: 0, swing: 'NONE' }], ...extra,
  });
  return unfoldingInput(room, faced(room, sceneOf([
    lineMember('a1', 'a', 0, 'base', wide(0.4)), lineMember('a2', 'a', 0.4, 'drawer'), lineMember('a3', 'a', 1, 'base', wide(0.75)),
    lineMember('b1', 'b', 0, 'base', wide(0.5)), lineMember('b2', 'b', 0.5, 'drawer'), lineMember('b3', 'b', 1.1, 'base', wide(0.7)),
  ], [run('a', 'x', face('A')), run('b', 'x', face('B'))])));
}

/** Wall 0 is "wall 1" of the spec (3.60 m), wall 3 the second one (3.00 m); the corner between them is at the left of wall 0 and at the right of wall 3. */
export function unfoldingKitchen(): WallUnfoldingInput {
  const room = rectRoom(3.6, 3, { ceilingHeight: 2.6, openings: [opening('window', 0, 'WINDOW', 1.5, 0.8, 1, 1.05)] });
  const runs: KitchenRun[] = [
    run('q', 'w0', { corners: { start: 'p' } }), run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } }),
    run('qu', 'w0', { kind: 'WALL', corners: { start: 'pu' } }), run('pu', 'w3', { kind: 'WALL', fixedEnd: 'END', corners: { end: 'qu' } }),
  ];
  const items = [
    lineMember('q-corner', 'q', 0, 'cornerL'), lineMember('q-washer', 'q', 0.9, 'dishwasher'), lineMember('q-sink', 'q', 1.5, 'sink'), lineMember('q-oven', 'q', 2.3, 'oven'),
    lineMember('q-filler', 'q', 2.9, 'filler', wide(0.1)), lineMember('q-fridge', 'q', 3, 'fridge'),
    lineMember('p-base', 'p', 0.9, 'base', wide(0.8)), lineMember('p-drawer', 'p', 1.7, 'drawer'), lineMember('p-panel', 'p', 2.3, 'endPanel'),
    lineMember('qu-corner', 'qu', 0, 'wallCorner'), lineMember('qu-left', 'qu', 0.6, 'wall', wide(0.9)), lineMember('qu-right', 'qu', 2.3, 'wall'),
    lineMember('pu-1', 'pu', 0.6, 'wall'), lineMember('pu-2', 'pu', 1.2, 'wall', wide(0.8)),
    inSlot('washer', 'washer', 'q-washer', 'bulasik-makinesi', [0, 0, 0.005]), inSlot('oven', 'ovenUnit', 'q-oven', 'firin', [0, 0.225, 0.025]), inSlot('cooler', 'cooler', 'q-fridge', 'buzdolabi', [0, 0.118, 0]),
    child('bowl', 'bowl', 'q-sink', [0, 0.7, 0]), child('hob', 'hob', 'q-oven', [0, 0.86, 0]), child('vase', 'vase', 'p-base', [0.1, 0.86, 0]),
    placed('table', 'table', 2, 2), placed('clock', 'clock', 3.575, 1.5, { position: { x: 3.575, y: 1.8, z: 1.5 }, wallIndex: 1 }), child('table-vase', 'vase', 'table', [2, 0.75, 2]),
  ];
  return unfoldingInput(room, sceneOf(items, runs));
}

const captured = (id: string, x: number, z: number, extra: Partial<CapturedObject> = {}): CapturedObject =>
  ({ id, category: 'cabinet', width: 0.8, depth: 0.5, height: 0.9, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...extra });
const zones = (...list: Record<string, unknown>[]) => ({ designZones: list as unknown as SceneDocument['designZones'] });
const oneRun = (...members: PlacedItem[]) => sceneOf(members, [run('r', 'w0')]);
const free = (...items: PlacedItem[]) => sceneOf(items, []);
const area = (id: string, x: number, z: number, width: number, depth: number, elevation: number, more = {}) => ({ id, x, z, width, depth, elevation, ...more });

/** Built-in products and their depth in the worktop; the line products that may take them. */
const SUNK: Record<string, number> = { bowl: 0.199, hob: 0.045 };
const recessDims = (extra: Record<string, Partial<ProductDims>> = {}): ReadonlyMap<string, ProductDims> => new Map([...dims].map(([id, d]) => [id, {
  ...d, ...(id === 'hob' ? { width: 0.5 } : {}), ...(SUNK[id] ? { recessEligible: true, resolvedRecessDepth: SUNK[id] } : {}), ...(id === 'base' || id === 'sink' ? { acceptsRecessed: true } : {}), ...extra[id],
}]));
/** Three modules under a window: 80 cm (`s`), 60 cm (`h`), 60 cm (`p`), with their worktop at 86 cm, and what stands on them. */
export function worktop(guests: PlacedItem[], sizes: Record<string, Partial<ProductDims>> = {}, more: PlacedItem[] = []): WallUnfoldingInput {
  return unfoldingInput(rectRoom(3, 3, { openings: [opening('w', 0, 'WINDOW', 0.2, 1, 1.1, 0.95)] }),
    sceneOf([lineMember('s', 'r', 0, 'sink', wide(0.8)), lineMember('h', 'r', 0.8), lineMember('p', 'r', 1.4), ...more, ...guests], [run('r', 'w0')]), { dims: recessDims(sizes) });
}
/** On a module of `worktop`: `u` and `z` from the middle of the module, which carries it along; its underside at `y`. */
export const on = (host: string, id: string, productId: string, y: number, u = 0, z = 0): PlacedItem => child(id, productId, host, [u, y, z]);

/** One property each: the input and the wall that shows it. */
export const SMALL_ROOMS = {
  /** From (0, 0) to (3, 4): 5 m, 53.13° to the x axis. A window 1 m from its start. */
  slanted: () => ({ wall: 0, input: unfoldingInput(roomOf([[0, 0], [3, 4], [-1, 4]], { openings: [opening('o', 0, 'WINDOW', 1, 1.2, 1.1, 0.9)] }), free(placed('chair', 'chair', 1.56, 2.58, { rotationY: Math.atan2(-0.8, 0.6) }))) }),
  door: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { openings: [opening('d', 0, 'DOOR', 0.3, 0.9, 2.1), opening('w', 0, 'WINDOW', 2, 1.4, 1.2, 0.9)] }), free(placed('sofa', 'sofa', 2.7, 0.5))) }),
  /** 2.70 m high up to x = 1 m; from there the ceiling falls to 2.10 m at the right wall. */
  slopedCeiling: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { ceilingAreas: [area('c', 1, 0, 3, 3, 0.6, {
    polygon: [[1, 0], [4, 0], [4, 3], [1, 3]] as Vec2[], split: { a: [1, 0], b: [1, 3], side: -1 }, transition: { kind: 'FULL' },
  })] }), free(placed('sofa', 'sofa', 1.2, 0.45))) }),
  droppedCeiling: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { ceilingAreas: [area('c', 3, 0, 1, 3, 0.3)] }), oneRun(lineMember('a', 'r', 0, 'tall'), lineMember('b', 'r', 0.6))) }),
  /** The right half of the wall stands on a floor 15 cm higher. */
  raisedFloor: () => ({ wall: 0, input: unfoldingInput(rectRoom(3.6, 3, { ceilingHeight: 2.6, raisedAreas: [area('f', 1.2, 0, 2.4, 3, 0.15)] }), oneRun(lineMember('a', 'r', 0), lineMember('b', 'r', 0.6), lineMember('c', 'r', 1.2), lineMember('d', 'r', 1.8))) }),
  columns: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { structures: [
    { id: 'at', kind: 'COLUMN', shape: 'RECT', x: 1, z: 0.2, width: 0.4, depth: 0.4, rotationY: 0 }, { id: 'far', kind: 'COLUMN', shape: 'ROUND', x: 3, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 },
  ] }), free(placed('sofa', 'sofa', 2.3, 0.45))) }),
  /** An interior wall that meets the wall, and one that hangs from the ceiling and meets it. */
  interiorWalls: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { structures: [
    { id: 'wall', kind: 'WALL', shape: 'RECT', x: 1.5, z: 0.75, width: 1.5, depth: 0.1, rotationY: -Math.PI / 2 }, { id: 'hang', kind: 'WALL', shape: 'RECT', x: 3, z: 0.75, width: 1.5, depth: 0.1, rotationY: -Math.PI / 2, drop: 0.4 },
  ] }), free()) }),
  /** The wall goes on 30 cm further back at its right end, as wall 2 (index). */
  jog: () => ({ wall: 0, input: unfoldingInput(roomOf([[0, 0], [2, 0], [2, -0.3], [4, -0.3], [4, 3], [0, 3]]), sceneOf([lineMember('a', 'r', 0), placed('sofa', 'sofa', 3, 0.5)], [run('r', 'w0')])) }),
  /** One straight wall in two pieces, with a sofa over the joint. */
  splitWall: () => ({ wall: 0, input: unfoldingInput(roomOf([[0, 0], [2, 0], [4, 0], [4, 3], [0, 3]]), free(placed('sofa', 'sofa', 1.6, 0.5))) }),
  /** The backs of the sofas are 9 and 11 cm from the wall. */
  nearAndFar: () => ({ wall: 0, input: unfoldingInput(rectRoom(6, 3), free(placed('near', 'sofa', 1.5, 0.54), placed('far', 'sofa', 4.5, 0.56))) }),
  turned: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3), free(placed('chair', 'chair', 1, 0.4, { rotationY: Math.PI / 4 }), placed('side', 'sofa', 3, 1.02, { rotationY: Math.PI / 2 }))) }),
  external: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3), free(placed('mine', 'external:1', 2, 0.3, { external: { kind: 'GENERAL', width: 1.5, depth: 0.5, height: 1.1 } })), { products: new Map([['external:1', { name: 'Kendi büfem', vendorName: 'Başka mağaza', variants: [] }]]) }) }),
  /** One stays, one is hidden, one is replaced, one stands in the middle of the room. */
  scanned: () => ({ wall: 0, input: unfoldingInput(rectRoom(5, 3, { capturedObjects: [captured('stays', 0.8, 0.25), captured('hidden', 2, 0.25), captured('replaced', 3, 0.25), captured('away', 3, 1.8)] }), {
    ...free(placed('new', 'chair', 3, 0.3)), capturedEdits: [{ capturedId: 'hidden', hidden: true }, { capturedId: 'replaced', replacedByItemId: 'new' }] as SceneDocument['capturedEdits'],
  }) }),
  /** The wardrobe hides the left half of the window; a chair stands behind nothing. */
  wardrobe: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, { openings: [opening('w', 0, 'WINDOW', 1.2, 1.2, 1.2, 0.9)] }), free(placed('w1', 'wardrobe', 1.2, 0.3), placed('behind', 'vase', 1.2, 0.05), placed('curtain', 'curtain', 1.8, 0.06, { position: { x: 1.8, y: 0.1, z: 0.06 }, wallIndex: 0 }), placed('lamp', 'lamp', 3, 0.2, { position: { x: 3, y: 2.5, z: 0.2 } }))) }),
  /** 40 cm from the left corner, 25 cm before the right one, closed by an end panel; laid out from the right end. */
  fixedEnd: () => ({ wall: 0, input: unfoldingInput(rectRoom(3, 3), sceneOf([lineMember('p', 'r', 0.25, 'endPanel'), lineMember('a', 'r', 0.268, 'base', wide(0.9)), lineMember('f', 'r', 1.168, 'filler', wide(0.03)), lineMember('b', 'r', 1.198, 'base', wide(1.2))], [run('r', 'w0', { fixedEnd: 'END' })])) }),
  twoRuns: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3), sceneOf([lineMember('a', 'r', 0), lineMember('b', 's', 0, 'drawer')], [run('r', 'w0'), run('s', 'w0', { fixedEnd: 'END' })])) }),
  /** The run of the next wall ends in the corner; the run of this wall begins 62 cm from it, 2 cm after it. */
  linkedCorner: () => ({ wall: 0, input: unfoldingInput(rectRoom(3, 3), sceneOf([lineMember('a', 'q', 0.62), lineMember('b', 'q', 1.22), lineMember('n', 'p', 0), lineMember('n2', 'p', 0.6)], [run('q', 'w0', { corners: { start: 'p' } }), run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } })])) }),
  /** The same at a corner of 100°. */
  slantedCorner: () => {
    const t = (100 * Math.PI) / 180;
    return { wall: 1, input: unfoldingInput(roomOf([[4 * Math.cos(t), 4 * Math.sin(t)], [0, 0], [4, 0], [4, 4]] as Vec2[]), sceneOf([lineMember('a', 'q', 0.9), lineMember('n', 'p', 0)], [run('q', 'w1'), run('p', 'w0', { fixedEnd: 'END' })])) };
  },
  /** Wall units of two heights over base units. */
  twoHeights: () => ({ wall: 0, input: unfoldingInput(rectRoom(3, 3, { ceilingHeight: 2.6 }), sceneOf([
    lineMember('a', 'r', 0), lineMember('b', 'r', 0.6), lineMember('u', 'u', 0, 'wall'), lineMember('v', 'u', 0.6, 'wall', { size: { height: 0.9 } }),
  ], [run('r', 'w0'), run('u', 'w0', { kind: 'WALL' })])) }),
  /** A cornice of 6 cm over the wall units of both runs of a corner; wall 3 shows the corner unit from the side. */
  cornice: () => ({ wall: 3, input: unfoldingInput(rectRoom(3, 3), sceneOf([
    lineMember('c', 'q', 0, 'wallCorner'), lineMember('q2', 'q', 0.6, 'wall'), lineMember('p1', 'p', 0.6, 'wall'), lineMember('p2', 'p', 1.2, 'wall'),
  ], [
    run('q', 'w0', { kind: 'WALL', corners: { start: 'p' }, cornice: { height: 0.06, finish: 'white-matt' } }), run('p', 'w3', { kind: 'WALL', fixedEnd: 'END', corners: { end: 'q' }, cornice: { height: 0.06, finish: 'white-matt' } }),
  ])) }),
  /** An interior wall 5 cm from the wall and parallel to it, with a door. */
  wallInFront: () => ({ wall: 0, input: unfoldingInput(rectRoom(4, 3, {
    structures: [{ id: 'front', kind: 'WALL', shape: 'RECT', x: 2, z: 0.1, width: 2, depth: 0.1, rotationY: 0 }],
    structureOpenings: [{ id: 'door', structureId: 'front', type: 'DOOR', offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }],
  }), free()) }),
  /** 59.7 cm is no size of the line (steps of 1 cm), so its parts cannot be built. */
  notBuilt: () => ({ wall: 0, input: unfoldingInput(rectRoom(3, 3), oneRun(lineMember('a', 'r', 0), lineMember('odd', 'r', 0.6, 'base', wide(0.597)))) }),
  narrow: () => ({ wall: 0, input: unfoldingInput(rectRoom(3, 3), oneRun(...[0, 1, 2, 3, 4, 5].map((i) => lineMember(`n${i}`, 'r', 0.6 + i * 0.03, i % 2 ? 'filler' : 'filler', wide(0.03))), lineMember('a', 'r', 0), lineMember('b', 'r', 0.78))) }),
  /** A lining with a recess and two shelves, a niche in the wall, a finish, a joinery box; a refused zone. */
  zones: () => ({ wall: 0, input: unfoldingInput(rectRoom(6, 3), { ...free(), ...zones(
    { id: 'lining', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2, top: 2.2, protrusion: 0.15, panel: { style: 'SLAT' }, recesses: [{ id: 'r', from: 0.8, to: 1.6, bottom: 1, top: 1.9, depth: 0.12, shelves: 2, led: true }] },
    { id: 'niche', kind: 'WALL_ZONE', wallId: 'w0', from: 2.5, to: 3.2, bottom: 1, top: 1.6, niche: 0.08 },
    { id: 'paint', kind: 'WALL_ZONE', wallId: 'w0', from: 3.5, to: 4.2, finish: { key: 'wall/white' } },
    { id: 'shelf', kind: 'JOINERY', wallId: 'w0', from: 4.5, to: 5.5, depth: 0.35, height: 0.5, baseY: 0.3, type: 'BOX' },
    { id: 'refused', kind: 'WALL_ZONE', wallId: 'w0', from: 0.6, to: 1, finish: { key: 'wall/white' } },
  ) }) }),
  /** A sink that is flush with the worktop, a hob 5 mm above it, a tap in front of the window. */
  worktop: () => ({ wall: 0, input: worktop([on('s', 'bowl', 'bowl', 0.661), on('h', 'hob', 'hob', 0.815), on('s', 'tap', 'tap', 0.86, 0, -0.24)]) }),
  /** The faces of an interior wall without symmetry; A looks to +z, so its left is x = 1, and the left of B is x = 4. */
  faceA: () => ({ wall: { structureId: 'part', side: 'A' }, input: partition() }),
  faceB: () => ({ wall: { structureId: 'part', side: 'B' }, input: partition() }),
  /** Wall units on a wall that hangs 90 cm from the ceiling, 60 cm from its start, seen from behind it. */
  hangingFace: () => {
    const wall = { structureId: 'hang', side: 'B' as const }, room = rectRoom(5, 4, { ceilingHeight: 2.6, structures: [{ id: 'hang', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 2, depth: 0.1, rotationY: 0, drop: 0.9 }] });
    return { wall, input: unfoldingInput(room, faced(room, sceneOf([lineMember('u', 'h', 0, 'wall'), lineMember('v', 'h', 0.6, 'wall', wide(0.5))], [run('h', 'x', { kind: 'WALL', inset: 0.6, wall })]))) };
  },
} satisfies Record<string, () => { wall: UnfoldingWall; input: WallUnfoldingInput }>;
export type SmallRoom = keyof typeof SMALL_ROOMS;

/** A room that has everything that the sheet leaves out, and what it says about it. */
export function everything(): WallUnfoldingInput {
  const scan = (id: string, x: number, z: number, more = {}) => ({ id, category: 'cabinet', width: 0.4, depth: 0.1, height: 0.5, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...more });
  const room = rectRoom(6, 4, {
    capturedObjects: [scan('near', 5, 0.1), scan('far', 5, 2), scan('behind', 1, 0.05), scan('gone', 4, 0.2, { visible: false }), scan('light', 4, 0.1, { category: 'ceiling_lamp', anchor: 'CEILING' })],
    structures: [
      { id: 's', kind: 'COLUMN', shape: 'RECT', x: 4, z: 2, width: 0.3, depth: 0.3, rotationY: 0 },
      { id: 'front', kind: 'WALL', shape: 'RECT', x: 5.6, z: 0.1, width: 0.7, depth: 0.05, rotationY: 0 }, { id: 'end', kind: 'WALL', shape: 'RECT', x: 2, z: 0.6, width: 1.2, depth: 0.1, rotationY: -Math.PI / 2 },
    ],
    structureOpenings: ['front', 'end'].map((structureId) => ({ id: `door-${structureId}`, structureId, type: 'DOOR' as const, offset: 0.1, width: 0.5, height: 2, sillHeight: 0, swing: 'NONE' as const })),
  });
  const zones = [
    { id: 'panel', kind: 'WALL_ZONE', wallId: 'w0', from: 2.5, to: 3.5, top: 2.6, protrusion: 0.12, panel: { style: 'SLAT', led: 'TOP' } },
    { id: 'paint', kind: 'WALL_ZONE', wallId: 'w0', from: 0.6, to: 1.4, top: 1.5, finish: { key: 'wall/white' } },
    { id: 'box', kind: 'JOINERY', wallId: 'w2', from: 1, to: 2, depth: 0.3, height: 0.5, baseY: 0, type: 'BOX' },
  ];
  const wallItem = (id: string, product: string, x: number, y: number, z: number, wallIndex: number) => placed(id, product, x, z, { position: { x, y, z }, wallIndex });
  return unfoldingInput(room, {
    ...sceneOf([
      placed('wardrobe', 'wardrobe', 1, 0.4), placed('hidden', 'vase', 1, 0.1), placed('top', 'vase', 1, 0.4, { parentItemId: 'wardrobe' }), placed('sink', 'bowl', 1, 0.4, { parentItemId: 'wardrobe' }), placed('free', 'table', 2, 2), wallItem('other', 'clock', 5.975, 1.5, 2, 1),
      placed('unknown', 'not-in-the-catalogue', 2, 2), placed('lampNear', 'lamp', 4, 0.2), placed('lampFar', 'lamp', 4, 2), wallItem('curtain', 'curtain', 4.5, 0.2, 0.06, 0),
    ], []),
    curtainRails: [{ id: 'rail', wallIndex: 0, offset: 4, length: 1, height: 2.4 }, { id: 'rail2', wallIndex: 2, offset: 1, length: 1, height: 2.4 }],
    baseboard: { height: 0.08, material: { key: 'baseboard/white' } } as unknown as SceneDocument['baseboard'],
    designZones: zones as unknown as SceneDocument['designZones'],
  }, { stairs: [[[4, 0.05], [5, 0.05], [5, 1], [4, 1]]] });
}
