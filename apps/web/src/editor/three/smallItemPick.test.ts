import { afterEach, describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { Ray, Vector3 } from 'three';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { shellFade } from './shellFade';
import { MIN_PICK_SIZE, padYields, pickPadSize } from './smallItemPick';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const SPOT_Y = 2.64;

const products: EditorProduct[] = [
  product('spot', { anchorType: 'CEILING', width: 0.09, depth: 0.09, height: 0.06 }),
  product('sofa', { anchorType: 'FLOOR', width: 2.2, depth: 0.9, height: 0.8 }),
  product('vase', { anchorType: 'SURFACE', width: 0.15, depth: 0.15, height: 0.3 }),
  product('beam', { anchorType: 'CEILING', width: 0.8, depth: 0.1, height: 0.1 }),
  product('mirror', { anchorType: 'WALL', width: 1, depth: 0.04, height: 1 }),
];

const item = (id: string, productId: string, x: number, y: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  assetVersion: 1,
  variantId: null,
  anchor: products.find((p) => p.id === productId)!.anchorType as PlacedItem['anchor'],
  origin: 'MANUAL',
  position: { x, y, z },
  rotationY: 0,
  ...extra,
});
const spot = (id: string, x: number) => item(id, 'spot', x, SPOT_Y, 2);

const load = (...items: PlacedItem[]) => loadScene({ ...emptyScene('r'), items }, products, room);
/** Straight down at (x, z), like the top view. */
const down = (x: number, z = 2) => new Ray(new Vector3(x, 5, z), new Vector3(0, -1, 0));

afterEach(() => {
  shellFade.walls = [];
  shellFade.ceiling = 1;
  useEditorStore.setState({ wallPick: false, placementPick: null, surfacePick: null });
});

describe('pickPadSize', () => {
  it('pads every side of a small ceiling or wall item to MIN_PICK_SIZE', () => {
    const size = { width: 0.09, depth: 0.09, height: 0.06 };
    const padded = { width: MIN_PICK_SIZE, depth: MIN_PICK_SIZE, height: MIN_PICK_SIZE };
    expect(pickPadSize('CEILING', size)).toEqual(padded);
    expect(pickPadSize('WALL', size)).toEqual(padded);
  });

  it('gives nothing to floor and surface items, or to an item with any side of MIN_PICK_SIZE or more', () => {
    const size = { width: 0.09, depth: 0.09, height: 0.06 };
    expect(pickPadSize('FLOOR', size)).toBeNull();
    expect(pickPadSize('SURFACE', size)).toBeNull();
    for (const side of ['width', 'depth', 'height'] as const) expect(pickPadSize('CEILING', { ...size, [side]: MIN_PICK_SIZE })).toBeNull();
  });
});

describe('padYields', () => {
  it('keeps a ray beside a lone spot', () => {
    load(spot('a', 2));
    expect(padYields('a', down(2.1))).toBe(false);
  });

  it('splits the overlap of two spots 20 cm apart by the closer centre', () => {
    load(spot('a', 2), spot('b', 2.2));
    expect([padYields('a', down(2.08)), padYields('b', down(2.08))]).toEqual([false, true]);
    expect([padYields('a', down(2.12)), padYields('b', down(2.12))]).toEqual([true, false]);
    // On the neighbour's own box.
    expect([padYields('a', down(2.16)), padYields('b', down(2.16))]).toEqual([false, false]);
    expect(padYields('a', down(2.149))).toBe(true);
  });

  it('breaks an exact tie by id, the same way for both', () => {
    load(spot('b', 2.25), spot('a', 2));
    expect([padYields('a', down(2.125)), padYields('b', down(2.125))]).toEqual([false, true]);
  });

  it('is not taken by a large sofa far below', () => {
    load(spot('a', 2), item('sofa', 'sofa', 2, 0, 2));
    expect(padYields('a', down(2.1))).toBe(false);
  });

  it('gives a ray to a small vase far below, but keeps a ray on its own box', () => {
    load(spot('a', 2), item('vase', 'vase', 2.05, 0.75, 2));
    expect(padYields('a', down(2.1))).toBe(true);
    expect(padYields('a', down(2))).toBe(false);
  });

  it('gives up even a ray on its own box to an item in front of it', () => {
    load(spot('a', 2), item('vase', 'vase', 2, 2.2, 2));
    const up = new Ray(new Vector3(2, 1, 2), new Vector3(0, 1, 0));
    expect(padYields('a', up)).toBe(true);
    expect(padYields('a', down(2))).toBe(false);
  });

  it('uses the real rotation of a neighbour, not an inflated box', () => {
    const beam = (rotationY: number) => item('beam', 'beam', 2.1, 2.6, 2.25, { rotationY });
    // Along x the beam spans z 2.2 .. 2.3; turned a quarter it spans z 1.85 .. 2.65.
    load(spot('a', 2), beam(0));
    expect(padYields('a', down(2.1))).toBe(false);
    load(spot('a', 2), beam(Math.PI / 2));
    expect(padYields('a', down(2.1))).toBe(true);
  });

  it('ignores an item that faded with its wall', () => {
    const sconce = item('a', 'spot', 2, 1.5, 0.045, { anchor: 'WALL', wallIndex: 0 });
    load(sconce, item('mirror', 'mirror', 2.6, 1, 0.02, { wallIndex: 0 }));
    // Past the sconce's box, into the mirror's (x 2.1 .. 3.1), from inside the room.
    const ray = new Ray(new Vector3(2.12, 1.53, 3), new Vector3(0, 0, -1));
    expect(padYields('a', ray)).toBe(true);
    shellFade.walls = [0, 1, 1, 1];
    expect(padYields('a', ray)).toBe(false);
  });

  it('always lets the ray pass while a wall, spot or surface is being picked', () => {
    load(spot('a', 2));
    useEditorStore.setState({ wallPick: true });
    expect(padYields('a', down(2.1))).toBe(true);
  });
});
