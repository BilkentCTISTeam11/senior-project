import { describe, expect, it } from 'vitest';
import { facadeBody, facadeEtag, facadeRoomOf, homeDoorAnswersOf, FACADE_VIEW_FORBIDDEN_KEYS, type FacadeRoomRow } from './buildings.facade';
import { massingEtag } from './buildings.rules';

const row = (over: Partial<FacadeRoomRow> = {}): FacadeRoomRow => ({
  id: 's1', homeLevelId: 'hl1', kind: 'ROOM', roomType: 'BEDROOM', x: 1.00049, z: 2.0006, rotationY: 0.12345678, elevation: 0, ceilingHeight: 2.6004,
  floorPolygon: [[0, 0], [4.00049, 0], [4, 3], [0, 3]],
  openings: [
    { id: 'o1', wallIndex: 1, type: 'WINDOW', kind: 'WINDOW', width: 1.20049, height: 1.3, sillHeight: 0.9, offset: 0.55 },
    { id: 'o2', wallIndex: 9, type: 'WALLISH', kind: null, width: 1, height: 1, sillHeight: 0, offset: 0 },
    { id: 'o3', wallIndex: 0, type: 'DOOR', width: 'wide', height: 2, sillHeight: 0, offset: 0 },
  ],
  ...over,
});

describe('facadeRoomOf', () => {
  it('rounds to a millimetre, keeps only OUTDOOR as a room type, drops malformed openings and carries no other key', () => {
    const room = facadeRoomOf(row())!;
    expect(room).toMatchObject({ x: 1, z: 2.001, rotationY: 0.123457, ceilingHeight: 2.6, roomType: null });
    expect(room.floorPolygon[1]).toEqual([4, 0]);
    expect(room.openings).toEqual([{ id: 'o1', wallIndex: 1, type: 'WINDOW', kind: 'WINDOW', width: 1.2, height: 1.3, sillHeight: 0.9, offset: 0.55 }]);
    expect(Object.keys(room).sort()).toEqual(['ceilingHeight', 'elevation', 'floorPolygon', 'homeLevelId', 'id', 'kind', 'openings', 'roomType', 'rotationY', 'x', 'z']);
    expect(facadeRoomOf(row({ roomType: 'OUTDOOR' }))!.roomType).toBe('OUTDOOR');
  });

  it('P3-2m: a terrace is an OUTDOOR room of the building, a garden is left out (it would read as a balcony)', () => {
    expect(facadeRoomOf(row({ roomType: 'TERRACE' }))!.roomType).toBe('OUTDOOR');
    expect(facadeRoomOf(row({ roomType: 'GARDEN' }))).toBeNull();
    expect(facadeRoomOf(row({ roomType: 'ENTRANCE' }))!.roomType).toBeNull();
  });

  it('leaves out a room without a usable polygon or pose', () => {
    expect(facadeRoomOf(row({ floorPolygon: [[0, 0], [1, 1]] }))).toBeNull();
    expect(facadeRoomOf(row({ floorPolygon: 'x' }))).toBeNull();
    expect(facadeRoomOf(row({ ceilingHeight: Number.NaN }))).toBeNull();
  });
});

describe('homeDoorAnswersOf', () => {
  it('keeps valid answers only', () => {
    expect(homeDoorAnswersOf({ v: 1, doors: { a: 'BALCONY', b: 'NOPE' } })).toEqual({ a: 'BALCONY' });
    expect(homeDoorAnswersOf(null)).toBeUndefined();
    expect(homeDoorAnswersOf({ v: 1 })).toBeUndefined();
  });
});

describe('facadeBody', () => {
  const room = facadeRoomOf(row())!;
  const levels = [{ id: 'B1', kind: 'NORMAL', sortOrder: 1, elevation: 3 }, { id: 'B0', kind: 'GROUND', sortOrder: 0, elevation: 0 }];
  const homes = new Map([['h2', { levels: [{ id: 'hl1', elevation: 0.0004 }, { id: 'hl2', elevation: 3 }], rooms: [room] }]]);
  const units = [
    { homeId: 'h2', kind: 'APARTMENT', placement: { bx: 1.00049, bz: 2, bRotationY: 0.5 }, by: 3, mappings: [{ homeLevelId: 'hl1', buildingLevelId: 'B1' }], homeExterior: { v: 1, doors: { o1: 'EXTERIOR_DOOR' } } },
  ];

  it('sorts levels, maps home levels (unmapped = null), carries the home door answers and holds no forbidden key', () => {
    const body = facadeBody(levels, units, homes);
    expect(body.levels.map((l) => l.id)).toEqual(['B0', 'B1']);
    expect(body.units[0]!.homeLevels).toEqual([{ id: 'hl1', elevation: 0, buildingLevelId: 'B1' }, { id: 'hl2', elevation: 3, buildingLevelId: null }]);
    expect(body.units[0]!.placement).toEqual({ bx: 1, bz: 2, bRotationY: 0.5 });
    expect(body.units[0]!.homeDoorAnswers).toEqual({ o1: 'EXTERIOR_DOOR' });
    const json = JSON.stringify(body);
    for (const key of FACADE_VIEW_FORBIDDEN_KEYS) expect(json).not.toContain(`"${key}"`);
  });
});

describe('facadeEtag', () => {
  const levels = [{ id: 'B0', kind: 'GROUND', sortOrder: 0, elevation: 0 }];
  const unit = { homeId: 'h', homeUpdatedAt: new Date(1000), unitUpdatedAt: new Date(2000), mappings: [{ homeLevelId: 'a', buildingLevelId: 'B0' }] };

  it('is stable, moves with a level kind, a home version, the unit row and a mapping, and never equals the massing tag', () => {
    const base = facadeEtag(levels, [unit]);
    expect(facadeEtag(levels, [unit])).toBe(base);
    expect(base).toMatch(/^"[0-9a-f]{32}"$/);
    expect(facadeEtag([{ ...levels[0]!, kind: 'BASEMENT' }], [unit])).not.toBe(base);
    expect(facadeEtag(levels, [{ ...unit, homeUpdatedAt: new Date(1001) }])).not.toBe(base);
    expect(facadeEtag(levels, [{ ...unit, unitUpdatedAt: new Date(2001) }])).not.toBe(base);
    expect(facadeEtag(levels, [{ ...unit, mappings: [] }])).not.toBe(base);
    expect(massingEtag(levels, [unit])).not.toBe(base);
  });
});
