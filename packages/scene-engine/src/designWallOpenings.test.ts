import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDocumentSchema,
  emptyScene,
  rectangularRoomPolygon,
  type CurtainRail,
  type DesignZone,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { addDesignWallOpening, removeDesignWallOpening, removeDesignWallOpeningsCreatedBy, withDesignedOpenings } from './designWallOpenings';
import { wallArea } from './surfaces';
import { designLayerIssues, snapDesignZones } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { openingOfRail, railForOpening, railOverOpening } from './curtainRails';
import { validateScene } from './validation';
import { renderDaylight } from './renderDaylight';

const ids = ['wa', 'wb', 'wc', 'wd'];
/** A 5 x 4 m room (wall 0 = 5 m along z=0, wall 1 = 4 m), wall ids wa..wd. */
const room = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  walls: ids.map((id) => ({ id })),
  ...over,
});
const scene = (zones?: unknown[], extra: Partial<SceneDocument> = {}): SceneDocument =>
  SceneDocumentSchema.parse({ ...emptyScene('r'), ...(zones ? { designZones: zones } : {}), ...extra });
let n = 0;
/** Unique across calls so a second add in one test never duplicates an id (the first call of a test gets zo0 after `reset`). */
const seq = () => () => `zo${n++}`;
beforeEach(() => {
  n = 0;
});
const add = (input: Partial<Parameters<typeof addDesignWallOpening>[2]> = {}, r = room(), s = scene(), opts: Parameters<typeof addDesignWallOpening>[3] = { newId: seq() }) =>
  addDesignWallOpening(r, s, { wallIndex: 0, along: 2.5, width: 1.2, type: 'WINDOW', ...input }, opts);
const ok = (r: ReturnType<typeof add>) => {
  if (!r.ok) throw new Error(`refused: ${r.issue.code}`);
  return r;
};
const code = (r: ReturnType<typeof add>) => (r.ok ? 'ok' : r.issue.code);

