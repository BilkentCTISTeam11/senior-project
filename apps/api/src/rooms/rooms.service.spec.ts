import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, expect, it, vi } from 'vitest';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
const document = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ],
  ceilingHeight: 3,
});
const record = {
  id: 'room',
  userId: 'owner',
  name: 'name',
  source: RoomSource.CAPTURE,
  originClass: CapabilityClass.A,
  document,
  ceilingHeight: 3,
  createdAt: new Date(),
  updatedAt: new Date(),
  captureStatus: 'VALIDATED',
  captureReport: null,
  _count: { designs: 0 },
};
const queue = { add: vi.fn() };
const tx = {
  room: {
    create: vi.fn(),
    update: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  userConsent: { findMany: vi.fn(), create: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
let service: RoomsService;
beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn() } },
      { provide: HomesService, useValue: homes },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
    ],
  }).compile();
  service = module.get(RoomsService);
  tx.room.findFirst.mockResolvedValue(record);
  tx.room.update.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({ ...record, ...tx.room.updateMany.mock.calls.at(-1)?.[0].data }));
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
});
it('Nest wiring resolves the room-capture queue; rename never enqueues', async () => {
  await service.update('owner', 'room', { name: 'renamed' });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
});
it('capture geometry update sets PENDING in same write; unique enqueues happen after transaction resolves', async () => {
  let resolved = false;
  prisma.$transaction.mockImplementation(async (fn) => {
    const value = await fn(tx);
    resolved = true;
    return value;
  });
  queue.add.mockImplementation(async () => {
    expect(resolved).toBe(true);
  });
  await service.update('owner', 'room', { ceilingHeight: 2.9 });
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).toMatchObject({ captureStatus: 'PENDING' });
  expect(queue.add).toHaveBeenCalledTimes(2);
  expect(queue.add.mock.calls[0]?.[2].jobId).not.toBe(queue.add.mock.calls[1]?.[2].jobId);
});
it('configurator rooms never enqueue or set PENDING', async () => {
  tx.room.findFirst.mockResolvedValue({
    ...record,
    source: RoomSource.CONFIGURATOR_RECT,
    document: { ...document, source: 'CONFIGURATOR_RECT' },
  });
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
});
it('enqueue failure never fails a saved capture; create enqueues after consent transaction', async () => {
  let committed = false;
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  prisma.$transaction.mockImplementation(async (fn) => {
    const value = await fn(tx);
    expect(queue.add).not.toHaveBeenCalled();
    committed = true;
    return value;
  });
  queue.add.mockImplementation(async () => {
    expect(committed).toBe(true);
    throw new Error('redis');
  });
  const result = await service.createCapture('owner', {
    name: 'capture',
    consent: true,
    consentVersion: 3,
    floorPolygon: document.floorPolygon,
    ceilingHeight: 3,
    openings: [],
    capturedObjects: [],
  });
  expect(result.captureStatus).toBe('PENDING');
  expect(tx.userConsent.create).toHaveBeenCalledTimes(1);
  expect(tx.room.create.mock.calls[0]?.[0].data.captureStatus).toBe('PENDING');
});
it('a hanging queue returns the saved PENDING room within 1.5 seconds and handles late rejection', async () => {
  vi.useFakeTimers();
  try {
    let rejectQueue!: (error: Error) => void;
    queue.add.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectQueue = reject;
        }),
    );
    let returned = false;
    const save = service.update('owner', 'room', { ceilingHeight: 2.8 }).then((result) => {
      returned = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await save).captureStatus).toBe('PENDING');
    expect(returned).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    rejectQueue(new Error('Late Redis failure'));
    await Promise.resolve();
  } finally {
    vi.useRealTimers();
  }
});
it('document comparison ignores nested JSON property order, preserving rename/no-op behavior', async () => {
  const reordered = { ...document, surfaceColors: { floor: '#aaaaaa', ceiling: '#bbbbbb' } };
  tx.room.findFirst.mockResolvedValue({ ...record, document: reordered });
  const documentBuilder = service as unknown as { buildDocument: () => typeof reordered };
  vi.spyOn(documentBuilder, 'buildDocument').mockReturnValue({
    ...document,
    surfaceColors: { ceiling: '#bbbbbb', floor: '#aaaaaa' },
  });
  await service.update('owner', 'room', { name: 'Rename with reordered JSON' });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
});

