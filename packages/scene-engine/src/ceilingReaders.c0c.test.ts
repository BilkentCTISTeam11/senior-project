import { describe, expect, it } from 'vitest';
import { type CurtainRail, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { captureChecks } from './captureChecks';
import { type CeilingMemberLike, minCeilingOverFootprint } from './ceilingSurface';
import { railLocalCeiling } from './curtainRails';
import { footprintCorners } from './geometry';
import { applyRunPoses } from './runs/layout';
import { CATALOG, lineDims, lineMember as m, partsOf, partsOfRun } from './runs/parts.testkit';
import { dims as runDims, faced, member, rectRoom, run, sceneOf, templates } from './runs/runs.testkit';
import { wallsOf } from './polygon';
import { livingPairRetarget } from './layout/livingPair';
import { solveLayout } from './layout/solve';
import { layoutCandidates } from './layout/candidates';
import { effectiveRelations } from './layout/effective';
import { LayoutRelationsSchema } from './layout/relations';
import { defaultWallMountHeight } from './mountRules';
import { defaultSpotY, DEFAULT_SPOT_DIMS } from './defaultSpots';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { type ProductDims } from './validation';

// CV2-23 C0c: the engine readers read the one ceiling surface. `RoomDocument` has no `ceilingMembers` yet (C6a), so a
// member is a hand-built object on a cast room, as in ceilingMembers.test.ts.
const withMembers = <R extends object>(room: R, members: readonly CeilingMemberLike[]) =>
  ({ ...room, ceilingMembers: members }) as R & { ceilingMembers: readonly CeilingMemberLike[] };
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

describe('runs/layout: run tops are the line minimum of per-member footprint minimums', () => {
  const T = templates();
  const units = (room: RoomDocument) =>
    faced(room, sceneOf([member('u1', 'w', 0, 'wall'), member('u2', 'w', 0.6, 'wall', { size: { height: 0.9 } })], [run('w', 'w0', { kind: 'WALL' })]));
  const top = (room: RoomDocument) => {
    const out = applyRunPoses(room, units(room), runDims, T);
    return r4(out.items.find((i) => i.id === 'u2')!.position.y + 0.9);
  };
  it('member-less rooms are unchanged: flat, and a dropped area over one unit (the legacy fixture)', () => {
    expect(top(rectRoom(4, 3))).toBeCloseTo(top(rectRoom(4, 3)));
    const low = rectRoom(4, 3, { ceilingAreas: [{ id: 'c', x: 0.7, z: 0, width: 0.3, depth: 0.5, elevation: 0.5 }] });
    expect(top(low)).toBe(2.2);
  });
  it('a thin member between the old sample points lowers the whole line', () => {
    const beam: CeilingMemberLike = { id: 'b', outline: box(0.4, 0, 0.44, 3), drop: 0.4 };
    expect(top(withMembers(rectRoom(4, 3), [beam]) as RoomDocument)).toBe(2.3);
  });
});

describe('runs/parts: cornice clip is the footprint minimum of the module box and of each return box', () => {
  const cornice = { height: 0.06, finish: 'white-matt' };
  const ys = (room: RoomDocument) => {
    const r = partsOf(room, faced(room, sceneOf([m('u', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL', cornice })])), CATALOG, lineDims);
    return partsOfRun(r, 'w', 'CORNICE').map((p) => [r4(p.y[0]), r4(p.y[1])]);
  };
  it('member-less rooms: the existing results are unchanged (flat, and lowered against the wall only)', () => {
    expect(ys(rectRoom(4, 3))).toEqual([[2.17, 2.23]]);
    const low = rectRoom(4, 3, { ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 4, depth: 0.2, elevation: 0.5 }] });
    expect(ys(low)).toEqual([[2.17, 2.2]]);
  });
  it('a narrow beam over the module (not at a sample point) lowers the cornice', () => {
    const room = rectRoom(4, 3);
    const flat = ys(room);
    // A 4 cm strip inside the module box, between the old sample points (x 0, 0.3, 0.6).
    const strip: CeilingMemberLike = { id: 'b', outline: box(0.4, 0, 0.44, 3), drop: 0.5 };
    const lowered = ys(withMembers(room, [strip]) as RoomDocument);
    expect(lowered[0]![1]).toBeLessThan(flat[0]![1]!);
    expect(lowered[0]![1]).toBeCloseTo(2.2);
  });
});

describe('curtainRails: member outline edge crossings are sampled', () => {
  const room: RoomDocument = {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
    floorPolygon: box(0, 0, 4, 3), ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  } as RoomDocument;
  const rail: Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'> = { wallIndex: 0, offset: 0.5, length: 3 };
  it('unchanged without members', () => {
    expect(railLocalCeiling(rail, room)).toBe(2.7);
  });
  it('a thin member between the ends and the midpoint lowers the rail line', () => {
    const wall = wallsOf(room.floorPolygon)[0]!;
    expect(wall.dir[0]).toBeGreaterThan(0);
    // x 0.9..0.95 is nowhere near 0.5 / 2.0 / 3.5, so only its edge crossings find it; it spans the standoff line.
    const thin: CeilingMemberLike = { id: 'b', outline: box(0.9, 0, 0.95, 3), drop: 0.3 };
    expect(railLocalCeiling(rail, withMembers(room, [thin]))).toBeCloseTo(2.4);
  });
});

describe('captureChecks: captured objects use the footprint minimum', () => {
  const base = () =>
    RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: box(0, 0, 5, 5), ceilingHeight: 3 });
  const object = (x: number, y: number, height: number, extra = {}) => ({
    id: 'obj', category: 'storage.wardrobe', position: { x, y, z: 2 }, width: 1, depth: 1, height, rotationY: 0, visible: true, userCorrected: false, ...extra,
  });
  const codes = (r: RoomDocument, o: ReturnType<typeof object>) => captureChecks({ ...r, capturedObjects: [o] } as RoomDocument).items.map((i) => i.code);
  it('member-less: centre-only and footprint answers agree for a wardrobe fully under the main ceiling', () => {
    const r = base();
    expect(codes(r, object(2, 0, 2.5))).toEqual([]);
    expect(minCeilingOverFootprint(r, footprintCorners({ cx: 2, cz: 2, width: 1, depth: 1, rotationY: 0 }))).toBe(3);
  });
  it('a wardrobe whose footprint reaches under a dropped area is now caught (its centre is outside the area)', () => {
    const r = { ...base(), ceilingAreas: [{ id: 'a', x: 2.3, z: 0, width: 2, depth: 5, elevation: 0.8 }] } as RoomDocument;
    // centre x = 2 is outside the area (x >= 2.3) but the footprint x 1.5..2.5 is not.
    expect(codes(r, object(2, 0, 2.5))).toContain('OBJECT_OUTSIDE');
  });
  it('a test-only member over the footprint is seen', () => {
    const r = withMembers(base(), [{ id: 'b', outline: box(2.2, 0, 2.4, 5), drop: 0.8 }]) as RoomDocument;
    expect(codes(r, object(2, 0, 2.5))).toContain('OBJECT_OUTSIDE');
  });
});

describe('layout candidates: a ceiling item hangs from the lowest ceiling over its footprint', () => {
  const room = (extra: object = {}) =>
    RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: box(0, 0, 4, 4), ceilingHeight: 2.8, ...extra });
  const pendant: ProductDims = { productId: 'p', width: 0.6, depth: 0.6, height: 0.3, anchorType: 'CEILING' } as ProductDims;
  const solve = (r: RoomDocument) =>
    solveLayout({
      room: r,
      scene: emptyScene('room'),
      products: new Map([['p', pendant]]),
      fixtures: new Map(),
      requests: [{ itemId: 'p', productId: 'p', variantId: null, assetVersion: 1, anchor: 'CEILING' }],
      relations: { items: [{ item: 'p' }] },
    });
  const check = (r: RoomDocument) => {
    const placed = solve(r).placed.find((i) => i.id === 'p');
    expect(placed).toBeDefined();
    const fp = footprintCorners({ cx: placed!.position.x, cz: placed!.position.z, width: 0.6, depth: 0.6, rotationY: placed!.rotationY });
    expect(placed!.position.y + 0.3).toBeCloseTo(minCeilingOverFootprint(r, fp), 9);
    return placed!;
  };
  it('member-less rooms: y + height is the footprint minimum (flat room = ceiling height)', () => {
    expect(check(room()).position.y).toBeCloseTo(2.5);
  });
  it('a member footprint the centre point misses: a strip beside the centre still lowers the pendant (fails on the point read)', () => {
    // 1 x 1 m room, 0.6 m pendant: every valid centre has its footprint over x 0.42..0.46, but no centre sits on it.
    const tiny = withMembers(RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: box(0, 0, 1, 1), ceilingHeight: 2.8 }), [
      { id: 'b', outline: box(0.42, 0, 0.46, 1), drop: 0.5 },
    ]) as RoomDocument;
    const placed = check(tiny);
    expect(placed.position.y + 0.3).toBeCloseTo(2.3, 9);
  });
  it('a dropped area the footprint reaches but the centre does not', () => {
    const r = room({ floorPolygon: box(0, 0, 1, 1), ceilingAreas: [{ id: 'a', x: 0.42, z: 0, width: 0.04, depth: 1, elevation: 0.5 }] });
    expect(check(r).position.y + 0.3).toBeCloseTo(2.3, 9);
  });
});

