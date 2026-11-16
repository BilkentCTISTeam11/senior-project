import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { type RoomDocument, RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectCropsService } from '../capture/object-crops.service';
import { nicheMax } from '@keyif/scene-engine';
import { RoomsService } from './rooms.service';
import { AppConfigService } from '../config/app-config.service';
import { DesignsService } from './designs.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { type UpdateRoomDto } from './dto/room.dto';

// LV-8k: the room PATCH `wallThickness` and the thickness kept by wall id on every write path.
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
const flag = { on: true };
const written = (call = -1): RoomDocument => tx.room.updateMany.mock.calls.at(call)![0].data.document;
const ids = (document: RoomDocument | undefined) => document?.walls?.map((wall) => wall.id);

beforeEach(async () => {
  vi.resetAllMocks();
  flag.on = true;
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
      { provide: AppConfigService, useValue: { get: vi.fn((key: string) => (key === 'WALL_THICKNESS_ENABLED' ? flag.on : undefined)) } },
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

const thick = (document: RoomDocument | undefined) => document?.walls?.map((wall) => wall.thickness);
const withThickness = (values: Record<number, number>): RoomDocument =>
  room({ walls: walls.map((wall, i) => (i in values ? { ...wall, thickness: values[i]! } : wall)) });
const stored = (document: RoomDocument) => tx.room.findFirst.mockResolvedValue(record(document));
const reason = (promise: Promise<unknown>, expected: string) =>
  expect(promise).rejects.toMatchObject({ status: 400, response: { code: 'WALL_THICKNESS_INVALID', details: { reason: expected } } });

describe('PATCH wallThickness: set and clear', () => {
  it('sets a thickness by wall id; the other walls and the geometry are unchanged', async () => {
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'N', thickness: 0.25 }] });
    expect(thick(written())).toEqual([undefined, undefined, 0.25, undefined]);
    expect(ids(written())).toEqual(['S', 'E', 'N', 'W']);
    expect(written().floorPolygon).toEqual(rect);
  });

  it('rounds to 1 cm, and 0.10 is stored as absent (no key at all)', async () => {
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.2549 }, { wallId: 'E', thickness: 0.1 }, { wallId: 'N', thickness: 0.104 }] });
    expect(thick(written())).toEqual([0.25, undefined, undefined, undefined]);
    for (const wall of written().walls!.slice(1)) expect(wall).not.toHaveProperty('thickness');
  });

  it('null clears; the other walls keep their value', async () => {
    stored(withThickness({ 0: 0.25, 1: 0.4 }));
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: null }] });
    expect(thick(written())).toEqual([undefined, 0.4, undefined, undefined]);
    expect(written().walls![0]).not.toHaveProperty('thickness');
  });

  it('several walls in one PATCH; an empty list changes nothing', async () => {
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.3 }, { wallId: 'W', thickness: 0.6 }] });
    expect(thick(written())).toEqual([0.3, undefined, undefined, 0.6]);
    stored(withThickness({ 1: 0.4 }));
    await service.update('owner', 'room', { wallThickness: [], ceilingHeight: 2.8 });
    expect(thick(written())).toEqual([undefined, 0.4, undefined, undefined]);
  });
});

describe('PATCH wallThickness: refusals (400 WALL_THICKNESS_INVALID with a reason, nothing written)', () => {
  it.each<[string, UpdateRoomDto, string]>([
    ['below the range', { wallThickness: [{ wallId: 'S', thickness: 0.05 }] }, 'RANGE'],
    ['above the range', { wallThickness: [{ wallId: 'S', thickness: 0.61 }] }, 'RANGE'],
    ['zero', { wallThickness: [{ wallId: 'S', thickness: 0 }] }, 'RANGE'],
    ['an unknown wall id', { wallThickness: [{ wallId: 'zzz', thickness: 0.2 }] }, 'UNKNOWN_WALL'],
    ['an unknown wall id even when clearing', { wallThickness: [{ wallId: 'zzz', thickness: null }] }, 'UNKNOWN_WALL'],
    ['a repeated wall id', { wallThickness: [{ wallId: 'S', thickness: 0.2 }, { wallId: 'S', thickness: 0.3 }] }, 'DUPLICATE_ID'],
    ['a polygon in the same PATCH', { floorPolygon: rect, wallThickness: [{ wallId: 'S', thickness: 0.2 }] }, 'WITH_POLYGON'],
    ['a polygon in the same PATCH, even a clear', { floorPolygon: rect, wallThickness: [{ wallId: 'S', thickness: null }] }, 'WITH_POLYGON'],
  ])('%s', async (_name, dto, expected) => {
    await reason(service.update('owner', 'room', dto), expected);
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('a room without wall ids answers NO_WALL_IDS', async () => {
    stored(room({ walls: undefined }));
    await reason(service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.2 }] }), 'NO_WALL_IDS');
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('bodies that do not make a simple outline answer SHAPE (a short wall between two reflex corners at 0.6 m)', async () => {
    const pocket: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
    stored(room({ floorPolygon: pocket, walls: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id })) }));
    await reason(service.update('owner', 'room', { wallThickness: [{ wallId: 'e', thickness: 0.6 }] }), 'SHAPE');
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });
});

