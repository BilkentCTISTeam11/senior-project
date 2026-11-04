import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  defaultWallMountHeight,
  DEFAULT_WALL_MOUNT,
  FALLBACK_WALL_MOUNT_BOTTOM,
  isCurtain,
  isHeightAdjustable,
  maxRecess,
  pinFixedItems,
  pinnedHeight,
  recessOf,
} from './mountRules';

describe('isHeightAdjustable', () => {
  it('lets hanging ceiling fixtures move, not built-in ones', () => {
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'CHANDELIER' })).toBe(true);
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'PENDANT' })).toBe(true);
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'NONE' })).toBe(true);
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'SPOT' })).toBe(false);
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'LED_STRIP' })).toBe(false);
  });

  it('keeps curtains on their rail but lets other wall items move', () => {
    expect(isHeightAdjustable({ anchor: 'WALL', fixtureType: 'NONE', categorySlug: 'perde' })).toBe(
      false,
    );
    expect(
      isHeightAdjustable({ anchor: 'WALL', fixtureType: 'SCONCE', categorySlug: 'aydinlatma' }),
    ).toBe(true);
    expect(
      isHeightAdjustable({ anchor: 'WALL', fixtureType: 'LED_STRIP', categorySlug: 'led-serit' }),
    ).toBe(true);
    expect(isHeightAdjustable({ anchor: 'WALL', fixtureType: 'NONE' })).toBe(true);
  });

  it('has nothing to say about floor items, which follow the floor', () => {
    expect(isHeightAdjustable({ anchor: 'FLOOR', fixtureType: 'NONE' })).toBe(false);
    expect(isHeightAdjustable({ anchor: 'SURFACE', fixtureType: 'TABLE_LAMP' })).toBe(false);
  });

  it('follows the item anchor, not the product default (a TV on the wall vs the floor)', () => {
    const tv = { fixtureType: 'NONE', categorySlug: 'televizyon' };
    expect(isHeightAdjustable({ ...tv, anchor: 'WALL' })).toBe(true);
    expect(isHeightAdjustable({ ...tv, anchor: 'FLOOR' })).toBe(false);
  });
});

describe('pinnedHeight / pinFixedItems', () => {
  const room: RoomDocument = {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(4, 3),
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
  };
  const curtain = { width: 2, depth: 0.1, height: 2.4, fixtureType: 'NONE', categorySlug: 'perde' };
  const item = (anchor: 'WALL' | 'FLOOR', y: number) => ({
    id: 'c',
    productId: 'curtain',
    variantId: null,
    assetVersion: 1,
    position: { x: 2, y, z: 0.05 },
    rotationY: 0,
    anchor,
    origin: 'MANUAL' as const,
  });

  it('pins a curtain on the wall to the ceiling, by the item anchor', () => {
    expect(pinnedHeight(room, item('WALL', 0.2), curtain)).toBeCloseTo(0.3);
    expect(pinnedHeight(room, item('FLOOR', 0), curtain)).toBeNull();
  });

  it('hangs a curtain from its rail rod, not from the ceiling (54-C)', () => {
    const rails = [{ id: 'r', wallIndex: 0, offset: 1, length: 2, height: 2.6 }];
    const placed = { ...item('WALL', 0), wallIndex: 0 };
    expect(isCurtain({ anchor: 'WALL', categorySlug: 'perde' })).toBe(true);
    expect(isCurtain({ anchor: 'FLOOR', categorySlug: 'perde' })).toBe(false);
    expect(pinnedHeight(room, placed, curtain, 0, rails)).toBeCloseTo(0.2);
    // Off the rail it falls back to the ceiling pin.
    expect(pinnedHeight(room, { ...placed, position: { x: 3.9, y: 0, z: 0.05 } }, curtain, 0, rails)).toBeCloseTo(0.3);
  });

  it('lets a spot sink into the ceiling slab, never past its own height (54-B)', () => {
    const spot = { width: 0.1, depth: 0.1, height: 0.06, fixtureType: 'SPOT' };
    const ceiling = { id: 's', productId: 'spot', variantId: null, assetVersion: 1, position: { x: 1, y: 2.64, z: 1 }, rotationY: 0, anchor: 'CEILING' as const, origin: 'MANUAL' as const };
    expect(maxRecess({ ...spot, anchor: 'CEILING' })).toBeCloseTo(0.058);
    expect(maxRecess({ ...spot, anchor: 'FLOOR' })).toBe(0);
    expect(pinnedHeight(room, ceiling, spot, 0.04)).toBeCloseTo(2.68);
    expect(pinnedHeight(room, ceiling, spot, 0.5)).toBeCloseTo(2.698);
    const scene = { items: [ceiling], lighting: { fixtures: [{ itemId: 's', recess: 0.04 }] } } as unknown as SceneDocument;
    expect(recessOf(scene, 's', { ...spot, anchor: 'CEILING' })).toBeCloseTo(0.04);
    expect(pinFixedItems(room, scene, { spot }).items[0]!.position.y).toBeCloseTo(2.68);
  });

  it('returns the same scene when nothing moves', () => {
    const scene = { items: [item('WALL', 0.3)], lighting: {} } as unknown as SceneDocument;
    expect(pinFixedItems(room, scene, { curtain })).toBe(scene);
    const pulled = { items: [item('WALL', 0.1)], lighting: {} } as unknown as SceneDocument;
    expect(pinFixedItems(room, pulled, { curtain }).items[0]!.position.y).toBeCloseTo(0.3);
  });
});

