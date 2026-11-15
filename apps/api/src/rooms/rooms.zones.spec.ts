import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { type RoomDocument, RoomDocumentSchema, type RoomZone, type Vec2 } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectCropsService } from '../capture/object-crops.service';
import { RoomsService, sameRing } from './rooms.service';
import { DesignsService } from './designs.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';

// P3-4 S2: zones in the room document JSON (docs/tasks/mobile/P3-4-open-plan-zones.md §11).
const square: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
const room = (extra: Partial<RoomDocument> = {}, source: RoomDocument['source'] = 'CONFIGURATOR_RECT'): RoomDocument =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source, originClass: 'C', floorPolygon: square, ceilingHeight: 2.7, ...extra });
/** A 2 x 4 m zone on the right half of the 4 x 4 square. */
const right: RoomZone = { id: 'right', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], source: 'USER' };
const left: RoomZone = { id: 'left', name: 'Salon', roomType: 'LIVING', polygon: [[0, 0], [2, 0], [2, 4], [0, 4]], source: 'USER' };
const updatedAt = new Date('2026-11-15T10:00:00.000Z');
const record = (document: RoomDocument, extra: Record<string, unknown> = {}) => ({
  id: 'room',
  userId: 'owner',
  name: 'name',
  source: document.source as RoomSource,
  originClass: CapabilityClass.C,
  isTemplate: false,
  templateKey: null,
  document,
  ceilingHeight: document.ceilingHeight,
  createdAt: updatedAt,
  updatedAt,
  captureStatus: null,
  captureReport: null,
  _count: { designs: 0 },
  ...extra,
});
const queue = { add: vi.fn() };
const tx = {
  room: { create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  userConsent: { findMany: vi.fn(), create: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
  design: { aggregate: vi.fn(), findMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
let service: RoomsService;
const written = (call = -1): RoomDocument => tx.room.updateMany.mock.calls.at(call)![0].data.document;
const stored = (document: RoomDocument) => tx.room.findFirst.mockResolvedValue(record(document));
const rejection = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return (error as { getResponse: () => unknown }).getResponse() as { code: string; message: string; details: { index: number; reason: string } };
  }
  throw new Error('expected a rejection');
};

beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn(), assertRoomCreate: vi.fn() } },
      { provide: HomesService, useValue: homes },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: { isCurrent: vi.fn(async () => true), required: vi.fn(() => 1), allows: vi.fn(async () => true), count: vi.fn() } },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
      { provide: DesignsService, useValue: { catalogFor: vi.fn() } },
      { provide: ObjectCropsService, useValue: { purgeRoomBestEffort: vi.fn() } },
    ],
  }).compile();
  service = module.get(RoomsService);
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
  tx.room.findFirst.mockResolvedValue(record(room({ zones: [right] })));
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record(data.document), ...data }));
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({ ...record(room({ zones: [right] })), ...tx.room.updateMany.mock.calls.at(-1)?.[0].data }));
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: null } });
  tx.design.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
});

