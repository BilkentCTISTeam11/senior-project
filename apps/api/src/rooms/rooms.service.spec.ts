import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { DesignsService } from './designs.service';
import { ObjectCropsService } from '../capture/object-crops.service';
const objectCrops = { purgeRoomBestEffort: vi.fn() };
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
  design: { aggregate: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const consentState = { allows: vi.fn(), isCurrent: vi.fn(), required: vi.fn(), count: vi.fn() };
let service: RoomsService;
beforeEach(async () => {
  vi.resetAllMocks();
  consentState.allows.mockResolvedValue(true);
  consentState.required.mockReturnValue(1);
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn() } },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: consentState },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
      { provide: DesignsService, useValue: { catalogFor: vi.fn() } },
      { provide: ObjectCropsService, useValue: objectCrops },
    ],
  }).compile();
  service = module.get(RoomsService);
  tx.room.findFirst.mockResolvedValue(record);
  tx.room.update.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({ ...record, ...tx.room.updateMany.mock.calls.at(-1)?.[0].data }));
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: null } });
  tx.design.findMany.mockResolvedValue([]);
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
describe('createCapture DETECTOR tripwire (M9-3b): strip, never fail', () => {
  const capture = (source: string) => ({
    name: 'capture', consent: true, consentVersion: 3, floorPolygon: document.floorPolygon, ceilingHeight: 3, openings: [],
    capturedObjects: [{ category: 'seating.armchair', source, anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
  });
  beforeEach(() => {
    tx.userConsent.findMany.mockResolvedValue([]);
    tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
    prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  });
  it('a DETECTOR box without the consent is dropped and counted, never a 400: the room is saved with the other boxes', async () => {
    consentState.allows.mockResolvedValue(false);
    const body = capture('DETECTOR');
    body.capturedObjects.push({ ...body.capturedObjects[0]!, source: 'MANUAL' });
    await expect(service.createCapture('owner', body as never)).resolves.toBeTruthy();
    expect(consentState.allows).toHaveBeenCalledWith('owner', 'DETECTOR', tx);
    expect(tx.room.create).toHaveBeenCalledTimes(1);
    const stored = (tx.room.create.mock.calls[0]![0].data.document as { capturedObjects: { source: string }[] }).capturedObjects;
    expect(stored.map((o) => o.source)).toEqual(['MANUAL']);
    expect(consentState.count).toHaveBeenCalledWith('detector_boxes_stripped', 'DETECTOR', 1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
  it('with the consent (or with enforcement off, where allows() answers true) every box is kept and nothing is counted', async () => {
    await expect(service.createCapture('owner', capture('DETECTOR') as never)).resolves.toBeTruthy();
    const stored = (tx.room.create.mock.calls[0]![0].data.document as { capturedObjects: { source: string }[] }).capturedObjects;
    expect(stored.map((o) => o.source)).toEqual(['DETECTOR']);
    expect(consentState.count).not.toHaveBeenCalled();
  });
  it('MANUAL and ROOMPLAN boxes never ask for the consent (the tripwire is not a guarantee)', async () => {
    consentState.allows.mockResolvedValue(false);
    await expect(service.createCapture('owner', capture('MANUAL') as never)).resolves.toBeTruthy();
    await expect(service.createCapture('owner', capture('ROOMPLAN') as never)).resolves.toBeTruthy();
    expect(consentState.allows).not.toHaveBeenCalled();
    expect(consentState.count).not.toHaveBeenCalled();
  });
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

it('caps the room extent at 1000 m on either axis (400 POLYGON_INVALID / POLYGON_TOO_LARGE), after the origin shift', () => {
  const build = (polygon: [number, number][]) =>
    (service as unknown as { buildDocument: (...args: unknown[]) => { floorPolygon: [number, number][] } }).buildDocument(
      'CONFIGURATOR_POLYGON', 'C', polygon, 2.6, [], [], [], [], undefined, [],
    );
  // Far from the origin but small: accepted and shifted to the origin.
  expect(build([[1e6, 1e6], [1e6 + 4, 1e6], [1e6 + 4, 1e6 + 3], [1e6, 1e6 + 3]]).floorPolygon[0]).toEqual([0, 0]);
  expect(build([[0, 0], [1000, 0], [1000, 3], [0, 3]]).floorPolygon).toHaveLength(4);
  for (const polygon of [
    [[0, 0], [1000.01, 0], [1000.01, 3], [0, 3]],
    [[0, 0], [4, 0], [4, 4e11], [0, 4e11]],
  ] as [number, number][][]) {
    let error: unknown;
    try {
      build(polygon);
    } catch (e) {
      error = e;
    }
    expect((error as { getResponse: () => { code: string; details: { code: string }[] } }).getResponse()).toMatchObject({
      code: 'POLYGON_INVALID', details: [{ code: 'POLYGON_TOO_LARGE' }],
    });
  }
});
it('remove purges the room\'s object crops after the soft delete (M9-1b3)', async () => {
  const order: string[] = [];
  prisma.$transaction.mockImplementation(async () => { order.push('delete'); return []; });
  objectCrops.purgeRoomBestEffort.mockImplementation(async () => { order.push('purge'); });
  tx.room.findFirst.mockResolvedValue(record);
  await service.remove('owner', 'room');
  expect(order).toEqual(['delete', 'purge']);
  expect(objectCrops.purgeRoomBestEffort).toHaveBeenCalledWith('owner', 'room');
});

// M9-1c: server-owned generatedModel on a captured object.
const GEN_KEY = 'gen/0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002.glb';
const generatedSofa = {
  id: 'sofa', category: 'seating.sofa', width: 2, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
  visible: true, userCorrected: false, generatedModel: { key: GEN_KEY, source: 'SAM3D', fit: 'UNIFORM' },
};
const genRecord = () => ({ ...record, document: { ...document, capturedObjects: [generatedSofa] } });
const storedDocument = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data.document as { capturedObjects: { generatedModel?: unknown }[] };

it('returns generatedModel.url built from the public asset URL, key kept, nothing stored', async () => {
  (service as unknown as { storage: unknown }).storage = { publicUrlFor: (key: string) => `http://assets.test/b/${key}` };
  tx.room.findFirst.mockResolvedValue(genRecord());
  const view = await service.getOwned('owner', 'room');
  expect(view.document.capturedObjects[0]?.generatedModel).toEqual({ key: GEN_KEY, source: 'SAM3D', fit: 'UNIFORM', url: `http://assets.test/b/${GEN_KEY}` });
  expect(genRecord().document.capturedObjects[0]?.generatedModel).not.toHaveProperty('url');
});
it('retype to another category drops generatedModel; the same category keeps it; unrelated PATCH keeps it', async () => {
  tx.room.findFirst.mockResolvedValue(genRecord());
  await service.retypeCapturedObject('owner', 'room', 'sofa', 'seating.chair');
  expect(storedDocument().capturedObjects[0]).not.toHaveProperty('generatedModel');
  tx.room.updateMany.mockClear();
  await service.retypeCapturedObject('owner', 'room', 'sofa', 'seating.sofa');
  expect(tx.room.updateMany).not.toHaveBeenCalled(); // unchanged category is a no-op that keeps the object as stored
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect(storedDocument().capturedObjects[0]?.generatedModel).toEqual({ key: GEN_KEY, source: 'SAM3D', fit: 'UNIFORM' });
});
it('share copy and template creation drop captured objects, so generatedModel never leaves the owner', async () => {
  const persisted: { capturedObjects: unknown[] }[] = [];
  tx.room.create.mockImplementation(async ({ data }) => { persisted.push(data.document); return { ...record, ...data }; });
  await service.copyDocument(tx as never, 'other', { ...genRecord(), name: 'n' } as never, new Map());
  tx.room.findFirst.mockResolvedValue({ ...genRecord(), isTemplate: true, templateKey: 'k' });
  await service.createFromTemplate('owner', { templateKey: 'k' } as never);
  expect(persisted).toHaveLength(2);
  for (const doc of persisted) expect(doc.capturedObjects).toEqual([]);
});