describe('layout candidates: the wall-mount default height reads the footprint at the wall point', () => {
  const art: ProductDims = { productId: 'art', categorySlug: 'tablo', width: 3.5, depth: 0.05, height: 0.6, anchorType: 'WALL' } as ProductDims;
  it('a member crossing the wall footprint away from its centre lowers the default bottom', () => {
    const r = withMembers(RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: box(0, 0, 4.5, 4.5), ceilingHeight: 2.8 }), [
      { id: 'b', outline: box(4.2, 1.8, 4.5, 1.9), drop: 1.2 },
    ]) as RoomDocument;
    // The solver later re-pins every candidate's y, so the candidate generator is read directly.
    const input = {
      room: r,
      scene: emptyScene('room'),
      products: new Map([['art', art]]),
      fixtures: new Map(),
      requests: [{ itemId: 'art', productId: 'art', variantId: null, assetVersion: 1, anchor: 'WALL' as const }],
      relations: { items: [{ item: 'art', against: { wallIndex: 1 } }] },
    };
    const relations = LayoutRelationsSchema.parse(input.relations);
    const relation = effectiveRelations(input, relations).get('art')!;
    const ys = new Set<number>();
    for (const c of layoutCandidates(input, input.scene, input.requests[0]!, relation, relations)) {
      const p = c.item.position;
      const fp = footprintCorners({ cx: p.x, cz: p.z, width: 3.5, depth: 0.05, rotationY: c.item.rotationY });
      ys.add(Math.round(Math.min(defaultWallMountHeight('tablo', 0.6, minCeilingOverFootprint(r, fp)), 99) * 1e6) / 1e6);
      expect(p.y).toBeCloseTo(defaultWallMountHeight('tablo', 0.6, minCeilingOverFootprint(r, fp)), 9);
    }
    // Every candidate's footprint spans z 1.8..1.9 (the room is 4.5 m, the tablo 3.5 m), so each hangs at 1.0 (1.2 on the point read).
    expect([...ys]).toEqual([1]);
  });
});