describe('the same shell rule as the editor', () => {
  it('a clockwise stored outline is not a SHAPE error (the editor reverses it and draws it)', async () => {
    const cw: Vec2[] = [[0, 0], [0, 3], [4, 3], [4, 0]];
    stored(room({ floorPolygon: cw }));
    await expect(service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.25 }] })).resolves.toBeDefined();
    expect(tx.room.updateMany).toHaveBeenCalled();
  });

  it('a polygon edit that makes the stored thicknesses undrawable is never refused: the values stay (the editor shows its fallback notice) and the cap is the default', async () => {
    const pocket: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
    const ids8 = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    stored(room({ floorPolygon: pocket, walls: ids8.map((id, i) => ({ id, ...(i === 4 ? { thickness: 0.6 } : {}) })) }));
    await service.update('owner', 'room', { ceilingHeight: 2.8, floorPolygon: pocket, wallIds: ids8 });
    expect(written().walls![4]!.thickness).toBe(0.6);
    expect(nicheMax(written(), 4)).toBe(0.08);
  });
});

describe('PATCH wallThickness: the server flag WALL_THICKNESS_ENABLED', () => {
  it('off: a new or changed value is 422 FEATURE_DISABLED and nothing is written', async () => {
    flag.on = false;
    await expect(service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.25 }] })).rejects.toMatchObject({
      status: 422,
      response: { code: 'FEATURE_DISABLED', details: { feature: 'wall-thickness', flag: 'WALL_THICKNESS_ENABLED' } },
    });
    stored(withThickness({ 0: 0.25 }));
    await expect(service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.3 }] })).rejects.toMatchObject({ status: 422 });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('off: clearing and a round trip (the stored value sent again) are allowed; a stored value stays on every other PATCH', async () => {
    flag.on = false;
    stored(withThickness({ 0: 0.25, 1: 0.4 }));
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'E', thickness: null }, { wallId: 'S', thickness: 0.25 }] });
    expect(thick(written())).toEqual([0.25, undefined, undefined, undefined]);
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(thick(written())).toEqual([0.25, 0.4, undefined, undefined]);
  });

  it('off: a 0.10 (the default) is a clear, so it is allowed', async () => {
    flag.on = false;
    stored(withThickness({ 0: 0.25 }));
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.1 }] });
    expect(thick(written())).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('a service built without the config treats the flag as off', async () => {
    const bare = new RoomsService(prisma as never, { assertUser: vi.fn(), assertRoomCreate: vi.fn() } as never, homes as never, queue as never, 3, { catalogFor: vi.fn() } as never, { purgeRoomBestEffort: vi.fn() } as never, { isCurrent: vi.fn(async () => true), required: vi.fn(() => 1) } as never);
    await expect(bare.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.25 }] })).rejects.toMatchObject({ status: 422 });
  });
});

describe('thickness is kept by wall id on every PATCH', () => {
  beforeEach(() => stored(withThickness({ 0: 0.25, 2: 0.4 })));

  it('a PATCH without floorPolygon (height, openings, name only) keeps every value', async () => {
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(thick(written())).toEqual([0.25, undefined, 0.4, undefined]);
    await service.update('owner', 'room', { openings: [] });
    expect(thick(written())).toEqual([0.25, undefined, 0.4, undefined]);
  });

  it('a rename does not touch the document', async () => {
    tx.room.updateMany.mockClear();
    await service.update('owner', 'room', { name: 'new' });
    expect(tx.room.updateMany.mock.calls[0]![0].data).not.toHaveProperty('document');
  });

  it('a polygon edit with sent ids keeps the value of a kept id; a wall split in two: the half with the original id keeps it, the new half is the default', async () => {
    const split: Vec2[] = [[0, 0], [2, 0], [4, 0], [4, 3], [0, 3]];
    await service.update('owner', 'room', { floorPolygon: split, wallIds: ['S', 'new-half', 'E', 'N', 'W'] });
    expect(ids(written())).toHaveLength(5);
    const result = written().walls!;
    expect(result.map((w) => w.id).slice(0, 1)).toEqual(['S']);
    expect(result[0]!.thickness).toBe(0.25);
    expect(result[1]).not.toHaveProperty('thickness');
    expect(result.find((w) => w.id === 'N')!.thickness).toBe(0.4);
  });

  it('a removed corner takes the removed wall\'s value with it', async () => {
    const triangle: Vec2[] = [[0, 0], [4, 0], [4, 3]];
    await service.update('owner', 'room', { floorPolygon: triangle, wallIds: ['S', 'E', 'N'] });
    expect(thick(written())).toEqual([0.25, undefined, 0.4]);
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [4, 0], [4, 3]], wallIds: ['S', 'E', 'W'] });
    expect(thick(written())).toEqual([0.25, undefined, undefined]);
  });

  it('an older client that sends no key changes nothing', async () => {
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [4, 0], [4, 3.5], [0, 3.5]] });
    expect(thick(written())).toEqual([0.25, undefined, 0.4, undefined]);
  });
});

describe('other writers carry the thickness', () => {
  it('copyDocument (a shared design copy) keeps the walls with their thickness', async () => {
    await service.copyDocument(tx as never, 'other', record(withThickness({ 1: 0.3 })) as never, new Map());
    expect(thick(tx.room.create.mock.calls[0]![0].data.document)).toEqual([undefined, 0.3, undefined, undefined]);
  });
  it('the capture fingerprint ignores walls: a thickness change does not queue a capture check', async () => {
    stored(room({ source: 'CAPTURE', originClass: 'A' }));
    tx.room.findFirst.mockResolvedValue(record(room({ source: 'CAPTURE', originClass: 'A' }), { source: RoomSource.CAPTURE, originClass: CapabilityClass.A, captureStatus: 'VALIDATED' }));
    await service.update('owner', 'room', { wallThickness: [{ wallId: 'S', thickness: 0.3 }] });
    expect(tx.room.updateMany.mock.calls[0]![0].data).not.toHaveProperty('captureStatus');
    expect(queue.add).not.toHaveBeenCalled();
  });
});
