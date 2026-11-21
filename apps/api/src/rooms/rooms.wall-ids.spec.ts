import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { type RoomDocument, RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import { interiorWallFromAttachment, wallAttachmentOf } from '@keyif/scene-engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectCropsService } from '../capture/object-crops.service';
import { RoomsService } from './rooms.service';
import { DesignsService } from './designs.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { type UpdateRoomDto } from './dto/room.dto';

// CV3-01a §3.3: wall ids on every room write path.
const rect: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
const walls = [{ id: 'S' }, { id: 'E' }, { id: 'N' }, { id: 'W' }];
const room = (extra: Partial<RoomDocument> = {}): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rect,
    ceilingHeight: 2.7,
    walls,
    ...extra,
  });
const updatedAt = new Date('2026-10-30T10:00:00.000Z');
const record = (document: RoomDocument, extra: Record<string, unknown> = {}) => ({
  id: 'room',
  userId: 'owner',
  name: 'name',
  source: RoomSource.CONFIGURATOR_RECT,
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
  room: {
    create: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
  userConsent: { findMany: vi.fn(), create: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
  // 61-H (merge): a room edit that changes the ceiling shape checks the room's designs (none here).
  design: { aggregate: vi.fn(), findMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
// P3-0 (merge): every room write takes the home lock and keeps its space; these specs have no home.
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
let service: RoomsService;
const written = (call = -1): RoomDocument => tx.room.updateMany.mock.calls.at(call)![0].data.document;
const ids = (document: RoomDocument | undefined) => document?.walls?.map((wall) => wall.id);
const isUuid = (id: string) => /^[0-9a-f-]{36}$/.test(id);

beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn(), assertRoomCreate: vi.fn() } },
      { provide: HomesService, useValue: homes },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: { isCurrent: vi.fn(async () => true), required: vi.fn(() => 1) } },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
      // 61-H (merge): the room service checks a room's designs through the designs service.
      { provide: DesignsService, useValue: { catalogFor: vi.fn() } },
      { provide: ObjectCropsService, useValue: { purgeRoomBestEffort: vi.fn() } },
    ],
  }).compile();
  service = module.get(RoomsService);
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
  tx.room.findFirst.mockResolvedValue(record(room()));
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record(data.document), ...data }));
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({
    ...record(room()),
    ...tx.room.updateMany.mock.calls.at(-1)?.[0].data,
  }));
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: null } });
  tx.design.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
});

describe('create mints one id per edge after normalisation', () => {
  const expectMinted = (document: RoomDocument) => {
    expect(document.walls).toHaveLength(document.floorPolygon.length);
    expect(new Set(ids(document)).size).toBe(document.floorPolygon.length);
    ids(document)!.forEach((id) => expect(isUuid(id)).toBe(true));
  };

  it('rect, polygon (clockwise input) and template', async () => {
    expectMinted((await service.createRect('owner', { name: 'r', ceilingHeight: 2.7, width: 4, depth: 3 })).document);
    const clockwise = [...rect].reverse();
    expectMinted((await service.createPolygon('owner', { name: 'p', ceilingHeight: 2.7, floorPolygon: clockwise })).document);
    // A template never carries ids; even if one did, the copy mints its own.
    tx.room.findFirst.mockResolvedValue(record(room(), { isTemplate: true, templateKey: 'bedroom' }));
    const fromTemplate = (await service.createFromTemplate('owner', { templateKey: 'bedroom' })).document;
    expectMinted(fromTemplate);
    expect(ids(fromTemplate)).not.toEqual(ids(room()));
  });

  it('capture', async () => {
    const result = await service.createCapture('owner', {
      name: 'capture',
      consent: true,
      consentVersion: 3,
      floorPolygon: rect,
      ceilingHeight: 2.7,
      openings: [],
      capturedObjects: [],
    });
    expectMinted(result.document);
  });
});