describe('update keeps, replaces and clears zones', () => {
  it('an update that omits zones keeps the stored ones, whatever else it changes', async () => {
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(written().zones).toEqual([right]);
    // An old client re-sending the same polygon and the other arrays without zones does not erase them either.
    await service.update('owner', 'room', { floorPolygon: square, raisedAreas: [], ceilingAreas: [], structures: [] });
    expect(written().zones).toEqual([right]);
    expect(RoomDocumentSchema.parse(written()).zones).toEqual([right]);
  });

  it('zones: [] clears them and the document goes back to having no zones key', async () => {
    const view = await service.update('owner', 'room', { zones: [] });
    expect(written()).not.toHaveProperty('zones');
    expect(view.document).not.toHaveProperty('zones');
    expect(view).not.toHaveProperty('zonesDropped');
  });

  it('sent zones replace the stored ones; a split zone gets the server-derived polygon, not the client one', async () => {
    const split = { id: 'cut', name: 'Yemek', roomType: 'DINING', polygon: [[0, 0], [1, 0], [1, 1]], split: { a: [2, 0], b: [2, 4], side: 1 }, source: 'GEOMETRY' };
    await service.update('owner', 'room', { zones: [split] as never });
    expect(written().zones).toEqual([{ ...split, polygon: [[0, 0], [2, 0], [2, 4], [0, 4]] }]);
  });

  it('a room without zones is written byte for byte as before (no zones key)', async () => {
    stored(room());
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(written()).not.toHaveProperty('zones');
  });

  it('a zone-only PATCH never sets captureStatus PENDING or enqueues a capture check', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ zones: [] }, 'CAPTURE'), { source: RoomSource.CAPTURE, captureStatus: 'VALIDATED' }));
    await service.update('owner', 'room', { zones: [left, right] });
    expect(written().zones).toHaveLength(2);
    expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
    expect(queue.add).not.toHaveBeenCalled();
    // A geometry edit of the same room still does: the guard above is about zones, not a disabled check.
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(tx.room.updateMany.mock.calls[1]?.[0].data).toMatchObject({ captureStatus: 'PENDING' });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('omitted zones of a captured room that edits geometry are carried, and only the geometry re-queues the check', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ zones: [right] }, 'CAPTURE'), { source: RoomSource.CAPTURE, captureStatus: 'VALIDATED' }));
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(written().zones).toEqual([right]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe('ZONES_INVALID', () => {
  it('overlapping zones are a 400 with the index and the reason', async () => {
    const body = await rejection(() => service.update('owner', 'room', { zones: [right, { ...left, id: 'l2', polygon: [[1, 0], [3, 0], [3, 4], [1, 4]] }] }));
    expect(body).toMatchObject({ code: 'ZONES_INVALID', message: 'Zones overlap.', details: { index: 1, reason: 'Zones overlap.' } });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('a zone outside the floor, too small, a ninth zone, a duplicate id and a bad shape are all 400 ZONES_INVALID', async () => {
    const outside = await rejection(() => service.update('owner', 'room', { zones: [{ ...right, polygon: [[3, 0], [6, 0], [6, 4], [3, 4]] }] }));
    expect(outside).toMatchObject({ code: 'ZONES_INVALID', details: { index: 0, reason: 'The zone leaves the floor.' } });
    const tiny = await rejection(() => service.update('owner', 'room', { zones: [{ ...right, polygon: [[0, 0], [1, 0], [1, 1], [0, 1]] }] }));
    expect(tiny.details.reason).toMatch(/at least 2 m/);
    const nine = Array.from({ length: 9 }, (_, i) => ({ ...right, id: `z${i}` }));
    expect((await rejection(() => service.update('owner', 'room', { zones: nine }))).details.index).toBe(8);
    const dup = await rejection(() => service.update('owner', 'room', { zones: [right, { ...left, id: 'right' }] }));
    expect(dup.details).toEqual({ index: 1, reason: 'Zone ids must be unique.' });
    const malformed = await rejection(() => service.update('owner', 'room', { zones: [left, { id: 'x', name: 'x' }] as never }));
    expect(malformed).toMatchObject({ code: 'ZONES_INVALID', details: { index: 1 } });
  });

  it('sent zones are checked against the NEW floor in the same request and never clipped', async () => {
    // The floor shrinks to 2.5 m wide; the sent zone still covers 2..4 m: 400, not a silently clipped zone.
    const body = await rejection(() => service.update('owner', 'room', { floorPolygon: [[0, 0], [2.5, 0], [2.5, 4], [0, 4]], zones: [right] }));
    expect(body).toMatchObject({ code: 'ZONES_INVALID', details: { index: 0, reason: 'The zone leaves the floor.' } });
    // The same zones fit the grown floor.
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]], zones: [{ ...right, polygon: [[3, 0], [6, 0], [6, 4], [3, 4]] }] });
    expect(written().zones).toEqual([{ ...right, polygon: [[3, 0], [6, 0], [6, 4], [3, 4]] }]);
  });

  it('create validates too (polygon room, capture), with the same code', async () => {
    const overlap = [right, { ...left, polygon: [[1, 0], [3, 0], [3, 4], [1, 4]] }];
    const body = await rejection(() => service.createPolygon('owner', { name: 'p', ceilingHeight: 2.7, floorPolygon: square, zones: overlap } as never));
    expect(body.code).toBe('ZONES_INVALID');
    expect(tx.room.create).not.toHaveBeenCalled();
    const capture = await rejection(() => service.createCapture('owner', {
      name: 'c', consent: true, consentVersion: 3, floorPolygon: square, ceilingHeight: 2.7, openings: [], capturedObjects: [], zones: overlap,
    } as never));
    expect(capture.code).toBe('ZONES_INVALID');
  });
});

