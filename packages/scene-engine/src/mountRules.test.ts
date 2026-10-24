import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  defaultWallMountHeight,
  DEFAULT_WALL_MOUNT,
  FALLBACK_WALL_MOUNT_BOTTOM,
  isHeightAdjustable,
  pinFixedItems,
  pinnedHeight,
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

  it('returns the same scene when nothing moves', () => {
    const scene = { items: [item('WALL', 0.3)] } as unknown as SceneDocument;
    expect(pinFixedItems(room, scene, { curtain })).toBe(scene);
    const pulled = { items: [item('WALL', 0.1)] } as unknown as SceneDocument;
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