it('stale baseUpdatedAt rejects before building or writing; equivalent ISO timestamps pass', async () => {
  await expect(service.update('owner', 'room', { ceilingHeight: 2.8, baseUpdatedAt: '2000-01-01T00:00:00Z' }))
    .rejects.toMatchObject({ response: { code: 'ROOM_CHANGED' } });
  expect(prisma.$transaction).not.toHaveBeenCalled();
  await service.update('owner', 'room', { ceilingHeight: 2.8, baseUpdatedAt: record.updatedAt.toISOString() });
  expect(tx.room.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
    id: 'room', userId: 'owner', deletedAt: null, updatedAt: record.updatedAt,
  } }));
});
it('a read/write race rejects before touching openings or enqueueing', async () => {
  tx.room.updateMany.mockResolvedValue({ count: 0 });
  await expect(service.update('owner', 'room', { openings: [] }))
    .rejects.toMatchObject({ response: { code: 'ROOM_CHANGED' } });
  expect(tx.roomOpening.deleteMany).not.toHaveBeenCalled();
  expect(tx.roomOpening.createMany).not.toHaveBeenCalled();
  expect(tx.room.findUniqueOrThrow).not.toHaveBeenCalled();
  expect(queue.add).not.toHaveBeenCalled();
});
it('rename bypasses document parsing and CAS for legacy rooms', async () => {
  tx.room.findFirst.mockResolvedValueOnce({ ...record, document: { legacy: true } }).mockResolvedValueOnce(record);
  await service.update('owner', 'room', { name: 'renamed' });
  expect(tx.room.updateMany).toHaveBeenCalledWith({ where: { id: 'room', userId: 'owner', deletedAt: null }, data: { name: 'renamed' } });
  expect(tx.room.update).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
});

it('confirmation leaves updated_at untouched so the same geometry baseUpdatedAt still passes', async () => {
  tx.$queryRaw.mockResolvedValue([{ source: 'CAPTURE', capture_status: 'NEEDS_USER', capture_report: {
    version: 1, rulesVersion: 1, checkedAt: 'revision', items: [{ key: 'check', code: 'CEILING_HEIGHT', severity: 'ASK', target: { kind: 'room' }, params: { height: 2 }, fingerprint: 'fp' }],
  } }]);
  await service.confirmCaptureCheck('owner', 'room', 'check', 'revision');
  const sql = tx.$executeRaw.mock.calls[0]![0].join('');
  expect(sql).toContain('UPDATE rooms SET capture_status');
  expect(sql).not.toContain('updated_at');
  expect(tx.room.update).not.toHaveBeenCalled();
  await service.update('owner', 'room', { ceilingHeight: 2.8, baseUpdatedAt: record.updatedAt.toISOString() });
  expect(tx.room.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ updatedAt: record.updatedAt }) }));
});

it('an explicitly supplied stale revision is checked even on a rename', async () => {
  await expect(service.update('owner', 'room', { name: 'renamed', baseUpdatedAt: '2000-01-01T00:00:00Z' }))
    .rejects.toMatchObject({ response: { code: 'ROOM_CHANGED' } });
  expect(tx.room.update).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
});