describe('create paths carry zones', () => {
  it('createRect, createPolygon and createCapture store them (capture zones in the capture frame move with the origin shift)', async () => {
    expect((await service.createRect('owner', { name: 'r', ceilingHeight: 2.7, width: 4, depth: 4, zones: [right] } as never)).document.zones).toEqual([right]);
    expect((await service.createPolygon('owner', { name: 'p', ceilingHeight: 2.7, floorPolygon: square, zones: [left, right] } as never)).document.zones).toEqual([left, right]);
    const shifted = [[10, 20], [14, 20], [14, 24], [10, 24]] as Vec2[];
    const captured = await service.createCapture('owner', {
      name: 'c', consent: true, consentVersion: 3, floorPolygon: shifted, ceilingHeight: 2.7, openings: [], capturedObjects: [],
      zones: [{ ...right, polygon: [[12, 20], [14, 20], [14, 24], [12, 24]] }],
    } as never);
    expect(captured.document.zones).toEqual([right]);
  });

  it('a template copy keeps the zones of its document; a room without any stays without', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ zones: [right] }), { isTemplate: true, templateKey: 'open' }));
    expect((await service.createFromTemplate('owner', { templateKey: 'open' })).document.zones).toEqual([right]);
    tx.room.findFirst.mockResolvedValue(record(room(), { isTemplate: true, templateKey: 'plain' }));
    expect((await service.createFromTemplate('owner', { templateKey: 'plain' })).document).not.toHaveProperty('zones');
  });

  // Review 2 A1 (was: 'copyDocument (share copy) keeps zones'): the copy always crosses users (the accept refuses the owner's own design),
  // and a zone is the owner's naming of the owner's space (after a merge its id is `zm_<space id>`): it never leaves the owner in v1.
  it('copyDocument (share copy) drops the owner\'s zones, whatever their id', async () => {
    const merged: RoomZone = { ...right, id: 'zm_01a1e0c4-1b76-7729-8e4b-d8f4092878f4' };
    const source = record(room({ zones: [right, merged] }));
    tx.room.create.mockImplementation(async ({ data }) => ({ ...source, ...data, id: 'copy' }));
    await service.copyDocument(tx as never, 'owner', source as never, new Map());
    const stored = tx.room.create.mock.calls[0]?.[0].data.document;
    expect(stored).not.toHaveProperty('zones');
    expect(JSON.stringify(stored)).not.toContain('zm_');
  });
});

describe('a floor polygon edit: zones follow, are clipped, and the count is reported', () => {
  it('the same shape re-sent keeps the zones exactly and reports nothing dropped', async () => {
    const view = await service.update('owner', 'room', { floorPolygon: square });
    expect(written().zones).toEqual([right]);
    expect(view).not.toHaveProperty('zonesDropped');
  });

  it('shrinking the floor clips a zone that still fits and drops one that no longer does (zonesDropped counts it)', async () => {
    // 4 -> 3 m wide: the right zone (x 2..4) keeps x 2..3 (1 m wide: too narrow, dropped); the left one (x 0..2) is unharmed.
    stored(room({ zones: [left, right] }));
    const view = await service.update('owner', 'room', { floorPolygon: [[0, 0], [3, 0], [3, 4], [0, 4]] });
    expect(written().zones).toEqual([left]);
    expect(view.zonesDropped).toBe(1);
    // 4 -> 3.5 m wide: the right zone keeps x 2..3.5 (1.5 m x 4 m) and stays, clipped.
    stored(room({ zones: [left, right] }));
    const clipped = await service.update('owner', 'room', { floorPolygon: [[0, 0], [3.5, 0], [3.5, 4], [0, 4]] });
    expect(written().zones?.map((z) => [z.id, z.polygon])).toEqual([
      ['left', left.polygon],
      ['right', [[2, 0], [3.5, 0], [3.5, 4], [2, 4]]],
    ]);
    expect(clipped).not.toHaveProperty('zonesDropped');
  });

  it('a split zone is derived again on the new floor', async () => {
    const split: RoomZone = { id: 'cut', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], split: { a: [2, 0], b: [2, 4], side: -1 }, source: 'GEOMETRY' };
    stored(room({ zones: [split] }));
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]] });
    expect(written().zones).toEqual([{ ...split, polygon: [[2, 0], [5, 0], [5, 4], [2, 4]] }]);
  });

  it('origin shift: the zone keeps its place relative to the walls that did not move, so it keeps its place in the home frame', async () => {
    // The client drags the west wall 1 m out: the new polygon starts at x = -1, the room origin moves by (-1, 0) (B4 moves the
    // space the same way). The east wall is still at the same home-frame x, so the zone beside it must be too.
    const space = { id: 'space', homeId: 'home', x: 7, z: 3, rotationY: 0 };
    homes.lockRoomHome.mockResolvedValue(space);
    const view = await service.update('owner', 'room', { floorPolygon: [[-1, 0], [4, 0], [4, 4], [-1, 4]] });
    const [, , shift] = homes.afterRoomDocument.mock.calls[0]!;
    expect(shift).toEqual([-1, 0]);
    const zone = written().zones![0]!;
    expect(zone.polygon).toEqual([[3, 0], [5, 0], [5, 4], [3, 4]]);
    // Home-frame x of the zone's west edge: before = space.x + 2, after = (space.x + shift.x) + 3 (what afterRoomDocument writes).
    expect(space.x + shift[0] + zone.polygon[0]![0]).toBe(space.x + right.polygon[0]![0]);
    expect(view).not.toHaveProperty('zonesDropped');
  });

  it('origin shift of a split zone moves its cut line with it', async () => {
    const split: RoomZone = { id: 'cut', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], split: { a: [2, 0], b: [2, 4], side: -1 }, source: 'GEOMETRY' };
    stored(room({ zones: [split] }));
    await service.update('owner', 'room', { floorPolygon: [[-1, 0], [4, 0], [4, 4], [-1, 4]] });
    expect(written().zones![0]!.split).toEqual({ a: [3, 0], b: [3, 4], side: -1 });
  });

  it('the same shape at another origin moves with the room (a pure translation is not an edit of the walls)', async () => {
    const view = await service.update('owner', 'room', { floorPolygon: [[10, 20], [14, 20], [14, 24], [10, 24]] });
    expect(written().zones).toEqual([right]);
    expect(view).not.toHaveProperty('zonesDropped');
  });
});

