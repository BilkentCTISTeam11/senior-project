import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, expect, it, vi } from 'vitest';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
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
  captureStatus: null,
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
  userConsent: { findMany: vi.fn(), create: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
let service: RoomsService;
beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn() } },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
    ],
  }).compile();
  service = module.get(RoomsService);
  tx.room.findFirst.mockResolvedValue(record);
  tx.room.update.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
});
it('Nest wiring resolves the room-capture queue; rename never enqueues', async () => {
  await service.update('owner', 'room', { name: 'renamed' });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.room.update.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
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
  expect(tx.room.update.mock.calls[0]?.[0].data).toMatchObject({ captureStatus: 'PENDING' });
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
  expect(tx.room.update.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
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
  expect(tx.room.update.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
});