describe('update with wallIds', () => {
  it('keeps ids that name a wall of the room; foreign and repeated ids are minted', async () => {
    await service.update('owner', 'room', { floorPolygon: rect, wallIds: ['S', 'E', 'N', 'W'] });
    expect(ids(written())).toEqual(['S', 'E', 'N', 'W']);
    await service.update('owner', 'room', { floorPolygon: rect, wallIds: ['S', 'foreign', 'S', 'W'] });
    const next = ids(written())!;
    expect(next[0]).toBe('S');
    expect(next[3]).toBe('W');
    expect(isUuid(next[1]!) && isUuid(next[2]!) && next[1] !== next[2]).toBe(true);
  });

  it.each<[string, UpdateRoomDto]>([
    ['length mismatch', { floorPolygon: rect, wallIds: ['S', 'E', 'N'] }],
    ['no polygon', { wallIds: ['S', 'E', 'N', 'W'] }],
    ['no polygon on a rename', { name: 'x', wallIds: ['S', 'E', 'N', 'W'] }],
  ])('rejects %s with WALL_IDS_INVALID and writes nothing', async (_name, dto) => {
    await expect(service.update('owner', 'room', dto)).rejects.toMatchObject({
      status: 400,
      response: { code: 'WALL_IDS_INVALID' },
    });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });
});

it('treats wallIds: null like an absent field (the DTO already answers 400; no TypeError here)', async () => {
  await service.update('owner', 'room', { floorPolygon: rect, wallIds: null as unknown as string[] });
  expect(ids(written())).toEqual(ids(room()));
});

describe('update without wallIds (older clients)', () => {
  it('carries ids for the same order and when a wall moves outward in the stored frame', async () => {
    await service.update('owner', 'room', { ceilingHeight: 2.8 });
    expect(ids(written())).toEqual(ids(room()));
    const westOut: Vec2[] = [
      [-0.5, 0],
      [4, 0],
      [4, 3],
      [-0.5, 3],
    ];
    await service.update('owner', 'room', { floorPolygon: westOut });
    expect(written().floorPolygon[0]).toEqual([0, 0]);
    expect(ids(written())).toEqual(ids(room()));
  });

  it('keeps ids with their unchanged edges across a cyclic shift, and mints the changed ones on a count change', async () => {
    await service.update('owner', 'room', { floorPolygon: [rect[1]!, rect[2]!, rect[3]!, rect[0]!] });
    expect(ids(written())).toEqual(['E', 'N', 'W', 'S']);
    const notched: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 3],
      [2, 3],
      [2, 2.5],
      [0, 2.5],
    ];
    await service.update('owner', 'room', { floorPolygon: notched });
    expect(ids(written())!.slice(0, 2)).toEqual(['S', 'E']);
    expect(ids(written())!.slice(2).some((id) => ['N', 'W'].includes(id))).toBe(false);
  });

  it('mints ids on any write of a room saved before wall ids, without flipping its capture status', async () => {
    const legacy = room({ source: 'CAPTURE', originClass: 'A', walls: undefined });
    tx.room.findFirst.mockResolvedValue(record(legacy, { source: RoomSource.CAPTURE, originClass: CapabilityClass.A, captureStatus: 'VALIDATED' }));
    await service.update('owner', 'room', { ceilingHeight: 2.7 });
    expect(written().walls).toHaveLength(4);
    expect(tx.room.updateMany.mock.calls[0]![0].data).not.toHaveProperty('captureStatus');
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('winding', () => {
  const clockwise = [...rect].reverse();

  it('rejects a clockwise polygon for a room with wall ids or wall-keyed data', async () => {
    const opening = { id: 'o1', wallIndex: 0, type: 'WINDOW' as const, width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' as const };
    for (const document of [room(), room({ walls: undefined, openings: [opening] }), room({ walls: undefined, surfaceColors: { walls: [{ wallIndex: 1, colorHex: '#aabbcc' }] } })]) {
      tx.room.findFirst.mockResolvedValue(record(document));
      await expect(service.update('owner', 'room', { floorPolygon: clockwise })).rejects.toMatchObject({
        status: 400,
        response: { code: 'POLYGON_WINDING' },
      });
    }
    const attached = interiorWallFromAttachment(rect, { wallIndex: 1, offset: 1.5 }, { length: 1, thickness: 0.1 }, 'iw')!;
    tx.room.findFirst.mockResolvedValue(record(room({ walls: undefined, structures: [attached] })));
    await expect(service.update('owner', 'room', { floorPolygon: clockwise })).rejects.toMatchObject({
      response: { code: 'POLYGON_WINDING' },
    });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('still normalises a clockwise polygon for a room without any wall-keyed data, then mints', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ walls: undefined })));
    await service.update('owner', 'room', { floorPolygon: clockwise });
    expect(written().walls).toHaveLength(4);
  });
});