describe('the zm_ zone ids are reserved for merges (review 2 item 9)', () => {
  const forged: RoomZone = { ...left, id: 'zm_01a1e0c4-1b76-7729-8e4b-d8f4092878f4' };
  const kept = { ...right, id: 'zm_aaaaaaaa-0000-4000-8000-000000000001' };
  it('update refuses a zone id with the prefix that the room does not store, naming the zone', async () => {
    await expect(service.update('owner', 'room', { zones: [right, forged] as never })).rejects.toMatchObject({ response: { code: 'ZONES_INVALID', details: { index: 1 } } });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });
  it('update accepts it when the stored document already holds that id (an editor sends stored ids back), and other ids stay free', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ zones: [kept] })));
    await service.update('owner', 'room', { zones: [kept, left] as never });
    expect(written().zones?.map((z) => z.id)).toEqual([kept.id, 'left']);
  });
  it('every create path refuses it too (rect, polygon, template and capture all end in create)', async () => {
    await expect(service.createPolygon('owner', { name: 'P', ceilingHeight: 2.7, floorPolygon: square, zones: [forged] } as never)).rejects.toMatchObject({ response: { code: 'ZONES_INVALID' } });
    expect(tx.room.create).not.toHaveBeenCalled();
  });
});

describe('sameRing (review 2 item 10)', () => {
  it('is the same ring up to a rotation of the start vertex and a translation, to a millimetre', () => {
    expect(sameRing(square, square)).toBe(true);
    for (let k = 1; k < 4; k++) expect(sameRing(square, [...square.slice(k), ...square.slice(0, k)])).toBe(true);
    expect(sameRing(square, [[14, 24], [10, 24], [10, 20], [14, 20]])).toBe(true);
    expect(sameRing(square, square.map(([x, z]) => [x + 0.0004, z - 0.0004] as Vec2))).toBe(true);
  });
  it('is not a different shape, a different size or a different vertex count', () => {
    expect(sameRing(square, [[0, 0], [4, 0], [4, 3], [0, 3]])).toBe(false);
    expect(sameRing(square, [[0, 0], [4, 0], [4, 4.002], [0, 4]])).toBe(false);
    expect(sameRing(square, [[0, 0], [4, 0], [4, 2], [4, 4], [0, 4]])).toBe(false);
    expect(sameRing(square, [...square].reverse())).toBe(false); // the opposite winding is another ring (callers normalise winding first)
    expect(sameRing([], [])).toBe(false);
  });
});