describe('livingPair: wall-mounted request height reads the footprint inset from the wall middle', () => {
  const roomOf = (members: readonly CeilingMemberLike[]) =>
    withMembers(RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, floorPolygon: box(0, 0, 4.5, 4.5) }), members) as RoomDocument;
  const art: ProductDims = { productId: 'art', categorySlug: 'tablo', width: 3.5, depth: 0.05, height: 0.6, anchorType: 'WALL' } as ProductDims;
  const sofa = { productId: 'sofa', categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR' } as ProductDims;
  const tv = { productId: 'tv', categorySlug: 'tv-unitesi', width: 1.6, depth: 0.45, height: 1.1, anchorType: 'FLOOR' } as ProductDims;
  const req = (id: string, anchor: 'FLOOR' | 'WALL' = 'FLOOR') => ({ itemId: id, productId: id, variantId: null, assetVersion: 1, anchor });
  const option = (room: RoomDocument) =>
    livingPairRetarget({
      room,
      scene: emptyScene('p'),
      products: new Map([sofa, tv, art].map((p) => [p.productId, p])),
      requests: [req('sofa'), req('tv'), req('art', 'WALL')],
      relations: { items: [{ item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' }, { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' }, { item: 'art', against: { wallIndex: 1 } }], zones: [] },
    } as never).changes[0]!.option;
  it('member-less: the tablo (bottom 1.2) is above the 1.1 m unit, so the unit moves to the wall across (a)', () => {
    expect(option(roomOf([]))).toBe('a');
  });
  it('a member over the tablo footprint but not the wall middle drops its default bottom below the unit: the free length is gone', () => {
    // Wall 1 (x = 4.5): members at z 1.8..1.9 are 0.35 m from the middle (z 2.25); 1.2 m drop leaves 1.6 m: bottom 1.0 < 1.1.
    expect(option(roomOf([{ id: 'b', outline: box(4.2, 1.8, 4.5, 1.9), drop: 1.2 }]))).not.toBe('a');
  });
});

describe('defaultSpots: the spot hangs from the lowest ceiling over its footprint', () => {
  const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: box(0, 0, 5, 4), ceilingHeight: 2.7 });
  const h = DEFAULT_SPOT_DIMS.height;
  it('member-less flat room: ceiling height minus the spot height', () => {
    expect(defaultSpotY(room, 2, 2)).toBeCloseTo(2.7 - h, 9);
  });
  it('a dropped area the 0.1 m footprint reaches but the centre does not', () => {
    const r = { ...room, ceilingAreas: [{ id: 'a', x: 1, z: 0, width: 2, depth: 4, elevation: 0.4 }] } as RoomDocument;
    expect(defaultSpotY(r, 0.97, 2)).toBeCloseTo(2.3 - h, 9);
    expect(defaultSpotY(r, 0.8, 2)).toBeCloseTo(2.7 - h, 9);
  });
  it('a test-only member', () => {
    const r = withMembers(room, [{ id: 'b', outline: box(2.4, 0, 2.6, 4), drop: 0.3 }]) as RoomDocument;
    expect(defaultSpotY(r, 2.37, 2)).toBeCloseTo(2.4 - h, 9);
  });
});
