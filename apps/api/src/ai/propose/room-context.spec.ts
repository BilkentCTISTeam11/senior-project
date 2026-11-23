import { RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { RoomHomeContext } from '../../homes/homes.service';
import { layoutContextOf } from './pipeline';
import { buildLayoutContext } from './room-context';

/** 4 x 3 dining room; wall 0 runs along +x at z = 0 (inward normal +z), wall 1 along +z at x = 4 (inward normal -x). */
const room = (over: Partial<RoomDocument> = {}): RoomDocument => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
  openings: [
    { id: 'door-kitchen', type: 'DOOR', wallIndex: 0, offset: 1, width: 0.9, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'door-hall', type: 'DOOR', wallIndex: 3, offset: 0.5, width: 0.9, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'balcony', type: 'DOOR', wallIndex: 1, offset: 1, width: 1.2, height: 2.1, sillHeight: 0, swing: 'NONE' },
    { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 1, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...over,
});

type Conn = RoomHomeContext['connections'][number];
const conn = (over: Partial<Conn>): Conn => ({ kind: 'DOOR', ourOpeningId: null, otherRoomType: null, outside: false, stale: false, ...over });
const home = (connections: Conn[], roomType: RoomHomeContext['roomType'] = 'DINING'): RoomHomeContext => ({ roomType, spaceId: 's1', connections });

describe('buildLayoutContext (AI-31 section 3)', () => {
  const fixtureHome = home([
    conn({ ourOpeningId: 'door-kitchen', otherRoomType: 'KITCHEN' }),
    conn({ ourOpeningId: 'door-hall', otherRoomType: 'HALLWAY', kind: 'OPENING' }),
    conn({ ourOpeningId: 'balcony', outside: true }),
  ]);

  it('fixture home: dining to kitchen door, to hallway, and balcony to outside; openings sorted by id', () => {
    const ctx = buildLayoutContext(room(), fixtureHome);
    expect(ctx.roomType).toBe('DINING');
    expect(ctx.openings).toEqual([
      { id: 'balcony', leadsTo: 'outside' },
      { id: 'door-hall', leadsTo: 'room', roomType: 'HALLWAY' },
      { id: 'door-kitchen', leadsTo: 'room', roomType: 'KITCHEN' },
      { id: 'window', leadsTo: 'unknown' },
    ]);
  });

  it('the kitchen door is a serving source 0.3 m into the room from the opening centre (wall 0: x = 1 + 0.45, z = 0 + 0.3)', () => {
    const ctx = buildLayoutContext(room(), fixtureHome);
    expect(ctx.servingSources).toHaveLength(1);
    const s = ctx.servingSources[0]!;
    expect(s).toMatchObject({ kind: 'kitchenDoor', openingId: 'door-kitchen' });
    expect(s.point[0]).toBeCloseTo(1.45, 9);
    expect(s.point[1]).toBeCloseTo(0.3, 9);
  });

  it('the inset follows the wall: a kitchen door on wall 1 (x = 4, inward -x) sits at x = 3.7', () => {
    const ctx = buildLayoutContext(room(), home([conn({ ourOpeningId: 'balcony', otherRoomType: 'KITCHEN' })]));
    const s = ctx.servingSources[0]!;
    expect(s.point[0]).toBeCloseTo(3.7, 9);
    expect(s.point[1]).toBeCloseTo(1.6, 9); // wall 1 runs z 0 -> 3, centre at offset 1 + 0.6
  });

  it('hallway only: no serving source', () => {
    const ctx = buildLayoutContext(room(), home([conn({ ourOpeningId: 'door-hall', otherRoomType: 'HALLWAY' })]));
    expect(ctx.servingSources).toEqual([]);
    expect(ctx.openings.find((o) => o.id === 'door-hall')).toEqual({ id: 'door-hall', leadsTo: 'room', roomType: 'HALLWAY' });
  });

  it('a stale connection is ignored (its opening stays unknown, no serving source)', () => {
    const ctx = buildLayoutContext(room(), home([conn({ ourOpeningId: 'door-kitchen', otherRoomType: 'KITCHEN', stale: true })]));
    expect(ctx.openings.find((o) => o.id === 'door-kitchen')).toEqual({ id: 'door-kitchen', leadsTo: 'unknown' });
    expect(ctx.servingSources).toEqual([]);
  });

  it('STAIR, RAMP and LIFT connections are ignored; OPENING counts', () => {
    const ctx = buildLayoutContext(room(), home([
      conn({ kind: 'STAIR', ourOpeningId: 'door-kitchen', otherRoomType: 'KITCHEN' }),
      conn({ kind: 'RAMP', ourOpeningId: 'door-hall', otherRoomType: 'HALLWAY' }),
      conn({ kind: 'LIFT', ourOpeningId: 'balcony', outside: true }),
      conn({ kind: 'OPENING', ourOpeningId: 'window', otherRoomType: 'LIVING' }),
    ]));
    expect(ctx.openings.map((o) => o.leadsTo)).toEqual(['unknown', 'unknown', 'unknown', 'room']);
    expect(ctx.servingSources).toEqual([]);
  });

  it('an id that is not in room.openings (a structureOpenings id, a removed opening) is ignored', () => {
    const withStructure = room({ structures: [{ id: 'st', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 1.2, depth: 0.1, rotationY: 0 }], structureOpenings: [{ id: 'struct-door', structureId: 'st', type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 0.1, swing: 'NONE' }] });
    const ctx = buildLayoutContext(withStructure, home([conn({ ourOpeningId: 'struct-door', otherRoomType: 'KITCHEN' }), conn({ ourOpeningId: 'gone', otherRoomType: 'KITCHEN' })]));
    expect(ctx.openings.map((o) => o.id)).toEqual(['balcony', 'door-hall', 'door-kitchen', 'window']);
    expect(ctx.openings.every((o) => o.leadsTo === 'unknown')).toBe(true);
    expect(ctx.servingSources).toEqual([]);
  });

  it('our space on side B: the service hands the B-side opening id as ourOpeningId and the result is the same', () => {
    // contextForRoom maps connectionsB to `ourOpeningId: openingBId` and `otherRoomType: spaceA.roomType`.
    const sideB = home([conn({ ourOpeningId: 'door-kitchen', otherRoomType: 'KITCHEN', outside: false })]);
    expect(buildLayoutContext(room(), sideB).servingSources.map((s) => s.openingId)).toEqual(['door-kitchen']);
  });

  it('a connection without an opening id on our side is ignored', () => {
    const ctx = buildLayoutContext(room(), home([conn({ ourOpeningId: null, otherRoomType: 'KITCHEN' })]));
    expect(ctx.openings.every((o) => o.leadsTo === 'unknown')).toBe(true);
  });

  it('a neighbour with no type is a room without a roomType (no kitchen source)', () => {
    const ctx = buildLayoutContext(room(), home([conn({ ourOpeningId: 'door-hall', otherRoomType: null })]));
    expect(ctx.openings.find((o) => o.id === 'door-hall')).toEqual({ id: 'door-hall', leadsTo: 'room' });
  });

  it('room type: HomeSpace first, then the brief, then undefined', () => {
    expect(buildLayoutContext(room(), home([], 'DINING'), 'LIVING').roomType).toBe('DINING');
    expect(buildLayoutContext(room(), home([], null), 'LIVING').roomType).toBe('LIVING');
    expect(buildLayoutContext(room(), home([], null)).roomType).toBeUndefined();
    expect('roomType' in buildLayoutContext(room(), home([], null))).toBe(false);
  });

  it('a standalone room (no HomeSpace): every opening unknown, no sources, brief room type used', () => {
    const ctx = buildLayoutContext(room(), null, 'KITCHEN');
    expect(ctx.roomType).toBe('KITCHEN');
    expect(ctx.openings).toHaveLength(4);
    expect(ctx.openings.every((o) => o.leadsTo === 'unknown' && !('roomType' in o))).toBe(true);
    expect(ctx.servingSources).toEqual([]);
    expect(ctx.zoneTypes).toBeUndefined();
  });

  it('zoneTypes come from room.zones (living + dining in one room)', () => {
    const zoned = room({ zones: [
      { id: 'z1', name: 'Salon', roomType: 'LIVING', polygon: [[0, 0], [2, 0], [2, 3], [0, 3]], source: 'USER' },
      { id: 'z2', name: 'Yemek', roomType: null, polygon: [[2, 0], [4, 0], [4, 3], [2, 3]], source: 'USER' },
    ] });
    expect(buildLayoutContext(zoned, null).zoneTypes).toEqual([{ zoneId: 'z1', roomType: 'LIVING' }, { zoneId: 'z2', roomType: null }]);
  });

  it('sources are sorted by id and the result does not depend on the connection order', () => {
    const a = conn({ ourOpeningId: 'door-kitchen', otherRoomType: 'KITCHEN' });
    const b = conn({ ourOpeningId: 'balcony', otherRoomType: 'KITCHEN' });
    const one = buildLayoutContext(room(), home([a, b]));
    const two = buildLayoutContext(room(), home([b, a]));
    expect(one).toEqual(two);
    expect(one.servingSources.map((s) => s.openingId)).toEqual(['balcony', 'door-kitchen']);
  });
});

describe('layoutContextOf (the pipeline fills the brief room type)', () => {
  const base = { openings: [], servingSources: [] };
  it('no roomContext stays none, with or without a brief', () => {
    expect(layoutContextOf({}, null)).toBeUndefined();
    expect(layoutContextOf({}, { roomType: 'LIVING' })).toBeUndefined();
  });
  it('an undefined roomType takes the brief\'s; a known one is kept', () => {
    expect(layoutContextOf({ roomContext: base }, { roomType: 'LIVING' })?.roomType).toBe('LIVING');
    expect(layoutContextOf({ roomContext: { ...base, roomType: 'DINING' } }, { roomType: 'LIVING' })?.roomType).toBe('DINING');
    expect(layoutContextOf({ roomContext: base }, null)).toBe(base);
  });
});