describe('structure ids (opening-id rule)', () => {
  const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 };

  it('keeps ids of this room, mints foreign and repeated ones, and moves sent openings with a new wall', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ structures: [column] })));
    const wall = { id: 'client-wall', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    await service.update('owner', 'room', {
      structures: [column, { ...column, x: 3 }, wall],
      structureOpenings: [{ structureId: 'client-wall', type: 'OPENING', width: 0.8, height: 2, offset: 0.5 }],
    });
    const [kept, repeated, minted] = written().structures!;
    expect(kept!.id).toBe('col');
    expect(repeated!.id).not.toBe('col');
    expect(minted!.id).not.toBe('client-wall');
    expect(written().structureOpenings![0]!.structureId).toBe(minted!.id);
  });
});

describe('structure id validation (review S2, S4)', () => {
  const column = { kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 };

  it.each([[{ ...column }], [{ ...column, id: 123 }]])('update rejects a missing or non-string id: %j', async (structure) => {
    const error = await service.update('owner', 'room', { structures: [structure] }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, response: { code: 'STRUCTURE_INVALID', details: [expect.objectContaining({ code: 'STRUCTURE_SCHEMA' })] } });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('create keeps a client id in the wall-id charset and rejects any other', async () => {
    const created = await service.createRect('owner', { name: 'r', ceilingHeight: 2.7, width: 4, depth: 3, structures: [{ ...column, id: 's-0' }] });
    expect(created.document.structures![0]!.id).toBe('s-0');
    for (const id of ['a b', 'x'.repeat(65), '']) {
      await expect(
        service.createPolygon('owner', { name: 'p', ceilingHeight: 2.7, floorPolygon: rect, structures: [{ ...column, id }] }),
      ).rejects.toMatchObject({ status: 400, response: { code: 'STRUCTURE_INVALID', details: [expect.objectContaining({ code: 'STRUCTURE_SCHEMA', path: '0.id' })] } });
    }
  });
});

describe('§3.2 regression: a captured rectangle stored from a non-min corner', () => {
  // Captures start at the lexicographic-minimum corner and may then be reversed, so this CCW ring
  // starts at (4, 0): wall 0 is the east wall.
  const stored: Vec2[] = [
    [4, 0],
    [4, 3],
    [0, 3],
    [0, 0],
  ];
  const resized: Vec2[] = [
    [5, 0],
    [5, 3],
    [0, 3],
    [0, 0],
  ];
  const opening = { id: 'door', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const };
  const attached = interiorWallFromAttachment(stored, { wallIndex: 0, offset: 2 }, { length: 1, thickness: 0.1 }, 'iw')!;

  it.each<[string, UpdateRoomDto]>([
    ['with wallIds', { floorPolygon: resized, wallIds: ['E', 'N', 'W', 'S'] }],
    ['without (older client)', { floorPolygon: resized }],
  ])('a resize in place keeps the opening, the attached interior wall and the ids on the east wall (%s)', async (_name, dto) => {
    const document = room({ source: 'CAPTURE', originClass: 'A', floorPolygon: stored, walls: [{ id: 'E' }, { id: 'N' }, { id: 'W' }, { id: 'S' }], openings: [opening], structures: [attached] });
    tx.room.findFirst.mockResolvedValue(record(document, { source: RoomSource.CAPTURE }));
    await service.update('owner', 'room', dto);
    const next = written();
    expect(next.floorPolygon).toEqual(resized);
    expect(ids(next)).toEqual(['E', 'N', 'W', 'S']);
    expect(next.openings[0]).toMatchObject({ id: 'door', wallIndex: 0 });
    expect(wallAttachmentOf(next.structures![0]!, next.floorPolygon)?.wallIndex).toBe(0);
    expect(next.structures![0]!.x).toBeCloseTo(5 - 0.5);
  });
});

describe('other writers', () => {
  it('captured-object retype keeps the wall ids', async () => {
    const sofa = { id: '00000000-0000-4000-8000-000000000001', category: 'seating.sofa', width: 1, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
    tx.room.findFirst.mockResolvedValue(record(room({ capturedObjects: [sofa] })));
    await service.retypeCapturedObject('owner', 'room', sofa.id, 'seating.armchair');
    expect(ids(written())).toEqual(ids(room()));
  });

  it('copyDocument keeps the wall ids (they are scoped to the room)', async () => {
    await service.copyDocument(tx as never, 'other', record(room()) as never, new Map());
    expect(ids(tx.room.create.mock.calls[0]![0].data.document)).toEqual(ids(room()));
  });
});

describe('POST /rooms/:id/wall-ids (ensure)', () => {
  it('returns a room that has ids without writing', async () => {
    const result = await service.ensureWallIds('owner', 'room');
    expect(ids(result.document)).toEqual(ids(room()));
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('mints under the updatedAt compare-and-set, leaving the geometry alone', async () => {
    const legacy = room({ walls: undefined });
    tx.room.findFirst.mockResolvedValue(record(legacy));
    const result = await service.ensureWallIds('owner', 'room');
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.room.updateMany.mock.calls[0]![0].where).toEqual({ id: 'room', userId: 'owner', deletedAt: null, updatedAt });
    expect(tx.room.updateMany.mock.calls[0]![0].data).toEqual({ document: { ...legacy, walls: expect.any(Array) } });
    expect(result.document.walls).toHaveLength(4);
  });

  it('answers homeId and spaceId for a room in a home, on both the unchanged and the minted path', async () => {
    const space = { id: 'space-1', homeId: 'home-1' };
    tx.room.findFirst.mockResolvedValue(record(room(), { space }));
    const unchanged = await service.ensureWallIds('owner', 'room');
    expect(tx.room.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ include: expect.objectContaining({ space: expect.anything() }) }));
    expect(unchanged).toMatchObject({ homeId: 'home-1', spaceId: 'space-1' });

    tx.room.findFirst.mockResolvedValue(record(room({ walls: undefined }), { space }));
    tx.room.findUniqueOrThrow.mockResolvedValue(record(room(), { space }));
    const minted = await service.ensureWallIds('owner', 'room');
    expect(tx.room.findUniqueOrThrow).toHaveBeenLastCalledWith(expect.objectContaining({ include: expect.objectContaining({ space: expect.anything() }) }));
    expect(minted).toMatchObject({ homeId: 'home-1', spaceId: 'space-1' });
  });

  it('a lost race re-reads once and returns the ids the other call minted', async () => {
    tx.room.findFirst
      .mockResolvedValueOnce(record(room({ walls: undefined })))
      .mockResolvedValueOnce(record(room(), { updatedAt: new Date('2026-10-30T10:00:01.000Z') }));
    tx.room.updateMany.mockResolvedValueOnce({ count: 0 });
    const result = await service.ensureWallIds('owner', 'room');
    expect(ids(result.document)).toEqual(ids(room()));
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('two lost races answer ROOM_CHANGED; a missing or foreign room is 404', async () => {
    tx.room.findFirst.mockResolvedValue(record(room({ walls: undefined })));
    tx.room.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.ensureWallIds('owner', 'room')).rejects.toMatchObject({
      status: 409,
      response: { code: 'ROOM_CHANGED' },
    });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(2);
    tx.room.findFirst.mockResolvedValue(null);
    await expect(service.ensureWallIds('intruder', 'room')).rejects.toMatchObject({ status: 404 });
    expect(tx.room.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'room', userId: 'intruder', deletedAt: null } }));
  });
});
