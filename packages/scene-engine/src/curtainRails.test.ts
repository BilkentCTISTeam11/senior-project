import { describe, expect, it } from 'vitest';
import { type CurtainRail, emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  CURTAIN_RAIL_STANDOFF,
  curtainOnRail,
  nearestRail,
  normaliseCurtainRails,
  railAt,
  railForWindow,
  railHeight,
  railLocalCeiling,
  railOverWindow,
  railsOverlap,
  ROD_DROP,
} from './curtainRails';
import { previousAnchorsOf } from './anchors';
import { pinFixedItems } from './mountRules';
import { WINDOW_SILL_INWARD_REACH } from './geometry';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

// 4 x 3 room; wall 0 runs along z = 0 from x = 0 to 4, facing +z.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const rail: CurtainRail = railForWindow(room.openings[0]!, wall, room, 'r');

describe('curtain rails (54-C)', () => {
  it('puts a rail over a window, a bit wider and above its head, under the ceiling', () => {
    expect(rail).toMatchObject({ wallIndex: 0, offset: 1.25, mount: 'WALL' });
    expect(rail.height).toBeCloseTo(2.25);
    expect(rail.length).toBeCloseTo(1.5);
    const tall = railForWindow({ ...room.openings[0]!, sillHeight: 1.4 }, wall, room, 't');
    expect(tall.height).toBeCloseTo(2.65);
  });

  it('finds the rail a curtain hangs from, and the nearest one to snap to', () => {
    expect(railAt([rail], 0, 2)).toBe(rail);
    expect(railAt([rail], 0, 3.5)).toBeNull();
    expect(railAt([rail], 1, 2)).toBeNull();
    expect(nearestRail([rail], 0, 3.5)).toBe(rail);
    expect(nearestRail([rail], 2, 1)).toBeNull();
  });

  it('hangs a curtain in front of the frame and sill, its top at the rod, kept on the rail', () => {
    const p = curtainOnRail(rail, wall, 9, 2.1);
    expect(p.along).toBeCloseTo(2.75);
    expect(p.y).toBeCloseTo(0.15);
    expect(p.z).toBeCloseTo(CURTAIN_RAIL_STANDOFF);
    // The curtain's back (10 cm deep) clears the sill.
    expect(p.z - 0.05).toBeGreaterThan(WINDOW_SILL_INWARD_REACH);
  });

  it('blocks a curtain that is not on a rail', () => {
    const products = new Map<string, ProductDims>([
      ['curtain', { productId: 'curtain', width: 1.4, depth: 0.1, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
    ]);
    const scene = (rails: CurtainRail[]): SceneDocument => ({
      ...emptyScene('room'),
      curtainRails: rails,
      items: [
        { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2, y: 0.15, z: CURTAIN_RAIL_STANDOFF }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
      ],
    });
    const codes = (rails: CurtainRail[]) =>
      validateScene(room, scene(rails), products, { skipWalkway: true }).issues.map((i) => i.code);
    expect(codes([])).toContain('CURTAIN_NOT_ON_RAIL');
    expect(codes([rail])).not.toContain('CURTAIN_NOT_ON_RAIL');
    // 57-D: hung on the rod line (the rail standoff), it is not "detached from its wall"; off a rail it is.
    expect(codes([rail])).not.toContain('WALL_ITEM_DETACHED');
    expect(codes([])).toContain('WALL_ITEM_DETACHED');
    // 57-D: a ceiling korniş carries it just as well.
    expect(codes([{ ...rail, mount: 'CEILING' }])).not.toContain('CURTAIN_NOT_ON_RAIL');
    // A curtain anywhere but on a wall (floor, ceiling, a surface) is never on a rail.
    for (const anchor of ['FLOOR', 'CEILING'] as const) {
      const off = scene([rail]);
      const moved = { ...off, items: off.items.map((i) => ({ ...i, anchor, position: { x: 2, y: anchor === 'FLOOR' ? 0 : 0.5, z: 1.5 } })) };
      const issues = validateScene(room, moved, products, { skipWalkway: true }).issues;
      expect(issues).toContainEqual(expect.objectContaining({ code: 'CURTAIN_NOT_ON_RAIL', severity: 'BLOCK' }));
    }
  });
});

describe('korniş and rail heights (57-D)', () => {
  const korniş: CurtainRail = { ...rail, id: 'k', mount: 'CEILING', height: 1 };

  it('hangs a ceiling korniş ROD_DROP under the ceiling, whatever height is stored', () => {
    expect(railHeight(korniş, room)).toBeCloseTo(2.7 - ROD_DROP);
    expect(railForWindow(room.openings[0]!, wall, room, 'c', 'CEILING').height).toBeCloseTo(2.66);
    // It follows the ceiling height.
    expect(railHeight(korniş, { ...room, ceilingHeight: 3 })).toBeCloseTo(3 - ROD_DROP);
  });

  it('reads an old rail without a mount as a wall rail at its stored height', () => {
    const { mount: _m, ...old } = rail;
    expect(railHeight({ ...old, height: 2.4 }, room)).toBeCloseTo(2.4);
  });

  it('clamps a wall rail between the window head and the ceiling; the ceiling wins', () => {
    expect(railHeight({ ...rail, height: 1.5 }, room)).toBeCloseTo(2.1); // window head 0.9 + 1.2
    expect(railHeight({ ...rail, height: 2.69 }, room)).toBeCloseTo(2.65);
    // No window under it: the minimum is 0.5 m.
    const bare = { ...rail, offset: 3.0, length: 0.8 };
    expect(railHeight({ ...bare, height: 0.2 }, room)).toBeCloseTo(0.5);
    expect(railHeight({ ...bare, height: 1.2 }, room)).toBeCloseTo(1.2);
    // A window taller than the ceiling allows: the ceiling still wins.
    const tall = { ...room, openings: [{ ...room.openings[0]!, height: 1.8 }] };
    expect(railHeight({ ...rail, height: 1 }, tall)).toBeCloseTo(2.65);
  });

  it('uses the lowest local ceiling along the rail: a dropped area it crosses', () => {
    // Area over x 2.5..3.5 near wall 0, 30 cm lower; the rail runs x 1.25..2.75 at z = standoff.
    const dropped: RoomDocument = { ...room, ceilingAreas: [{ id: 'a', x: 2.5, z: 0, width: 1, depth: 1, elevation: 0.3 }] };
    expect(railLocalCeiling(rail, dropped)).toBeCloseTo(2.4);
    expect(railHeight(korniş, dropped)).toBeCloseTo(2.4 - ROD_DROP);
    // Clear of the area, the full ceiling.
    const away: RoomDocument = { ...room, ceilingAreas: [{ id: 'a', x: 3, z: 0, width: 1, depth: 1, elevation: 0.3 }] };
    expect(railLocalCeiling(rail, away)).toBeCloseTo(2.7);
    // A narrow area the rail crosses between its samples (ends and midpoint) still counts.
    const narrow: RoomDocument = { ...room, ceilingAreas: [{ id: 'a', x: 1.6, z: 0, width: 0.1, depth: 1, elevation: 0.2 }] };
    expect(railLocalCeiling(rail, narrow)).toBeCloseTo(2.5);
  });

  it('uses the lowest local ceiling along the rail: the whole-room ceiling frame', () => {
    // A 40 cm frame border reaches past the 22 cm standoff: the rail is under the lowered border.
    const framed: RoomDocument = { ...room, ceilingFrame: { width: 0.4, elevation: 0.25 } };
    expect(railLocalCeiling(rail, framed)).toBeCloseTo(2.45);
    expect(railHeight(korniş, framed)).toBeCloseTo(2.45 - ROD_DROP);
    // A 10 cm border stops short of the rod line: the full ceiling.
    expect(railLocalCeiling(rail, { ...room, ceilingFrame: { width: 0.1, elevation: 0.25 } })).toBeCloseTo(2.7);
  });

  it('finds the one rail over a window', () => {
    expect(railOverWindow([rail], room.openings[0]!)).toBe(rail);
    expect(railOverWindow([{ ...rail, offset: 3, length: 0.5 }], room.openings[0]!)).toBeNull();
    expect(railOverWindow([{ ...rail, wallIndex: 1 }], room.openings[0]!)).toBeNull();
  });

  it('normalises stored heights and re-hangs curtains through pinFixedItems', () => {
    const scene: SceneDocument = {
      ...emptyScene('room'),
      curtainRails: [korniş],
      items: [
        { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: CURTAIN_RAIL_STANDOFF }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
      ],
    };
    const normal = normaliseCurtainRails(room, scene);
    expect(normal.curtainRails![0]!.height).toBeCloseTo(2.66);
    expect(normaliseCurtainRails(room, normal)).toBe(normal);
    const curtain = { width: 1.4, depth: 0.1, height: 2.1, fixtureType: 'NONE', categorySlug: 'perde' };
    const pinned = pinFixedItems(room, scene, { curtain });
    expect(pinned.curtainRails![0]!.height).toBeCloseTo(2.66);
    expect(pinned.items[0]!.position.y).toBeCloseTo(0.56);
    // A curtain longer than the rod is high stands on the floor (never scaled).
    const long = pinFixedItems(room, scene, { curtain: { ...curtain, height: 3 } });
    expect(long.items[0]!.position.y).toBe(0);
    // A ceiling change carries the korniş and its curtain.
    const lower = pinFixedItems({ ...room, ceilingHeight: 2.5 }, pinned, { curtain });
    expect(lower.curtainRails![0]!.height).toBeCloseTo(2.46);
    expect(lower.items[0]!.position.y).toBeCloseTo(0.36);
  });

  it('hangs a curtain at a given rod height', () => {
    expect(curtainOnRail(rail, wall, 2, 2.1, 2.66).y).toBeCloseTo(0.56);
  });
});

describe('57-D review fixes', () => {
  const curtainDims = new Map<string, ProductDims>([
    ['curtain', { productId: 'curtain', width: 1.4, depth: 0.1, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
  ]);
  const floorCurtain: SceneDocument = {
    ...emptyScene('room'),
    curtainRails: [rail],
    items: [
      { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
    ],
  };
  const notOnRail = (scene: SceneDocument, previous?: SceneDocument) =>
    validateScene(room, scene, curtainDims, {
      skipWalkway: true,
      ...(previous ? { previousAnchors: previousAnchorsOf(previous) } : {}),
    }).issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL');

  it('keeps an unchanged legacy floor curtain saveable: a WARNING asking to move or delete it', () => {
    const issues = notOnRail(floorCurtain, floorCurtain);
    expect(issues).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: ['c'], details: { reason: 'legacy-anchor' } }),
    ]);
    expect(issues[0]!.message).toMatch(/korniş.*rail.*delete it/);
  });

  it('still blocks a new or changed non-wall curtain', () => {
    // New: no stored design (or the id was not in it).
    expect(notOnRail(floorCurtain)).toEqual([expect.objectContaining({ severity: 'BLOCK' })]);
    expect(notOnRail(floorCurtain, { ...floorCurtain, items: [] })).toEqual([expect.objectContaining({ severity: 'BLOCK' })]);
    // Changed: stored on the wall (or another product), now on the floor.
    const wasOnWall = { ...floorCurtain, items: floorCurtain.items.map((i) => ({ ...i, anchor: 'WALL' as const, wallIndex: 0 })) };
    expect(notOnRail(floorCurtain, wasOnWall)).toEqual([expect.objectContaining({ severity: 'BLOCK' })]);
    const otherProduct = { ...floorCurtain, items: floorCurtain.items.map((i) => ({ ...i, productId: 'other' })) };
    expect(notOnRail(floorCurtain, otherProduct)).toEqual([expect.objectContaining({ severity: 'BLOCK' })]);
  });

  it('keeps the whole curtain on its rail', () => {
    // Rail 1.25..2.75 (1.5 m); a 1.4 m curtain is centred within [1.95, 2.05].
    expect(curtainOnRail(rail, wall, 1.3, 2.1, 2.25, 1.4).along).toBeCloseTo(1.95);
    expect(curtainOnRail(rail, wall, 2.7, 2.1, 2.25, 1.4).along).toBeCloseTo(2.05);
    expect(curtainOnRail(rail, wall, 2, 2.1, 2.25, 1.4).along).toBeCloseTo(2);
    // A narrow curtain moves freely within its own half-width of the ends.
    expect(curtainOnRail(rail, wall, 1.3, 2.1, 2.25, 0.4).along).toBeCloseTo(1.45);
    // A rail shorter than the curtain: centred on the rail.
    expect(curtainOnRail(rail, wall, 1.3, 2.1, 2.25, 2).along).toBeCloseTo(2);
    expect(curtainOnRail(rail, wall, 2.7, 2.1, 2.25, 2).along).toBeCloseTo(2);
  });

  it('trims a new rail short of a neighbouring window rail on the same wall', () => {
    // A second window 20 cm right of the first (1.4..2.6 → 2.8..3.6): its rail would start at 2.65.
    const second = { ...room.openings[0]!, id: 'w2', offset: 2.8, width: 0.8 };
    const next = railForWindow(second, wall, room, 'r2', 'WALL', [rail]);
    expect(next.offset).toBeCloseTo(2.75);
    expect(next.offset + next.length).toBeCloseTo(3.75);
    expect(railsOverlap(rail, next)).toBe(false);
    // The other way round: the left rail's overhang is trimmed at the right one.
    const left = railForWindow(room.openings[0]!, wall, room, 'r1', 'WALL', [next]);
    expect(left.offset + left.length).toBeCloseTo(2.75);
    // Rails on another wall are ignored.
    expect(railForWindow(second, wall, room, 'r3', 'WALL', [{ ...rail, wallIndex: 1 }]).offset).toBeCloseTo(2.65);
    expect(railsOverlap(rail, { ...rail, id: 'x', offset: 2.6 })).toBe(true);
    expect(railsOverlap(rail, { ...rail, id: 'x', offset: 2.6, wallIndex: 1 })).toBe(false);
  });
});