describe('defaultWallMountHeight', () => {
  it('carries the CV2-07a table', () => {
    expect(DEFAULT_WALL_MOUNT).toEqual({
      televizyon: { reference: 'centre', heightM: 1.1 },
      ayna: { reference: 'centre', heightM: 1.5 },
      tablo: { reference: 'centre', heightM: 1.5 },
      'duvar-rafi': { reference: 'bottom', heightM: 1.2 },
      'mutfak-dolabi': { reference: 'bottom', heightM: 1.45 },
      'mutfak-modulu': { reference: 'bottom', heightM: 1.45 },
      'lavabo-dolabi': { reference: 'bottom', heightM: 0.5 },
      davlumbaz: { reference: 'bottom', heightM: 1.55 },
      klima: { reference: 'bottom', heightM: 2.1 },
      'semsiye-tente': { reference: 'bottom', heightM: 2.2 },
    });
  });

  it('turns a centre reference into a bottom height', () => {
    expect(defaultWallMountHeight('televizyon', 0.6, 2.7)).toBeCloseTo(0.8);
    expect(defaultWallMountHeight('ayna', 1, 2.7)).toBeCloseTo(1);
  });

  it('uses bottom references as they are', () => {
    expect(defaultWallMountHeight('mutfak-dolabi', 0.7, 2.7)).toBeCloseTo(1.45);
    expect(defaultWallMountHeight('mutfak-modulu', 0.7, 2.7)).toBeCloseTo(1.45);
    expect(defaultWallMountHeight('lavabo-dolabi', 0.5, 2.7)).toBeCloseTo(0.5);
  });

  it('falls back to today’s 1.40 m bottom', () => {
    expect(defaultWallMountHeight('saat', 0.3, 2.7)).toBe(FALLBACK_WALL_MOUNT_BOTTOM);
    expect(defaultWallMountHeight(undefined, 0.3, 2.7)).toBe(FALLBACK_WALL_MOUNT_BOTTOM);
  });

  it('clamps to [0, ceiling − height] (klima under a low ceiling too)', () => {
    expect(defaultWallMountHeight('klima', 0.3, 2.3)).toBeCloseTo(2.0);
    expect(defaultWallMountHeight('televizyon', 3, 2.7)).toBe(0);
    expect(defaultWallMountHeight('tablo', 0.2, 1.5)).toBeCloseTo(1.3);
  });

  it('keeps a detector’s top 10 cm below the ceiling', () => {
    expect(defaultWallMountHeight('guvenlik-dedektor', 0.1, 2.7)).toBeCloseTo(2.5);
    expect(defaultWallMountHeight('guvenlik-dedektor', 0.1, 0.15)).toBe(0);
  });
});

describe('CV2-16a PANEL and LINEAR on the ceiling', () => {
  it('are flush: no height handle on the ceiling; a wall-mounted one keeps its height', () => {
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'PANEL' })).toBe(false);
    expect(isHeightAdjustable({ anchor: 'CEILING', fixtureType: 'LINEAR' })).toBe(false);
    expect(isHeightAdjustable({ anchor: 'WALL', fixtureType: 'LINEAR', categorySlug: 'lineer-armatur' })).toBe(true);
  });
  it('never recess into the slab (maxRecess stays SPOT only)', () => {
    const body = { width: 0.6, depth: 0.6, height: 0.04 };
    expect(maxRecess({ ...body, anchor: 'CEILING', fixtureType: 'PANEL' })).toBe(0);
    expect(maxRecess({ ...body, anchor: 'CEILING', fixtureType: 'LINEAR' })).toBe(0);
  });
});