describe('addDesignWallOpening', () => {
  it('maps wallIndex to wallId, snaps and puts a dz: opening in the effective room', () => {
    const r = ok(add({ along: 2.504, width: 1.2 }));
    expect(r.openingId).toBe('dz:zo0');
    const zone = r.scene.designZones![0] as { wallId: string; along: number; kind: string };
    expect(zone).toMatchObject({ kind: 'WALL_OPENING', wallId: 'wa', along: 2.5 });
    expect(r.opening).toMatchObject({ id: 'dz:zo0', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' });
    expect(r.opening.offset).toBeCloseTo(1.9, 6);
    expect(r.room.openings.at(-1)).toBe(r.opening);
    expect(designOf(r.room).wallOpenings).toEqual([{ zoneId: 'zo0', openingId: 'dz:zo0', wallId: 'wa', wallIndex: 0 }]);
  });

  it('accepts a wallId and never touches the room or the input scene', () => {
    const base = room();
    const before = JSON.stringify(base);
    const s = scene();
    const r = ok(add({ wallIndex: undefined, wallId: 'wb', along: 2 }, base, s));
    expect(JSON.stringify(base)).toBe(before);
    expect(s.designZones).toBeUndefined();
    expect(r.opening.wallIndex).toBe(1);
  });

  it('balcony door defaults: sill 0, 2.1 m, and a GLAZED style entry', () => {
    const r = ok(add({ type: 'DOOR', width: 1.5, style: 'GLAZED' }));
    expect(r.opening).toMatchObject({ type: 'DOOR', sillHeight: 0, height: 2.1 });
    expect(r.scene.openings).toContainEqual({ openingId: r.openingId, style: 'GLAZED' });
  });

  it('clamps default heights under a low ceiling', () => {
    const r = ok(add({}, room({ ceilingHeight: 2.0 })));
    expect(r.opening.sillHeight).toBe(0.9);
    expect(r.opening.height).toBeCloseTo(1.1, 6);
    expect(code(add({ height: 1.5 }, room({ ceilingHeight: 2.0 })))).toBe('DESIGN_ZONE_GEOMETRY');
  });

  it('refuses without wall ids, with an unknown wall, a bad key and a shared wall', () => {
    expect(code(add({}, room({ walls: undefined })))).toBe('WALL_IDS_MISSING');
    expect(code(add({ wallIndex: 9 }))).toBe('WALL_NOT_FOUND');
    expect(code(add({ wallIndex: undefined, wallId: 'nope' }))).toBe('WALL_NOT_FOUND');
    expect(code(add({ wallId: 'wa' }))).toBe('WALL_NOT_FOUND');
    expect(code(add({}, room(), scene(), { newId: seq(), sharedWallIds: new Set(['wa']) }))).toBe('WALL_SHARED');
    expect(code(add({ wallIndex: 1 }, room(), scene(), { newId: seq(), sharedWallIds: new Set(['wa']) }))).toBe('ok');
  });

  it('refuses a span beyond the wall and a size out of range', () => {
    // The 1 cm snap keeps the centre on the wall (clamped inward); a width longer than the wall cannot be saved by it.
    expect(ok(add({ along: 4.9, width: 1.2 })).opening.offset).toBeCloseTo(3.8, 6);
    expect(code(add({ wallIndex: 1, along: 2, width: 4.5 }))).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(code(add({ width: 0.2 }))).toBe('DESIGN_ZONE_GEOMETRY');
  });

  it('refuses an overlap with a scanned opening and keeps touching ones', () => {
    const scanned = { id: 'o1', wallIndex: 0, type: 'WINDOW' as const, width: 1, height: 1.2, sillHeight: 0.9, offset: 2, swing: 'NONE' as const };
    const r = add({ along: 2.5 }, room({ openings: [scanned] }));
    expect(r.ok ? '' : r.issue).toMatchObject({ code: 'WALL_OPENING_OVERLAPS_OPENING', details: { otherId: 'o1' } });
    expect(code(add({ along: 3.6, width: 1.2 }, room({ openings: [scanned] })))).toBe('ok');
  });

  it('refuses an overlap with another designed opening', () => {
    const first = ok(add({ along: 2 }));
    const r = add({ along: 2.5 }, room(), first.scene, { newId: seq() });
    expect(r.ok ? '' : r.issue.code).toBe('WALL_OPENING_OVERLAPS_OPENING');
  });

  it('refuses over a designed niche, lining and joinery (5 cm margin), but not over finish-only paint', () => {
    const wallZone = (extra: object) => ({ id: 'wz', kind: 'WALL_ZONE', wallId: 'wa', from: 1.5, to: 3.5, ...extra });
    for (const extra of [{ niche: 0.05 }, { protrusion: 0.05 }]) {
      const r = add({ along: 2.5 }, room(), scene([wallZone(extra)]));
      expect(r.ok ? '' : r.issue).toMatchObject({ code: 'WALL_OPENING_OVER_SOLID', details: { otherZoneId: 'wz' } });
    }
    expect(code(add({ along: 2.5 }, room(), scene([wallZone({ finish: { key: 'wall/paint-white' } })])))).toBe('ok');
    const joinery = { id: 'j', kind: 'JOINERY', wallId: 'wa', from: 3.0, to: 4.0, depth: 0.4, height: 2.2, baseY: 0, type: 'wardrobe' };
    // opening spans 1.9..3.1; joinery starts at 3.0 -> overlap; one starting at 3.2 is inside the 5 cm margin? 3.1+0.05 = 3.15 < 3.2 -> fine
    expect(code(add({ along: 2.5 }, room(), scene([joinery])))).toBe('WALL_OPENING_OVER_SOLID');
    expect(code(add({ along: 2.5 }, room(), scene([{ ...joinery, from: 3.2, to: 4.2 }])))).toBe('ok');
    expect(code(add({ along: 2.5 }, room(), scene([{ ...joinery, from: 3.12, to: 4.2 }])))).toBe('WALL_OPENING_OVER_SOLID');
  });

  it('refuses when the 8 opening cap is reached', () => {
    let s = scene();
    for (let i = 0; i < 8; i++) {
      const wide = room({ floorPolygon: rectangularRoomPolygon(30, 4) });
      s = ok(add({ along: 1 + i * 2, width: 1 }, wide, s, { newId: () => `c${i}` })).scene;
    }
    expect(code(add({ along: 20, width: 1 }, room({ floorPolygon: rectangularRoomPolygon(30, 4) }), s, { newId: () => 'c9' }))).toBe('DESIGN_ZONES_OVER_CAP');
  });

  it('is stable: the same id and offset after a re-resolve with a fresh effectiveRoom', () => {
    const r = ok(add());
    const again = effectiveRoom(room(), { designZones: r.scene.designZones as DesignZone[] });
    expect(again.openings.find((o) => o.id === r.openingId)).toEqual(r.opening);
  });

  it('an effective room spread/copy does not merge the opening twice', () => {
    const r = ok(add());
    const copy = { ...r.room } as RoomDocument;
    expect(effectiveRoom(copy, { designZones: r.scene.designZones as DesignZone[] }).openings.filter((o) => o.id === r.openingId)).toHaveLength(1);
    expect(effectiveRoom(copy, undefined).openings.some((o) => o.id === r.openingId)).toBe(false);
  });

  it('accepts an effective room as `room` (reduced to its facts)', () => {
    const first = ok(add({ along: 1 }));
    const second = ok(add({ along: 3.5 }, first.room, first.scene, { newId: seq() }));
    expect(second.room.openings.filter((o) => o.id.startsWith('dz:'))).toHaveLength(2);
  });
});

describe('resolve pass', () => {
  const zone = (extra: object = {}) => ({ id: 'wo', kind: 'WALL_OPENING', wallId: 'wa', type: 'WINDOW', along: 2.5, width: 1.2, height: 1.2, sillHeight: 0.9, ...extra });
  // Stored garbage is not parsed (a parsed scene would refuse a negative width); the engine must never throw on it.
  const raw = (zones: unknown[]): SceneDocument => ({ ...emptyScene('r'), designZones: zones as DesignZone[] });
  const conflicts = (zones: unknown[], r = room()) => designOf(effectiveRoom(r, raw(zones))).conflicts.map((c) => [c.zoneId, c.code]);

  it('drops a zone whose wall vanished with ORPHAN, never blocking (WARNING when stored)', () => {
    const z = raw([zone({ wallId: 'gone' })]);
    const eff = effectiveRoom(room(), z);
    expect(designOf(eff).conflicts).toEqual([{ code: 'DESIGN_ZONE_ORPHAN', zoneId: 'wo', details: { wallId: 'gone' } }]);
    expect(eff.openings).toEqual([]);
    const issues = designLayerIssues(z.designZones as DesignZone[], designOf(eff), z.designZones as DesignZone[]);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['DESIGN_ZONE_ORPHAN', 'WARNING']]);
    expect(designLayerIssues(z.designZones as DesignZone[], designOf(eff)).map((i) => i.severity)).toEqual(['BLOCK']);
  });

  it('drops with OUTSIDE_ROOM when the wall got shorter, GEOMETRY when the ceiling got lower', () => {
    expect(conflicts([zone({ along: 4.9 })])).toEqual([['wo', 'DESIGN_ZONE_OUTSIDE_ROOM']]);
    expect(conflicts([zone()], room({ ceilingHeight: 2.0 }))).toEqual([['wo', 'DESIGN_ZONE_GEOMETRY']]);
  });

  it('a scanned opening added later wins (facts win) with the overlap code', () => {
    const scanned = { id: 'o1', wallIndex: 0, type: 'DOOR' as const, width: 1, height: 2.1, sillHeight: 0, offset: 2, swing: 'NONE' as const };
    expect(conflicts([zone()], room({ openings: [scanned] }))).toEqual([['wo', 'WALL_OPENING_OVERLAPS_OPENING']]);
  });

  it('solids win whatever the array order', () => {
    const niche = { id: 'wz', kind: 'WALL_ZONE', wallId: 'wa', from: 2, to: 3, niche: 0.05 };
    for (const list of [[zone(), niche], [niche, zone()]]) {
      const eff = effectiveRoom(room(), scene(list));
      expect(designOf(eff).conflicts.map((c) => c.code)).toEqual(['WALL_OPENING_OVER_SOLID']);
      expect(designOf(eff).wallZones.map((w) => w.zoneId)).toEqual(['wz']);
    }
  });

  it('a garbage stored zone is dropped, never thrown', () => {
    expect(conflicts([zone({ width: -1 }), zone({ id: 'b', sillHeight: 99 }), zone({ id: 'c', type: 'DOOR', width: 99 })])).toEqual([
      ['wo', 'DESIGN_ZONE_GEOMETRY'],
      ['b', 'DESIGN_ZONE_GEOMETRY'],
      ['c', 'DESIGN_ZONE_GEOMETRY'],
    ]);
  });

  it('an unfitting openingKind is ignored, a fitting one is kept', () => {
    const a = effectiveRoom(room(), scene([zone({ openingKind: 'SLIDING_DOOR' })]));
    expect(a.openings[0]).not.toHaveProperty('kind');
    const b = effectiveRoom(room(), scene([zone({ openingKind: 'FIXED_GLAZING' })]));
    expect(b.openings[0]).toMatchObject({ kind: 'FIXED_GLAZING' });
  });

  it('the opening is cut from a finish-only wall zone net area; a reserved productId is refused', () => {
    const paint = { id: 'p', kind: 'WALL_ZONE', wallId: 'wa', from: 0, to: 5, finish: { key: 'wall/paint-white' } };
    const eff = effectiveRoom(room(), scene([paint, zone()]));
    expect(designOf(eff).wallZones[0]!.area).toBeCloseTo(5 * 2.7 - 1.2 * 1.2, 6);
    const withProduct = scene([zone({ productId: '11111111-1111-4111-8111-111111111111' })]);
    const issues = designLayerIssues(withProduct.designZones as DesignZone[], designOf(effectiveRoom(room(), withProduct)));
    expect(issues.map((i) => [i.code, i.severity])).toContainEqual(['DESIGN_ZONE_PRODUCT_UNSUPPORTED', 'BLOCK']);
  });

  it('a translated room keeps the same effective offsets (wall-keyed kind)', () => {
    const shifted = room({ floorPolygon: rectangularRoomPolygon(5, 4).map(([x, z]) => [x + 3, z + 2] as [number, number]) });
    expect(effectiveRoom(shifted, scene([zone()])).openings[0]!.offset).toBe(effectiveRoom(room(), scene([zone()])).openings[0]!.offset);
  });

  it('layer-free rooms are returned as they are', () => {
    const r = room();
    expect(effectiveRoom(r, scene())).toBe(r);
  });

  it('snaps the along/width/height of a stored zone to 1 cm and keeps the centre on the wall', () => {
    const [snapped] = snapDesignZones([zone({ along: 4.9987, width: 1.2043 }) as unknown as DesignZone], room().floorPolygon, room().walls) as unknown as { along: number; width: number }[];
    expect(snapped!.width).toBe(1.2);
    expect(snapped!.along).toBe(4.4);
  });
});