it('rename of a room deleted after reading returns 404 without a throwing single-row update', async () => {
  tx.room.updateMany.mockResolvedValue({ count: 0 });
  await expect(service.update('owner', 'room', { name: 'renamed' })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' }, status: 404 });
  expect(tx.room.update).not.toHaveBeenCalled();
  expect(tx.room.findFirst).toHaveBeenCalledTimes(1);
});
it('rename returns 404 if deletion wins before the response read', async () => {
  tx.room.findFirst.mockResolvedValueOnce(record).mockResolvedValueOnce(null);
  await expect(service.update('owner', 'room', { name: 'renamed' })).rejects.toMatchObject({ status: 404 });
});

it('a design-share copy of a capture room (no status, no scanned objects) never queues capture checks on its first edit', async () => {
  tx.room.findFirst.mockResolvedValue({ ...record, captureStatus: null });
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
});
it('a pre-M8 scan without a status is still checked while it has scanned objects', async () => {
  const sofa = { id: 'sofa', category: 'seating.sofa', width: 1, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  tx.room.findFirst.mockResolvedValue({ ...record, captureStatus: null, document: { ...document, capturedObjects: [sofa] } });
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect(queue.add).toHaveBeenCalledTimes(1);
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).toMatchObject({ captureStatus: 'PENDING' });
});
it('P3-0: a geometry update takes the home lock before the room write and reports the origin shift', async () => {
  const space = { id: 'space', homeId: 'home', x: 0, z: 0, rotationY: 0 };
  const order: string[] = [];
  homes.lockRoomHome.mockImplementation(async () => { order.push('lock'); return space; });
  tx.room.updateMany.mockImplementation(async () => { order.push('room'); return { count: 1 }; });
  homes.afterRoomDocument.mockImplementation(async () => { order.push('hook'); });
  tx.room.findFirst.mockResolvedValue({ ...record, source: RoomSource.CONFIGURATOR_POLYGON, document: { ...document, source: 'CONFIGURATOR_POLYGON' } });
  await service.update('owner', 'room', { floorPolygon: [[-1, 0], [4, 0], [4, 4], [-1, 4]] });
  expect(order).toEqual(['lock', 'room', 'hook']);
  const [, passedSpace, shift, doc] = homes.afterRoomDocument.mock.calls[0]!;
  expect(passedSpace).toBe(space);
  expect(shift).toEqual([-1, 0]);
  expect(doc.floorPolygon[0]).toEqual([0, 0]);
});
it('P3-2f0: openings on one wall may touch within the shared tolerance; 2e-6 m of overlap is OPENING_OVERLAP', async () => {
  const door = { type: 'DOOR' as const, wallIndex: 0, width: 1, height: 2, sillHeight: 0, swing: 'NONE' as const };
  await service.update('owner', 'room', { openings: [{ ...door, offset: 0 }, { ...door, offset: 1 - 0.5e-6 }] });
  expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  await expect(service.update('owner', 'room', { openings: [{ ...door, offset: 0 }, { ...door, offset: 1 - 2e-6 }] }))
    .rejects.toMatchObject({ response: { code: 'OPENING_OVERLAP' } });
  expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
});
it('P3-2f1: buildOpenings keeps a fitting stored kind and the stored confidence by id; a new id gets neither unless sent', async () => {
  const stored = { wallIndex: 0, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' as const };
  tx.room.findFirst.mockResolvedValue({
    ...record,
    document: RoomDocumentSchema.parse({
      ...document,
      openings: [
        { ...stored, id: 'a', type: 'DOOR', offset: 0, kind: 'SLIDING_DOOR', captureConfidence: 'low' },
        { ...stored, id: 'b', type: 'DOOR', offset: 1, kind: 'SLIDING_DOOR', captureConfidence: 'medium' },
        { ...stored, id: 'c', type: 'DOOR', offset: 2, kind: 'FOLDING_GLAZING' },
      ],
    }),
  });
  await service.update('owner', 'room', {
    openings: [
      { ...stored, id: 'a', type: 'DOOR', offset: 0, captureConfidence: 'high' }, // kind omitted: kept; confidence ignored
      { ...stored, id: 'b', type: 'WINDOW', offset: 1, sillHeight: 0.9, height: 1.2 }, // SLIDING_DOOR no longer fits
      { ...stored, id: 'c', type: 'WINDOW', offset: 2, sillHeight: 0.9, height: 1.2 }, // FOLDING_GLAZING fits WINDOW too
      { ...stored, id: 'c2', type: 'DOOR', offset: 3, kind: 'DOOR', captureConfidence: 'high' }, // new id
    ],
  });
  const written = tx.room.updateMany.mock.calls[0]?.[0].data.document.openings as Record<string, unknown>[];
  expect(written.map((o) => [o.kind, o.captureConfidence])).toEqual([
    ['SLIDING_DOOR', 'low'],
    [undefined, 'medium'],
    ['FOLDING_GLAZING', undefined],
    ['DOOR', undefined],
  ]);
  expect(written[1]).not.toHaveProperty('kind');
  expect(written[3]!.id).not.toBe('c2');
});
