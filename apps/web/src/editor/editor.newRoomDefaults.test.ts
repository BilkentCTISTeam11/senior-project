import { beforeEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_FLOOR_KEY,
  BUILTIN_WALL_KEY,
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_SPOT_PRODUCT_ID,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  defaultSpotLayout,
} from '@keyif/scene-engine';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { NEW_ROOM_DEFAULT_SOURCES, newRoomDefaultsEligible, usableDefaultDoor, usableSurfaceDefault } from './newRoomDefaults';
import { loadScene, product, room, sceneOf, state } from './recessTestKit';

/** CV2-19 C: the new-room defaults in the editor store, and the gate and product checks around them. */
const surface = (id: string, target: 'WALL' | 'FLOOR'): EditorProduct =>
  ({ ...product(id, { anchorType: 'SURFACE' }), kind: 'SURFACE', surface: { targets: [target], priceUnit: target === 'WALL' ? 'LITRE' : 'M2' } }) as never;
const wall = surface(DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL');
const floor = surface(DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'FLOOR');
const spot = product(DEFAULT_SPOT_PRODUCT_ID, {
  anchorType: 'CEILING', fixtureType: 'SPOT', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.035, price: 250,
});

beforeEach(() => {
  loadScene(sceneOf([]), []);
});

describe('applyNewRoomDefaults', () => {
  it('sets the wall and floor products (keeping the built-in keys) and the spots in ONE undo step', () => {
    const before = state().past.length;
    const points = defaultSpotLayout(room).points;
    expect(state().applyNewRoomDefaults({ wall, floor, spots: { product: spot, points } })).toEqual({ wall: true, floor: true, spots: points.length });
    expect(state().past.length).toBe(before + 1);
    const scene = state().scene!;
    expect(scene.defaultWall).toEqual({ key: BUILTIN_WALL_KEY, productId: DEFAULT_WALL_SURFACE_PRODUCT_ID });
    expect(scene.floor).toEqual({ key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID });
    expect(scene.items).toHaveLength(points.length);
    expect(state().products[wall.id]).toBe(wall);
    expect(state().dirty).toBe(true);
    // One undo reverts wall, floor and spots together.
    state().undo();
    const reverted = state().scene!;
    expect(reverted.defaultWall.productId).toBeUndefined();
    expect(reverted.floor.productId).toBeUndefined();
    expect(reverted.items).toHaveLength(0);
  });

  it('skips what is not given: no spots, and no change at all when nothing is usable', () => {
    expect(state().applyNewRoomDefaults({ wall: null, floor, spots: null })).toEqual({ wall: false, floor: true, spots: 0 });
    expect(state().scene!.defaultWall.productId).toBeUndefined();
    const steps = state().past.length;
    expect(state().applyNewRoomDefaults({})).toEqual({ wall: false, floor: false, spots: 0 });
    expect(state().past.length).toBe(steps);
  });

  it('keeps a ref that already carries a product', () => {
    const own = { key: 'floor/oak-light', productId: '00000000-0000-4000-8000-0000000000aa' };
    loadScene({ ...sceneOf([]), floor: own }, []);
    expect(state().applyNewRoomDefaults({ wall, floor }).floor).toBe(false);
    expect(state().scene!.floor).toEqual(own);
  });
});

describe('restoreBuiltinSurfaces (the autosave fallback)', () => {
  it('puts the built-in keys back for default products only, outside history, and keeps the scene dirty', () => {
    const other = { key: 'wall/brick', productId: '00000000-0000-4000-8000-0000000000bb' };
    state().applyNewRoomDefaults({ wall, floor });
    state().setWall(other, 1);
    const steps = state().past.length;
    expect(state().restoreBuiltinSurfaces()).toBe(true);
    const scene = state().scene!;
    expect(scene.floor).toEqual({ key: BUILTIN_FLOOR_KEY });
    expect(scene.defaultWall).toEqual({ key: BUILTIN_WALL_KEY });
    expect(scene.walls.find((w) => w.wallIndex === 1)?.material).toEqual(other);
    expect(state().past.length).toBe(steps);
    expect(state().dirty).toBe(true);
    expect(state().restoreBuiltinSurfaces()).toBe(false);
  });
});

describe('the shared gate and the product checks', () => {
  const r = (source: RoomDocument['source']) => ({ ...room, source }) as RoomDocument;
  const base = () => ({ ...state(), designId: 'd', version: 1, readOnly: false, room: r('TEMPLATE'), scene: emptyScene('r') });

  it('accepts a template, the configurators and a scan; refuses items, a saved design, read-only and another design', () => {
    expect([...NEW_ROOM_DEFAULT_SOURCES].sort()).toEqual(['CAPTURE', 'CONFIGURATOR_POLYGON', 'CONFIGURATOR_RECT', 'TEMPLATE']);
    for (const source of NEW_ROOM_DEFAULT_SOURCES) expect(newRoomDefaultsEligible({ ...base(), room: r(source) }, 'd')).toBe(true);
    expect(newRoomDefaultsEligible({ ...base(), room: { ...r('TEMPLATE'), source: 'OTHER' as never } }, 'd')).toBe(false);
    expect(newRoomDefaultsEligible({ ...base(), scene: { ...emptyScene('r'), items: [{} as never] } }, 'd')).toBe(false);
    expect(newRoomDefaultsEligible({ ...base(), version: 2 }, 'd')).toBe(false);
    expect(newRoomDefaultsEligible({ ...base(), readOnly: true }, 'd')).toBe(false);
    expect(newRoomDefaultsEligible(base(), 'other')).toBe(false);
  });

  it('takes only the expected, available surface/door products', () => {
    expect(usableSurfaceDefault(wall, DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL')).toBe(true);
    expect(usableSurfaceDefault(wall, DEFAULT_WALL_SURFACE_PRODUCT_ID, 'FLOOR')).toBe(false); // wrong target
    expect(usableSurfaceDefault({ ...wall, available: false }, DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL')).toBe(false);
    expect(usableSurfaceDefault(floor, DEFAULT_WALL_SURFACE_PRODUCT_ID, 'FLOOR')).toBe(false);
    expect(usableSurfaceDefault(undefined, DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL')).toBe(false);
    const door = { ...product(DEFAULT_DOOR_PRODUCT_ID, {}), opening: { openingType: 'DOOR' } } as never as EditorProduct;
    expect(usableDefaultDoor(door)).toBe(true);
    expect(usableDefaultDoor({ ...door, available: false })).toBe(false);
    expect(usableDefaultDoor({ ...door, opening: { openingType: 'WINDOW' } } as never)).toBe(false);
    expect(usableDefaultDoor(undefined)).toBe(false);
  });
});