describe('removeDesignWallOpening', () => {
  it('removes the zone and its finish, drops the empty layer key, keeps rails', () => {
    const r = ok(add({ style: 'GLAZED', type: 'DOOR', width: 1 }));
    const rail: CurtainRail = railForOpening(r.opening, { length: 5 }, r.room, 'r1');
    const withRail = { ...r.scene, curtainRails: [rail] };
    const out = removeDesignWallOpening(withRail, r.openingId);
    expect(out.designZones).toBeUndefined();
    expect(out.openings).toEqual([]);
    expect(out.curtainRails).toEqual([rail]);
  });
  it('is the same object when absent or not a dz: id', () => {
    const s = scene();
    expect(removeDesignWallOpening(s, 'dz:none')).toBe(s);
    expect(removeDesignWallOpening(s, 'o1')).toBe(s);
  });
  it('keeps the other zones', () => {
    const a = ok(add({ along: 1 }));
    const b = ok(add({ along: 3.5 }, room(), a.scene, { newId: seq() }));
    expect(removeDesignWallOpening(b.scene, 'dz:zo0').designZones?.map((z) => z.id)).toEqual([b.zoneId]);
  });
});

describe('removeDesignWallOpeningsCreatedBy', () => {
  const owned = () => ok(add({ createdByItemId: 'item1' }));
  it('removes the opening of a removed item', () => {
    const r = owned();
    expect(removeDesignWallOpeningsCreatedBy(room(), r.scene, new Set(['item1'])).designZones).toBeUndefined();
  });
  it('keeps it for another item, without a room, and with an empty set', () => {
    const r = owned();
    expect(removeDesignWallOpeningsCreatedBy(room(), r.scene, new Set(['other']))).toBe(r.scene);
    expect(removeDesignWallOpeningsCreatedBy(undefined, r.scene, new Set(['item1']))).toBe(r.scene);
    expect(removeDesignWallOpeningsCreatedBy(room(), r.scene, new Set())).toBe(r.scene);
  });
  it('keeps it while a rail still lies over it (a user-added rail keeps the opening)', () => {
    const r = owned();
    const rail = railForOpening(r.opening, { length: 5 }, r.room, 'user-rail');
    const s = { ...r.scene, curtainRails: [rail] };
    expect(removeDesignWallOpeningsCreatedBy(room(), s, new Set(['item1']))).toBe(s);
  });
  it('keeps it while an item is bound to it', () => {
    const r = owned();
    const item = { id: 'i2', productId: 'p', position: { x: 0, y: 0, z: 0 }, rotationY: 0, host: { kind: 'OPENING', openingId: r.openingId, place: 'BELOW' } } as unknown as PlacedItem;
    const s = { ...r.scene, items: [item] };
    expect(removeDesignWallOpeningsCreatedBy(room(), s, new Set(['item1']))).toBe(s);
  });
});

describe('rails, validation and daylight on the effective opening', () => {
  it('openingOfRail / railForOpening / railOverOpening work on the dz: opening', () => {
    const r = ok(add());
    const rail = railForOpening(r.opening, { length: 5 }, r.room, 'r1');
    expect(openingOfRail(rail, r.room.openings)?.id).toBe(r.openingId);
    expect(railOverOpening([rail], r.opening, r.room.openings)).toBe(rail);
    expect(rail.offset).toBeCloseTo(r.opening.offset - 0.15, 6);
  });

  it('validateScene sees the designed window: a curtain on its rail raises no CURTAIN_NOT_ON_WINDOW, without the window it does', () => {
    const r = ok(add());
    const wall = { length: 5 };
    const rail = railForOpening(r.opening, wall, r.room, 'r1');
    const curtain = { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2.5, y: rail.height - 2.5, z: 0.2 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' } as unknown as PlacedItem;
    const products = new Map([['curtain', { productId: 'curtain', width: 1.4, depth: 0.12, height: 2.5, anchorType: 'WALL', categorySlug: 'perde' } as never]]);
    const codes = (s: SceneDocument) => validateScene(room(), s, products, { skipWalkway: true }).issues.map((i) => i.code);
    const withRail = { ...r.scene, curtainRails: [rail], items: [curtain] };
    expect(codes(withRail)).not.toContain('CURTAIN_NOT_ON_WINDOW');
    const { designZones: _gone, ...bare } = withRail;
    expect(codes(bare as SceneDocument)).toContain('CURTAIN_NOT_ON_WINDOW');
  });

  it('renderDaylight lists the designed window as an OUTSIDE window', () => {
    const r = ok(add());
    const lit = (s: SceneDocument) => renderDaylight({ room: room(), scene: { ...s, lighting: { preset: 'DAYLIGHT', exterior: { azimuth: 180, elevation: 30, intensity: 1 } } as never } });
    const mine = lit(r.scene).openings.find((o) => o.id === r.openingId);
    expect(mine).toMatchObject({ exposure: 'OUTSIDE' });
    expect(lit(scene()).openings).toEqual([]);
  });
});

describe('review fixes (N2, N4, N6, hosted items, N10)', () => {
  const niche = (extra: object = {}) => ({ id: 'wz', kind: 'WALL_ZONE', wallId: 'wa', from: 2, to: 3, niche: 0.05, ...extra });

  it('N2: a NEW niche over a STORED designed window is a BLOCK naming both zones; an unchanged stored pair only warns', () => {
    const stored = ok(add()).scene;
    const next = { ...stored, designZones: [...stored.designZones!, niche()] } as SceneDocument;
    const eff = effectiveRoom(room(), next);
    const issues = designLayerIssues(next.designZones as DesignZone[], designOf(eff), stored.designZones as DesignZone[]);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['WALL_OPENING_OVER_SOLID', 'BLOCK']]);
    expect(issues[0]!.zoneIds).toEqual(['zo0', 'wz']);
    const warn = designLayerIssues(next.designZones as DesignZone[], designOf(eff), next.designZones as DesignZone[]);
    expect(warn.map((i) => i.severity)).toEqual(['WARNING']);
  });

  it('N4: the default height is clamped under a lowered ceiling area over the span, not only the room ceiling', () => {
    const dropped = room({ ceilingAreas: [{ id: 'ca', x: 1, z: 0, width: 3, depth: 1.5, elevation: 0.6 }] as never });
    expect(ok(add({}, dropped)).opening.height).toBeCloseTo(2.7 - 0.6 - 0.9, 6);
    expect(ok(add({}, room())).opening.height).toBe(1.2);
  });

  it('N6 and hosted items: no empty openings key appears; an item bound to the opening is unbound (no dangling dz: host)', () => {
    const r = ok(add());
    const { openings: _o, ...noFinishKey } = r.scene;
    const bare = noFinishKey as SceneDocument;
    expect(removeDesignWallOpening(bare, r.openingId)).not.toHaveProperty('openings');
    const item = { id: 'i2', productId: 'p', position: { x: 0, y: 0, z: 0 }, rotationY: 0, host: { kind: 'OPENING', openingId: r.openingId, place: 'BELOW' } } as unknown as PlacedItem;
    const out = removeDesignWallOpening({ ...r.scene, items: [item] }, r.openingId);
    expect(out.items[0]).not.toHaveProperty('host');
  });

  it('withDesignedOpenings: the same room object for a layer without a wall opening, the dz: openings otherwise', () => {
    const r0 = room();
    const floor = scene([{ id: 'f', kind: 'FLOOR_ZONE', polygon: [[1, 1], [2, 1], [2, 2], [1, 2]], finish: { key: 'floor/oak-light' } }]);
    expect(withDesignedOpenings(r0, effectiveRoom(r0, floor))).toBe(r0);
    const w = ok(add());
    expect(withDesignedOpenings(r0, w.room).openings.map((o) => o.id)).toEqual(['dz:zo0']);
  });

  it('N10 cost: a designed window is subtracted from the wall paint area like a scanned one', () => {
    const w = ok(add());
    expect(wallArea(w.room, 0)).toBeCloseTo(5 * 2.7 - 1.2 * 1.2, 6);
    expect(wallArea(room(), 0)).toBeCloseTo(5 * 2.7, 6);
  });

  it('N10 room edit after the zone was stored: the zone drops with ORPHAN as a WARNING, rail and curtain only warn, nothing blocks', () => {
    const r = ok(add());
    const rail = railForOpening(r.opening, { length: 5 }, r.room, 'r1');
    const curtain = { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2.5, y: rail.height - 2.5, z: 0.2 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' } as unknown as PlacedItem;
    const stored = { ...r.scene, curtainRails: [rail], items: [curtain] };
    const edited = room({ walls: ['xa', 'wb', 'wc', 'wd'].map((id) => ({ id })) }); // wall 'wa' is gone
    const eff = effectiveRoom(edited, stored);
    expect(designOf(eff).conflicts.map((c) => c.code)).toEqual(['DESIGN_ZONE_ORPHAN']);
    const layer = designLayerIssues(stored.designZones as DesignZone[], designOf(eff), stored.designZones as DesignZone[]);
    expect(layer.map((i) => i.severity)).toEqual(['WARNING']);
    const products = new Map([['curtain', { productId: 'curtain', width: 1.4, depth: 0.12, height: 2.5, anchorType: 'WALL', categorySlug: 'perde' } as never]]);
    const result = validateScene(edited, stored, products, { skipWalkway: true, previousDesignZones: stored.designZones as DesignZone[] });
    // the curtain's own height is fixture noise; the design and rail rules must not block
    expect(result.issues.filter((i) => i.severity === 'BLOCK' && (i.code.startsWith('DESIGN_') || i.code.startsWith('CURTAIN_') || i.code.startsWith('WALL_OPENING')))).toEqual([]);
    expect(result.issues.map((i) => i.code)).toContain('CURTAIN_NOT_ON_WINDOW');
  });
});
