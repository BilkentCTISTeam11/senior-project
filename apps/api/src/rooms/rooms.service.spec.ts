import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertOpeningIdsNotReserved, assertOpeningKinds, captureStructureIds, RoomsService, withoutOpeningKinds } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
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
  design: { aggregate: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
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
      { provide: EntitlementsService, useValue: { assertUser: vi.fn(), assertRoomCreate: vi.fn() } },
      { provide: HomesService, useValue: homes },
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
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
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
it('P3-quota: create checks the room quota inside the write transaction (before the room insert); intoLiveHome skips it', async () => {
  const assertRoomCreate = vi.fn();
  (service as unknown as { entitlements: unknown }).entitlements = { assertUser: vi.fn(), assertRoomCreate };
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  const dto = { name: 'capture', consent: true, consentVersion: 3, floorPolygon: document.floorPolygon, ceilingHeight: 3, openings: [], capturedObjects: [] };
  let inTransaction = false;
  prisma.$transaction.mockImplementation(async (fn) => { inTransaction = true; try { return await fn(tx); } finally { inTransaction = false; } });
  const insideTransaction: boolean[] = [];
  const insertsBefore: number[] = [];
  assertRoomCreate.mockImplementation(async () => { insideTransaction.push(inTransaction); insertsBefore.push(tx.room.create.mock.calls.length); });
  await service.createCapture('owner', dto);
  expect(insideTransaction).toEqual([true]);
  expect(insertsBefore).toEqual([0]); // the check runs before the room insert
  expect(assertRoomCreate).toHaveBeenCalledTimes(1);
  expect(assertRoomCreate).toHaveBeenCalledWith('owner', tx);
  // A caller's transaction is reused (no nested one) and the option skips the check.
  prisma.$transaction.mockClear();
  await service.createCaptureInTx(tx as never, 'owner', dto as never, { withHome: false, intoLiveHome: true });
  expect(assertRoomCreate).toHaveBeenCalledTimes(1);
  await service.createCaptureInTx(tx as never, 'owner', dto as never, { withHome: false });
  expect(assertRoomCreate).toHaveBeenCalledTimes(2);
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
it('P3-quota: a refused quota check writes no room', async () => {
  const refuse = new Error('QUOTA');
  (service as unknown as { entitlements: unknown }).entitlements = { assertUser: vi.fn(), assertRoomCreate: vi.fn(async () => { throw refuse; }) };
  await expect(service.createRect('owner', { name: 'r', width: 3, depth: 4, ceilingHeight: 2.6 } as never)).rejects.toBe(refuse);
  expect(tx.room.create).not.toHaveBeenCalled();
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
describe('createCapture captureQuality (M9-7b S2): kept for a DETECTOR box, dropped silently otherwise', () => {
  const quality = { v: 1, score: 0.8, n: 12, size: { w: 'MEASURED', h: 'CLAMPED', d: 'DEFAULT' }, facing: 'NONE' };
  const body = (objects: Record<string, unknown>[]) => ({
    name: 'capture', consent: true, consentVersion: 3, floorPolygon: document.floorPolygon, ceilingHeight: 3, openings: [],
    capturedObjects: objects.map((o) => ({ category: 'seating.armchair', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true, ...o })),
  });
  const stored = () => (tx.room.create.mock.calls.at(-1)![0].data.document as { capturedObjects: { source?: string; captureQuality?: unknown }[] }).capturedObjects;
  beforeEach(() => {
    tx.userConsent.findMany.mockResolvedValue([]);
    tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
    prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  });
  it('a well-formed v1 value on a DETECTOR box is stored with it', async () => {
    await service.createCapture('owner', body([{ source: 'DETECTOR', captureQuality: quality }]) as never);
    expect(stored()[0]!.captureQuality).toEqual(quality);
  });
  it('a malformed value, a future version, and a value on a RoomPlan, manual or user-corrected object are dropped silently (the scan still saves)', async () => {
    const cases = [
      { source: 'DETECTOR', captureQuality: { ...quality, v: 2 } }, { source: 'DETECTOR', captureQuality: { v: 1 } }, { source: 'DETECTOR', captureQuality: 'x' },
      { source: 'ROOMPLAN', captureQuality: quality }, { source: 'MANUAL', captureQuality: quality }, { source: 'DETECTOR', userCorrected: true, captureQuality: quality }, { captureQuality: quality },
    ];
    for (const c of cases) {
      await expect(service.createCapture('owner', body([c]) as never), JSON.stringify(c)).resolves.toBeTruthy();
      expect(stored()[0], JSON.stringify(c)).not.toHaveProperty('captureQuality');
    }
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
  // Review 2 item 6 (was: no transaction at all): the rename is one short transaction that takes the home lock first, so
  // `homes.updated_at` (the massing ETag's version) follows a name that a home without a name of its own displays. Still no CAS, no document parse.
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(homes.lockRoomHome).toHaveBeenCalledWith(tx, 'room');
  expect(homes.lockRoomHome.mock.invocationCallOrder[0]).toBeLessThan(tx.room.updateMany.mock.invocationCallOrder[0]!);
  expect(homes.afterRoomDocument).not.toHaveBeenCalled();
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

// ───────────── P3-2g §5.2: interior-wall openings on the capture path and on PATCH ─────────────
const hostWall = { kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: Math.PI / 2 };
const hostDoor = { type: 'DOOR' as const, width: 0.8, height: 2, offset: 0.5 };

it('P3-2g: captureStructureIds remaps every structure id and each structureId old → new', () => {
  const { structures, structureOpenings } = captureStructureIds(
    [{ ...hostWall, id: 'w-0' }, { ...hostWall, id: 'w-1', x: 3 }],
    [{ ...hostDoor, structureId: 'w-1' }, { ...hostDoor, structureId: 'w-0', id: 'so-1' }],
  );
  const ids = (structures as { id: string }[]).map((s) => s.id);
  expect(ids).toHaveLength(2);
  expect(ids).not.toContain('w-0');
  expect(new Set(ids).size).toBe(2);
  expect(structureOpenings.map((o) => o.structureId)).toEqual([ids[1], ids[0]]);
  // The id stays for buildStructureOpenings to ignore (no stored opening on a new room).
  expect(structureOpenings[1]).toMatchObject({ id: 'so-1', type: 'DOOR', offset: 0.5 });
});

it('P3-2g: captureStructureIds maps an unknown or duplicate local id to an id no structure has', () => {
  const unknown = captureStructureIds([{ ...hostWall, id: 'w-0' }], [{ ...hostDoor, structureId: 'w-9' }]);
  const ids = new Set((unknown.structures as { id: string }[]).map((s) => s.id));
  expect(unknown.structureOpenings[0]!.structureId).not.toBe('w-9');
  expect(ids.has(unknown.structureOpenings[0]!.structureId)).toBe(false);
  // A duplicate local id fails the whole mapping: no opening can land on the wrong wall.
  const duplicate = captureStructureIds(
    [{ ...hostWall, id: 'w-0' }, { ...hostWall, id: 'w-0', x: 3 }, { ...hostWall, id: 'w-1', x: 1 }],
    [{ ...hostDoor, structureId: 'w-0' }, { ...hostDoor, structureId: 'w-1' }],
  );
  const duplicateIds = new Set((duplicate.structures as { id: string }[]).map((s) => s.id));
  expect(duplicateIds.size).toBe(3);
  for (const o of duplicate.structureOpenings) expect(duplicateIds.has(o.structureId)).toBe(false);
});

it('P3-2g: captureStructureIds passes malformed values through like captureIds', () => {
  expect(captureStructureIds(undefined, [])).toEqual({ structures: [], structureOpenings: [] });
  expect(captureStructureIds('oops', []).structures).toBe('oops');
  const mixed = captureStructureIds([null, 7, ['x'], { ...hostWall, id: 3 }], [{ ...hostDoor, structureId: '3' }]);
  const [a, b, c, d] = mixed.structures as unknown[];
  expect([a, b, c]).toEqual([null, 7, ['x']]);
  expect(typeof (d as { id: unknown }).id).toBe('string');
  expect(mixed.structureOpenings[0]!.structureId).not.toBe((d as { id: string }).id);
});

it('P3-2g: a capture keeps structure-opening kind and confidence, with the remapped host', async () => {
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  await service.createCaptureInTx(tx as never, 'owner', {
    name: 'scan',
    ceilingHeight: 3,
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [],
    capturedObjects: [],
    consent: true,
    consentVersion: 3,
    structures: [{ ...hostWall, id: 'w-0' }],
    structureOpenings: [{ ...hostDoor, id: 'so-0', structureId: 'w-0', kind: 'SLIDING_DOOR', captureConfidence: 'low' }],
  });
  const written = tx.room.create.mock.calls[0]?.[0].data.document;
  expect(written.structures).toHaveLength(1);
  expect(written.structureOpenings).toEqual([
    expect.objectContaining({ structureId: written.structures[0].id, kind: 'SLIDING_DOOR', captureConfidence: 'low' }),
  ]);
  expect(written.structureOpenings[0].id).not.toBe('so-0');
});

it('P3-2g-g: a capture with a plain WALL structure and no structureOpenings saves the wall', async () => {
  tx.userConsent.findMany.mockResolvedValue([]);
  tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
  await service.createCaptureInTx(tx as never, 'owner', {
    name: 'scan',
    ceilingHeight: 3,
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [],
    capturedObjects: [],
    consent: true,
    consentVersion: 3,
    structures: [{ ...hostWall, id: 'w-0' }],
  });
  const written = tx.room.create.mock.calls[0]?.[0].data.document;
  expect(written.structures).toEqual([expect.objectContaining({ kind: 'WALL', width: 3, depth: 0.1 })]);
  expect(written.structures[0].id).not.toBe('w-0');
  expect(written.structureOpenings ?? []).toEqual([]);
  expect(RoomDocumentSchema.safeParse(written).success).toBe(true);
});

it('P3-2g: a capture with an unknown structureId fails with STRUCTURE_OPENING_HOST before any write', async () => {
  tx.userConsent.findMany.mockResolvedValue([]);
  await expect(service.createCaptureInTx(tx as never, 'owner', {
    name: 'scan',
    ceilingHeight: 3,
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [],
    capturedObjects: [],
    consent: true,
    consentVersion: 3,
    structures: [{ ...hostWall, id: 'w-0' }],
    structureOpenings: [{ ...hostDoor, structureId: 'w-1' }],
  })).rejects.toMatchObject({
    response: { code: 'STRUCTURE_OPENING_INVALID', details: [expect.objectContaining({ code: 'STRUCTURE_OPENING_HOST' })] },
  });
  expect(tx.room.create).not.toHaveBeenCalled();
  expect(tx.userConsent.create).not.toHaveBeenCalled();
});

it('P3-2g: buildStructureOpenings keeps a fitting stored kind and the stored confidence by id (Map)', async () => {
  const stored = { structureId: 'w', width: 0.8, height: 2, sillHeight: 0, swing: 'NONE' as const };
  tx.room.findFirst.mockResolvedValue({
    ...record,
    document: RoomDocumentSchema.parse({
      ...document,
      structures: [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4, rotationY: Math.PI / 2 }],
      structureOpenings: [
        { ...stored, id: 'a', type: 'DOOR', offset: 0.2, kind: 'SLIDING_DOOR', captureConfidence: 'low' },
        { ...stored, id: 'b', type: 'DOOR', offset: 1.2, kind: 'SLIDING_DOOR', captureConfidence: 'medium' },
        { ...stored, id: 'c', type: 'OPENING', offset: 2.2, kind: 'PASSAGE' },
      ],
    }),
  });
  await service.update('owner', 'room', {
    structureOpenings: [
      { ...stored, id: 'a', type: 'DOOR', offset: 0.2, captureConfidence: 'high' }, // web-style: no kind → kept
      { ...stored, id: 'b', type: 'WINDOW', offset: 1.2, sillHeight: 0.9, height: 1 }, // SLIDING_DOOR no longer fits
      { ...stored, id: 'c', type: 'OPENING', offset: 2.2, kind: 'PASSAGE' },
      { ...stored, id: 'new', type: 'DOOR', offset: 3, kind: 'DOOR', captureConfidence: 'high' }, // new id: no confidence
    ],
  });
  const written = tx.room.updateMany.mock.calls[0]?.[0].data.document.structureOpenings as Record<string, unknown>[];
  expect(written.map((o) => [o.kind, o.captureConfidence])).toEqual([
    ['SLIDING_DOOR', 'low'],
    [undefined, 'medium'],
    ['PASSAGE', undefined],
    ['DOOR', undefined],
  ]);
  expect(written.slice(0, 3).map((o) => o.id)).toEqual(['a', 'b', 'c']);
  expect(written[1]).not.toHaveProperty('kind');
  expect(written[3]!.id).not.toBe('new');
});

it('P3-2g: a structure-opening kind that does not fit its type is OPENING_KIND_INVALID with list', async () => {
  tx.room.findFirst.mockResolvedValue({
    ...record,
    document: RoomDocumentSchema.parse({ ...document, structures: [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4 }] }),
  });
  await expect(service.update('owner', 'room', {
    structureOpenings: [{ structureId: 'w', type: 'WINDOW', width: 0.8, height: 1, sillHeight: 1, offset: 0.5, kind: 'PASSAGE' }],
  })).rejects.toMatchObject({
    response: { code: 'OPENING_KIND_INVALID', details: [{ list: 'structureOpenings', index: 0, kind: 'PASSAGE', type: 'WINDOW' }] },
  });
  expect(tx.room.updateMany).not.toHaveBeenCalled();
  expect(() => assertOpeningKinds([{ type: 'DOOR', kind: 'PASSAGE' }])).toThrow(
    expect.objectContaining({ response: expect.objectContaining({ details: [{ list: 'openings', index: 0, kind: 'PASSAGE', type: 'DOOR' }] }) }),
  );
  expect(() => assertOpeningKinds([{ type: 'DOOR', kind: 'DOOR' }], [{ type: 'OPENING', kind: 'PASSAGE' }])).not.toThrow();
});

it('P3-2g: withoutOpeningKinds strips kind and confidence from structure openings too', () => {
  const doc = RoomDocumentSchema.parse({
    ...document,
    openings: [{ id: 'o', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2, offset: 0.5, kind: 'SLIDING_DOOR', captureConfidence: 'low' }],
    structures: [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4 }],
    structureOpenings: [{ id: 'so', structureId: 'w', type: 'DOOR', width: 0.8, height: 2, offset: 0.5, kind: 'DOOR', captureConfidence: 'high' }],
  });
  const stripped = withoutOpeningKinds(doc);
  expect(stripped.openings[0]).not.toHaveProperty('kind');
  expect(stripped.openings[0]).not.toHaveProperty('captureConfidence');
  expect(stripped.structureOpenings?.[0]).not.toHaveProperty('kind');
  expect(stripped.structureOpenings?.[0]).not.toHaveProperty('captureConfidence');
  expect(stripped.structureOpenings?.[0]).toMatchObject({ id: 'so', structureId: 'w', offset: 0.5 });
  expect(withoutOpeningKinds(RoomDocumentSchema.parse(document))).not.toHaveProperty('structureOpenings');
});

it('P3-2g: a kind-only structure-opening PATCH does not re-queue the capture check', async () => {
  const door = { id: 'so', structureId: 'w', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const };
  tx.room.findFirst.mockResolvedValue({
    ...record,
    document: RoomDocumentSchema.parse({ ...document, structures: [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4 }], structureOpenings: [door] }),
  });
  await service.update('owner', 'room', { structureOpenings: [{ ...door, kind: 'SLIDING_DOOR' }] });
  expect(tx.room.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('captureStatus');
  expect(tx.room.updateMany.mock.calls[0]?.[0].data.document.structureOpenings[0]).toMatchObject({ id: 'so', kind: 'SLIDING_DOOR' });
});

it('P3-2g-f: the review sheet re-sends structures with a kind-only edit (no re-queue); a removed wall re-queues', async () => {
  const door = { id: 'so', structureId: 'w', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' as const, captureConfidence: 'medium' as const };
  const passage = { id: 'sp', structureId: 'w2', type: 'OPENING' as const, width: 0.6, height: 2, sillHeight: 0, offset: 0.2, swing: 'NONE' as const, captureConfidence: 'high' as const };
  const structures = [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4 }, { ...hostWall, id: 'w2', x: 1, z: 2, width: 2 }];
  tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, structures, structureOpenings: [door, passage] }) });
  const resend = ({ captureConfidence: _c, ...o }: typeof door | typeof passage) => o;
  // The mobile body: both lists together, ids re-sent, no confidence; only the door's kind changes (confirmed as DOOR).
  await service.update('owner', 'room', {
    openings: [], structures, structureOpenings: [{ ...resend(door), kind: 'DOOR' }, resend(passage)], baseUpdatedAt: record.updatedAt.toISOString(),
  });
  const data = tx.room.updateMany.mock.calls[0]?.[0].data;
  expect(data).not.toHaveProperty('captureStatus');
  expect(queue.add).not.toHaveBeenCalled();
  expect(data.document.structures.map((s: { id: string }) => s.id)).toEqual(['w', 'w2']);
  expect(data.document.structureOpenings).toEqual([
    expect.objectContaining({ id: 'so', kind: 'DOOR', captureConfidence: 'medium' }),
    expect.objectContaining({ id: 'sp', captureConfidence: 'high' }),
  ]);
  // Removing w (with its door) is a geometry change.
  await service.update('owner', 'room', { openings: [], structures: [structures[1]!], structureOpenings: [resend(passage)] });
  expect(tx.room.updateMany.mock.calls[1]?.[0].data).toMatchObject({ captureStatus: 'PENDING' });
  expect(tx.room.updateMany.mock.calls[1]?.[0].data.document.structures.map((s: { id: string }) => s.id)).toEqual(['w2']);
  expect(queue.add).toHaveBeenCalledTimes(1);
});

it('P3-2g-f: an interior kind chip that changes the swing (swinging door → SLIDING_DOOR, swing NONE) re-queues, as for outer openings', async () => {
  const door = { id: 'so', structureId: 'w', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' as const };
  const structures = [{ ...hostWall, id: 'w', x: 2, z: 2, width: 4 }];
  tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, structures, structureOpenings: [door] }) });
  // What `structureOpeningWithKind(door, 'SLIDING_DOOR')` sends: the kind and swing NONE.
  await service.update('owner', 'room', { openings: [], structures, structureOpenings: [{ ...door, kind: 'SLIDING_DOOR', swing: 'NONE' }] });
  const data = tx.room.updateMany.mock.calls[0]?.[0].data;
  expect(data).toMatchObject({ captureStatus: 'PENDING' });
  expect(data.document.structureOpenings[0]).toMatchObject({ id: 'so', kind: 'SLIDING_DOOR', swing: 'NONE' });
  expect(queue.add).toHaveBeenCalledTimes(1);
});

describe('P3-2g-f part C: capturedObjectVisibility and structure ids', () => {
  const cabinet = { id: 'cab', category: 'kitchen.tall_cabinet', width: 1.2, depth: 0.6, height: 2.2, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  const shelf = { ...cabinet, id: 'shelf', category: 'storage.shelf', position: { x: 3, y: 0, z: 2 }, visible: false };
  const withObjects = () => tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, capturedObjects: [cabinet, shelf] }) });
  const written = (call = 0) => tx.room.updateMany.mock.calls[call]?.[0].data;

  it('hides and shows objects in the one update: same 409 guard, PENDING and one enqueue', async () => {
    withObjects();
    await service.update('owner', 'room', {
      capturedObjectVisibility: [{ id: 'cab', visible: false }, { id: 'shelf', visible: true }], baseUpdatedAt: record.updatedAt.toISOString(),
    });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.room.updateMany.mock.calls[0]?.[0].where).toMatchObject({ id: 'room', updatedAt: record.updatedAt });
    const objects = written().document.capturedObjects;
    expect(objects.map((o: { id: string; visible: boolean }) => [o.id, o.visible])).toEqual([['cab', false], ['shelf', true]]);
    // Never deleted, nothing else changes.
    expect(objects[0]).toMatchObject({ category: 'kitchen.tall_cabinet', width: 1.2 });
    expect(written()).toMatchObject({ captureStatus: 'PENDING' });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
  it('the same visibility as stored changes no fingerprint and queues nothing', async () => {
    withObjects();
    await service.update('owner', 'room', { capturedObjectVisibility: [{ id: 'cab', visible: true }] });
    expect(written()).not.toHaveProperty('captureStatus');
    expect(queue.add).not.toHaveBeenCalled();
  });
  it('an unknown object id is a 400 CAPTURED_OBJECT_NOT_FOUND before any write', async () => {
    withObjects();
    await expect(service.update('owner', 'room', { capturedObjectVisibility: [{ id: 'cab', visible: false }, { id: 'ghost', visible: false }] }))
      .rejects.toMatchObject({ status: 400, response: { code: 'CAPTURED_OBJECT_NOT_FOUND', details: { ids: ['ghost'] } } });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });
  it('a wall plus hiding its object is one PATCH: structures and visibility written together, enqueued once', async () => {
    withObjects();
    const wall = { id: 'new-wall', kind: 'WALL', shape: 'RECT', x: 1, z: 1, width: 1.2, depth: 0.5, rotationY: 0 };
    await service.update('owner', 'room', { structures: [wall], structureOpenings: [], openings: [], capturedObjectVisibility: [{ id: 'cab', visible: false }] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
    // Merge with CV3-01a: an id that names no structure of this room is minted (see rooms.wall-ids.spec 'structure ids').
    expect(written().document.structures).toEqual([expect.objectContaining({ width: 1.2, depth: 0.5 })]);
    expect(written().document.structures[0].id).not.toBe('new-wall');
    expect(written().document.capturedObjects[0]).toMatchObject({ id: 'cab', visible: false });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
  // Merge with CV3-01a: on update a repeated (or unknown) structure id is minted, never refused, so only the capture path still
  // answers 400 STRUCTURE_ID_DUPLICATE (its local ids are mapped to new ids, where a repeat would attach an opening to the wrong wall).
  it('a repeated structure id on update keeps the first and mints the second; on capture it is a 400 STRUCTURE_ID_DUPLICATE', async () => {
    const wall = { ...hostWall, id: 'w', x: 2, z: 2, width: 2 };
    tx.room.findFirst.mockResolvedValue({ ...record, document: { ...document, structures: [wall] } });
    await service.update('owner', 'room', { structures: [wall, { ...wall, x: 1 }] });
    const ids = written().document.structures.map((s: { id: string }) => s.id);
    expect(ids[0]).toBe('w');
    expect(ids[1]).not.toBe('w');
    tx.room.updateMany.mockClear();
    tx.userConsent.findMany.mockResolvedValue([]);
    await expect(service.createCaptureInTx(tx as never, 'owner', {
      name: 'scan', ceilingHeight: 3, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [], consent: true, consentVersion: 3,
      structures: [{ ...hostWall, id: 'w-0' }, { ...hostWall, id: 'w-0', x: 1 }],
    })).rejects.toMatchObject({ response: { code: 'STRUCTURE_ID_DUPLICATE' } });
    expect(tx.room.create).not.toHaveBeenCalled();
  });
  it('a stored room with legacy duplicate structure ids can still be renamed and get an openings-only PATCH', async () => {
    const wall = { ...hostWall, id: 'w', x: 2, z: 2, width: 2 };
    const legacy = { ...document, structures: [wall, { ...wall, x: 1 }] };
    tx.room.findFirst.mockResolvedValue({ ...record, document: legacy });
    await service.update('owner', 'room', { name: 'renamed' });
    await service.update('owner', 'room', { openings: [{ wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, offset: 0.2 }] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(2);
    expect(written(1).document.structures.map((s: { id: string }) => s.id)).toEqual(['w', 'w']);
    // Re-sending them heals the duplicate: the first keeps its id, the repeat is minted a new one.
    await service.update('owner', 'room', { structures: legacy.structures });
    const healed = written(2).document.structures.map((s: { id: string }) => s.id);
    expect(healed[0]).toBe('w');
    expect(healed[1]).not.toBe('w');
  });
});
describe('LV-5c: ceiling step in the room document', () => {
  const step = { id: 'step', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3, polygon: [[0, 0], [4, 4], [0, 4]], split: { a: [0, 0], b: [4, 4], side: 1 } };
  const withStep = () => tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, ceilingAreas: [step] }) });
  const writtenDocument = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data.document;
  const sorted = (poly: number[][]) => [...poly].sort((p, q) => p[0]! - q[0]! || p[1]! - q[1]!);

  it('re-derives the region when only a wall changes and keeps the line fixed', async () => {
    withStep();
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [3, 0], [3, 4], [0, 4]] });
    const area = writtenDocument().ceilingAreas[0];
    expect(area.split).toEqual(step.split);
    expect(sorted(area.polygon)).toEqual(sorted([[0, 0], [3, 3], [3, 4], [0, 4]]));
    expect([area.x, area.z, area.width, area.depth]).toEqual([0, 0, 3, 4]);
  });

  it('shifts the outline and the line with a new polygon origin', async () => {
    withStep();
    await service.update('owner', 'room', { floorPolygon: [[5, 6], [9, 6], [9, 10], [5, 10]] });
    const area = writtenDocument().ceilingAreas[0];
    expect(area.split).toEqual(step.split);
    expect(sorted(area.polygon)).toEqual(sorted(step.polygon));
  });

  it('keeps the stored step for a stale rectangle, but an explicit empty list removes it', async () => {
    withStep();
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 4, depth: 4.0005, elevation: 0.3 }] });
    expect(writtenDocument().ceilingAreas[0].split).toEqual(step.split);
    withStep();
    await service.update('owner', 'room', { ceilingAreas: [] });
    expect(writtenDocument().ceilingAreas).toEqual([]);
    withStep();
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 3, depth: 4, elevation: 0.3 }] });
    expect(writtenDocument().ceilingAreas[0].split).toBeUndefined();
  });

  it('keeps the step of a room with millimetre sides when a stale client re-sends the rectangle rounded to centimetres', async () => {
    const mmStep = {
      id: 'step', x: 0, z: 0, width: 4.237, depth: 3.512, elevation: 0.3,
      polygon: [[0, 0], [4.237, 3.512], [0, 3.512]], split: { a: [0, 0], b: [4.237, 3.512], side: 1 },
    };
    const withMmStep = () =>
      tx.room.findFirst.mockResolvedValue({
        ...record,
        document: RoomDocumentSchema.parse({ ...document, floorPolygon: [[0, 0], [4.237, 0], [4.237, 3.512], [0, 3.512]], ceilingAreas: [mmStep] }),
      });
    withMmStep();
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 4.24, depth: 3.51, elevation: 0.3 }] });
    expect(writtenDocument().ceilingAreas[0].split).toEqual(mmStep.split);
    expect(writtenDocument().ceilingAreas[0].polygon).toBeDefined();
    // A real edit of a whole centimetre from the rounded value does not keep the split.
    withMmStep();
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 3.24, depth: 3.51, elevation: 0.3 }] });
    expect(writtenDocument().ceilingAreas[0].split).toBeUndefined();
  });

  it('keeps the step in both frames when the incoming polygon has a minimum corner other than (0, 0)', async () => {
    // (a) the client translated everything: polygon and stale rectangle both moved by (10, 20).
    withStep();
    await service.update('owner', 'room', {
      floorPolygon: [[10, 20], [14, 20], [14, 24], [10, 24]],
      ceilingAreas: [{ id: 'step', x: 10, z: 20, width: 4, depth: 4, elevation: 0.3 }],
    });
    let area = writtenDocument().ceilingAreas[0];
    expect(area.split).toEqual({ a: [0, 0], b: [4, 4], side: 1 });
    expect([area.x, area.z]).toEqual([0, 0]);
    // (b) the polygon was edited in place so its minimum corner is (-0.5, 0); the stale rectangle is unchanged.
    withStep();
    await service.update('owner', 'room', {
      floorPolygon: [[-0.5, 0], [4.5, 0], [4.5, 4], [-0.5, 4]],
      ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3 }],
    });
    area = writtenDocument().ceilingAreas[0];
    expect(area.split).toEqual({ a: [0.5, 0], b: [4.5, 4], side: 1 });
  });

  it('rejects a step line that no longer crosses the room with CEILING_SPLIT_INVALID', async () => {
    withStep();
    await expect(service.update('owner', 'room', { floorPolygon: [[0, 0], [1, 0], [1, 0.2], [0, 0.2]] })).rejects.toMatchObject({
      response: { code: 'CEILING_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_SPLIT_INVALID' })]) },
    });
  });

  it('LV-8a: a second ceiling area is accepted now that the cap is 64 (it was refused at 1 before the API step)', async () => {
    await service.update('owner', 'room', { ceilingAreas: [{ ...step, id: 'a' }, { ...step, id: 'b' }] });
    expect(writtenDocument().ceilingAreas.map((a: { id: string }) => a.id)).toEqual(['a', 'b']);
  });

  it('rejects a free polygon whose rectangle is not its bounding box', async () => {
    await expect(
      service.update('owner', 'room', {
        ceilingAreas: [{ id: 'p', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3, polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] }],
      }),
    ).rejects.toMatchObject({ response: { details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_POLYGON_INVALID' })]) } });
  });
});
describe('LV-5e: ceiling transition in the room document', () => {
  const rectArea = { id: 'drop', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 };
  const chamfer = { kind: 'CHAMFER', run: 0.5 };
  const stored = (extra: Record<string, unknown>) =>
    tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, ...extra }) });
  const written = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data.document;
  const step = { id: 'step', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3, polygon: [[0, 0], [4, 4], [0, 4]], split: { a: [0, 0], b: [4, 4], side: 1 } };

  it('strips transition: null from an area before parsing, so the document has no key', async () => {
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, transition: null }] });
    expect(written().ceilingAreas[0]).not.toHaveProperty('transition');
  });

  it('keeps the stored transition for a rectangle payload without the key', async () => {
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, x: 1.0004 }] });
    expect(written().ceilingAreas[0].transition).toEqual(chamfer);
  });

  it('keeps the transition for the same id whatever the rectangle, but not for another id', async () => {
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, x: 1.01 }] });
    expect(written().ceilingAreas[0].transition).toEqual(chamfer);
    // A clearly different rectangle: the transition is kept and validation then decides.
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, x: 0.2, z: 0.3, width: 3, depth: 2.5 }] });
    expect(written().ceilingAreas[0]).toMatchObject({ x: 0.2, width: 3, transition: chamfer });
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await expect(
      service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, width: 0.8, depth: 0.8 }] }),
    ).rejects.toMatchObject({
      response: { code: 'CEILING_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' })]) },
    });
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, id: 'other' }] });
    expect(written().ceilingAreas[0]).not.toHaveProperty('transition');
  });

  it('keeps the transition of a millimetre-precise rectangle re-sent rounded to centimetres', async () => {
    const mm = { id: 'drop', x: 0.237, z: 0.512, width: 1.003, depth: 0.998, elevation: 0.3 };
    stored({ ceilingAreas: [{ ...mm, transition: { kind: 'CHAMFER', run: 0.2 } }] });
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'drop', x: 0.24, z: 0.51, width: 1, depth: 1, elevation: 0.3 }] });
    expect(written().ceilingAreas[0]).toMatchObject({ x: 0.24, width: 1, transition: { kind: 'CHAMFER', run: 0.2 } });
  });

  it('keeps the transition of a split area for an LV-5c payload (split + polygon) without the key', async () => {
    stored({ ceilingAreas: [{ ...step, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...step }] });
    expect(written().ceilingAreas[0].transition).toEqual(chamfer);
    expect(written().ceilingAreas[0].split).toEqual(step.split);
  });

  it('keeps the stored transition and rejects the save when a new elevation breaks the angle', async () => {
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await expect(service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, elevation: 0.04 }] })).rejects.toMatchObject({
      response: { code: 'CEILING_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' })]) },
    });
  });

  it('accepts a new elevation that still satisfies the angle, with the incoming elevation winning', async () => {
    stored({ ceilingAreas: [{ ...rectArea, transition: chamfer }] });
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, elevation: 0.2 }] });
    expect(written().ceilingAreas[0]).toMatchObject({ elevation: 0.2, transition: chamfer });
  });

  it('rejects an invalid run with a 400 schema error', async () => {
    await expect(
      service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0 } }] }),
    ).rejects.toMatchObject({ response: { code: 'CEILING_AREA_INVALID' } });
  });

  it('frame: keeps the stored transition whatever the width and elevation, and rejects a kept one that no longer fits', async () => {
    const frame = { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } };
    stored({ ceilingFrame: frame });
    await service.update('owner', 'room', { ceilingFrame: { width: 0.5, elevation: 0.2 } });
    expect(written().ceilingFrame.transition).toEqual({ kind: 'FULL' });
    stored({ ceilingFrame: frame });
    await service.update('owner', 'room', { ceilingFrame: { width: 0.6, elevation: 0.2 } });
    expect(written().ceilingFrame).toEqual({ width: 0.6, elevation: 0.2, transition: { kind: 'FULL' } });
    // A CHAMFER run that no longer fits the new (narrower) width is a 400, not a silent drop.
    const chamferFrame = { width: 0.6, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.5 } };
    stored({ ceilingFrame: chamferFrame });
    await expect(service.update('owner', 'room', { ceilingFrame: { width: 0.4, elevation: 0.2 } })).rejects.toMatchObject({
      response: { code: 'CEILING_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' })]) },
    });
  });

  it('frame: a millimetre-precise frame re-sent rounded to centimetres keeps its transition', async () => {
    stored({ ceilingFrame: { width: 0.304, elevation: 0.151, transition: { kind: 'FULL' } } });
    await service.update('owner', 'room', { ceilingFrame: { width: 0.3, elevation: 0.15 } });
    expect(written().ceilingFrame).toEqual({ width: 0.3, elevation: 0.15, transition: { kind: 'FULL' } });
  });

  it('frame: transition: null keeps the frame without a transition, ceilingFrame: null removes the frame', async () => {
    const frame = { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } };
    stored({ ceilingFrame: frame });
    await service.update('owner', 'room', { ceilingFrame: { width: 0.5, elevation: 0.2, transition: null } });
    expect(written().ceilingFrame).toEqual({ width: 0.5, elevation: 0.2 });
    stored({ ceilingFrame: frame });
    await service.update('owner', 'room', { ceilingFrame: null });
    expect(written().ceilingFrame).toBeUndefined();
  });

  it('a stale rectangle for a stored free-polygon area keeps the transition but not the polygon (LV-5c behaviour)', async () => {
    const tri = { id: 'tri', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3, polygon: [[1, 1], [3, 1], [1, 3]], transition: chamfer };
    stored({ ceilingAreas: [tri] });
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'tri', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 }] });
    expect(written().ceilingAreas[0].transition).toEqual(chamfer);
    expect(written().ceilingAreas[0].polygon).toBeUndefined();
  });

  it('strips extra keys inside transition', async () => {
    await service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, transition: { ...chamfer, extra: 1 } }] });
    expect(written().ceilingAreas[0].transition).toEqual(chamfer);
  });

  it('rejects a huge run with CEILING_TRANSITION_INVALID', async () => {
    await expect(
      service.update('owner', 'room', { ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 1e9 } }] }),
    ).rejects.toMatchObject({
      response: { code: 'CEILING_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' })]) },
    });
  });

  it('frame: transition: null wins even when the width differs', async () => {
    stored({ ceilingFrame: { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } } });
    await service.update('owner', 'room', { ceilingFrame: { width: 0.7, elevation: 0.2, transition: null } });
    expect(written().ceilingFrame).toEqual({ width: 0.7, elevation: 0.2 });
  });
});

it('caps the room extent at 1000 m on either axis (400 POLYGON_INVALID / POLYGON_TOO_LARGE), after the origin shift', () => {
  const build = (polygon: [number, number][]) =>
    (service as unknown as { buildDocument: (...args: unknown[]) => { document: { floorPolygon: [number, number][] } } }).buildDocument(
      'CONFIGURATOR_POLYGON', 'C', polygon, 2.6, [], [], [], [], undefined, [],
    ).document;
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

describe('LV-4m-2: raised side in the room document', () => {
  const raised = {
    id: 'up', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3,
    polygon: [[0, 0], [4, 4], [0, 4]], split: { a: [0, 0], b: [4, 4], side: 1 },
  };
  const withRaised = (extra: Record<string, unknown> = {}, area = raised) =>
    tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, raisedAreas: [area], ...extra }) });
  const written = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data.document;
  const sorted = (poly: number[][]) => [...poly].sort((p, q) => p[0]! - q[0]! || p[1]! - q[1]!);
  const mm = {
    id: 'up', x: 0, z: 0, width: 4.237, depth: 3.512, elevation: 0.3,
    polygon: [[0, 0], [4.237, 3.512], [0, 3.512]], split: { a: [0, 0], b: [4.237, 3.512], side: 1 },
  };
  const mmRoom = { floorPolygon: [[0, 0], [4.237, 0], [4.237, 3.512], [0, 3.512]] };

  it('derives the region from the split and replaces the client polygon and rectangle', async () => {
    await service.update('owner', 'room', {
      raisedAreas: [{ id: 'up', x: 0, z: 0, width: 1, depth: 1, elevation: 0.3, polygon: [[0, 0], [1, 0], [0, 1]], split: raised.split }],
    });
    const area = written().raisedAreas[0];
    expect(area.split).toEqual(raised.split);
    expect(sorted(area.polygon)).toEqual(sorted(raised.polygon));
    expect([area.x, area.z, area.width, area.depth]).toEqual([0, 0, 4, 4]);
  });

  it('rejects a line that does not cut the room with RAISED_SPLIT_INVALID in the raised-area error shape', async () => {
    await expect(
      service.update('owner', 'room', { raisedAreas: [{ ...raised, split: { a: [30, 30], b: [31, 31], side: 1 } }] }),
    ).rejects.toMatchObject({
      response: { code: 'RAISED_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'RAISED_SPLIT_INVALID' })]) },
    });
  });

  it('LV-8a: a free raised polygon (no split) is stored as sent; a rectangle that is not its bounding box is RAISED_POLYGON_INVALID', async () => {
    const triangle = { id: 'p', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3, polygon: [[0, 0], [4, 0], [0, 4]] };
    await service.update('owner', 'room', { raisedAreas: [triangle] });
    expect(written().raisedAreas[0]).toMatchObject({ polygon: triangle.polygon, x: 0, z: 0, width: 4, depth: 4 });
    expect(written().raisedAreas[0]).not.toHaveProperty('split');
    await expect(service.update('owner', 'room', { raisedAreas: [{ ...triangle, width: 2 }] })).rejects.toMatchObject({
      response: { details: expect.arrayContaining([expect.objectContaining({ code: 'RAISED_POLYGON_INVALID' })]) },
    });
  });

  it('re-derives when only a wall changes, and shifts the line with a new polygon origin', async () => {
    withRaised();
    await service.update('owner', 'room', { floorPolygon: [[0, 0], [3, 0], [3, 4], [0, 4]] });
    let area = written().raisedAreas[0];
    expect(area.split).toEqual(raised.split);
    expect(sorted(area.polygon)).toEqual(sorted([[0, 0], [3, 3], [3, 4], [0, 4]]));
    withRaised();
    await service.update('owner', 'room', { floorPolygon: [[5, 6], [9, 6], [9, 10], [5, 10]] });
    area = written().raisedAreas[0];
    expect(area.split).toEqual(raised.split);
    expect(sorted(area.polygon)).toEqual(sorted(raised.polygon));
    withRaised();
    await expect(service.update('owner', 'room', { floorPolygon: [[0, 0], [1, 0], [1, 0.2], [0, 0.2]] })).rejects.toMatchObject({
      response: { code: 'RAISED_AREA_INVALID', details: expect.arrayContaining([expect.objectContaining({ code: 'RAISED_SPLIT_INVALID' })]) },
    });
  });

  it('keeps the stored split for a stale rectangle, also rounded to centimetres, but not after a whole-cm edit', async () => {
    withRaised();
    await service.update('owner', 'room', { raisedAreas: [{ id: 'up', x: 0, z: 0, width: 4, depth: 4.0005, elevation: 0.3 }] });
    expect(written().raisedAreas[0].split).toEqual(raised.split);
    withRaised(mmRoom, mm);
    await service.update('owner', 'room', { raisedAreas: [{ id: 'up', x: 0, z: 0, width: 4.24, depth: 3.51, elevation: 0.3 }] });
    expect(written().raisedAreas[0].split).toEqual(mm.split);
    expect(written().raisedAreas[0].polygon).toBeDefined();
    withRaised(mmRoom, mm);
    await service.update('owner', 'room', { raisedAreas: [{ id: 'up', x: 0, z: 0, width: 3.24, depth: 3.51, elevation: 0.3 }] });
    expect(written().raisedAreas[0].split).toBeUndefined();
    withRaised();
    await service.update('owner', 'room', { raisedAreas: [] });
    expect(written().raisedAreas).toEqual([]);
  });

  it('keeps the split in both polygon frames', async () => {
    withRaised();
    await service.update('owner', 'room', {
      floorPolygon: [[10, 20], [14, 20], [14, 24], [10, 24]],
      raisedAreas: [{ id: 'up', x: 10, z: 20, width: 4, depth: 4, elevation: 0.3 }],
    });
    expect(written().raisedAreas[0].split).toEqual({ a: [0, 0], b: [4, 4], side: 1 });
    withRaised();
    await service.update('owner', 'room', {
      floorPolygon: [[-0.5, 0], [4.5, 0], [4.5, 4], [-0.5, 4]],
      raisedAreas: [{ id: 'up', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3 }],
    });
    expect(written().raisedAreas[0].split).toEqual({ a: [0.5, 0], b: [4.5, 4], side: 1 });
  });

  it('split: null makes a raised and a ceiling area a plain rectangle and bypasses the stale guard', async () => {
    withRaised();
    await service.update('owner', 'room', { raisedAreas: [{ id: 'up', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3, split: null }] });
    expect(written().raisedAreas[0].split).toBeUndefined();
    expect(written().raisedAreas[0].polygon).toBeUndefined();
    withRaised();
    await service.update('owner', 'room', { raisedAreas: [{ ...raised, split: null }] });
    expect(written().raisedAreas[0]).not.toHaveProperty('split');
    expect(written().raisedAreas[0]).not.toHaveProperty('polygon');
    const step = { ...raised, id: 'step', elevation: 0.3 };
    tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, ceilingAreas: [step] }) });
    await service.update('owner', 'room', { ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 4, depth: 4, elevation: 0.3, split: null }] });
    expect(written().ceilingAreas[0].split).toBeUndefined();
    expect(written().ceilingAreas[0].polygon).toBeUndefined();
  });
});

it('preserves an elevated sill omitted by an older client and accepts vertically separate openings', async () => {
  const elevated = { id: 'elevated', type: 'DOOR' as const, wallIndex: 0, width: 0.9, height: 1, sillHeight: 1.5, offset: 0.5, swing: 'NONE' as const };
  tx.room.findFirst.mockResolvedValue({ ...record, document: RoomDocumentSchema.parse({ ...document, openings: [elevated] }) });
  const { sillHeight: _omitted, ...oldClient } = elevated;
  await service.update('owner', 'room', { openings: [oldClient, { ...elevated, id: undefined, sillHeight: 0, offset: 0.5 }] });
  const written = tx.room.updateMany.mock.calls[0]?.[0].data.document.openings as { id: string; sillHeight: number }[];
  expect(written.find((o) => o.id === elevated.id)?.sillHeight).toBe(1.5);
  expect(written.find((o) => o.id !== elevated.id)?.sillHeight).toBe(0);
});

it('rejects partially overlapping aperture rectangles without expanding them', async () => {
  const door = { type: 'DOOR' as const, wallIndex: 0, width: 1, height: 1, offset: 0.5, sillHeight: 0, swing: 'NONE' as const };
  await expect(service.update('owner', 'room', { openings: [door, { ...door, offset: 1, sillHeight: 0.5 }] }))
    .rejects.toMatchObject({ response: { code: 'OPENING_OVERLAP' } });
  expect(tx.room.updateMany).not.toHaveBeenCalled();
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
it('M9-7b S2: a retype to another category deletes captureQuality; the same category and an unrelated PATCH keep it', async () => {
  const quality = { v: 1, score: 0.8, n: 12, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing: 'NONE' };
  const withQuality = () => ({ ...record, document: { ...document, capturedObjects: [{ ...generatedSofa, source: 'DETECTOR', captureQuality: quality }] } });
  tx.room.findFirst.mockResolvedValue(withQuality());
  await service.retypeCapturedObject('owner', 'room', 'sofa', 'seating.chair');
  expect(storedDocument().capturedObjects[0]).not.toHaveProperty('captureQuality');
  tx.room.updateMany.mockClear();
  tx.room.findFirst.mockResolvedValue(withQuality());
  await service.update('owner', 'room', { ceilingHeight: 2.8 });
  expect((storedDocument().capturedObjects[0] as { captureQuality?: unknown }).captureQuality).toEqual(quality);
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

describe('M9-4 matcher enqueue points (§3.2)', () => {
  const matcher = { onRoomSaved: vi.fn(async () => undefined) };
  const sofa = { id: '00000000-0000-4000-8000-000000000001', category: 'seating.sofa', width: 1, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  beforeEach(() => {
    matcher.onRoomSaved.mockClear();
    (service as unknown as { matcher: unknown }).matcher = matcher;
  });
  it('Save queues SIZE with the PHOTO fallback, after the capture check and after the transaction', async () => {
    let committed = false;
    tx.userConsent.findMany.mockResolvedValue([]);
    tx.room.create.mockImplementation(async ({ data }) => ({ ...record, ...data }));
    prisma.$transaction.mockImplementation(async (fn) => { const value = await fn(tx); committed = true; return value; });
    matcher.onRoomSaved.mockImplementation(async () => { expect(committed).toBe(true); });
    await service.createCapture('owner', { name: 'capture', consent: true, consentVersion: 3, floorPolygon: document.floorPolygon, ceilingHeight: 3, openings: [], capturedObjects: [] });
    expect(matcher.onRoomSaved).toHaveBeenCalledTimes(1);
    expect(matcher.onRoomSaved).toHaveBeenCalledWith(expect.any(String), { photoFallback: true });
  });
  it('a geometry edit and a retype of a capture room queue the matcher again (no fallback)', async () => {
    await service.update('owner', 'room', { ceilingHeight: 2.9 });
    expect(matcher.onRoomSaved).toHaveBeenCalledWith('room', {});
    matcher.onRoomSaved.mockClear();
    tx.room.findFirst.mockResolvedValue({ ...record, document: { ...document, capturedObjects: [sofa] } });
    await service.retypeCapturedObject('owner', 'room', sofa.id, 'seating.armchair');
    expect(matcher.onRoomSaved).toHaveBeenCalledWith('room', {});
  });
  it('a rename, an unchanged retype and a configurator room queue nothing', async () => {
    await service.update('owner', 'room', { name: 'renamed' });
    tx.room.findFirst.mockResolvedValue({ ...record, document: { ...document, capturedObjects: [sofa] } });
    await service.retypeCapturedObject('owner', 'room', sofa.id, 'seating.sofa');
    tx.room.findFirst.mockResolvedValue({ ...record, source: RoomSource.CONFIGURATOR_RECT, document: { ...document, source: 'CONFIGURATOR_RECT' } });
    await service.update('owner', 'room', { ceilingHeight: 2.8 });
    expect(matcher.onRoomSaved).not.toHaveBeenCalled();
  });
  it('deleting a room drops its match runs after the crop purge', async () => {
    const dropRoomRuns = vi.fn(async () => undefined);
    (service as unknown as { matcher: unknown }).matcher = { ...matcher, dropRoomRuns };
    tx.room.findFirst.mockResolvedValue(record);
    const original = prisma.room;
    prisma.room = { findFirst: vi.fn(async () => record) } as never;
    try {
      await service.remove('owner', 'room');
    } finally {
      prisma.room = original;
    }
    expect(dropRoomRuns).toHaveBeenCalledWith('room');
  });
  it('without a matcher (older constructions) saving still works', async () => {
    (service as unknown as { matcher: unknown }).matcher = undefined;
    await expect(service.update('owner', 'room', { ceilingHeight: 2.9 })).resolves.toBeTruthy();
  });
});

describe('M9-4 P3 detection summary (capture write, retention, exposure)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const matcher = { onRoomSaved: vi.fn(async () => undefined), summaryGate: vi.fn(async (): Promise<null | string> => null), dropRoomRuns: vi.fn(async () => undefined) };
  const sofaIn = { category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN', anchor: 'FLOOR', width: 2, depth: 0.9, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true };
  const body = (summary: unknown, objects: unknown[] = [sofaIn]) => ({
    name: 'capture', consent: true, consentVersion: 3, floorPolygon: document.floorPolygon, ceilingHeight: 3, openings: [], capturedObjects: objects, detectionSummary: summary,
  });
  const good = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 1, approx: false, items: [{ id: uuid(1), size: [0.4, 0.4], carrierIndex: 0, local: [0.3, 0.1] }] }] };
  const summaryWrites = () => tx.$executeRaw.mock.calls.filter((c) => String((c[0] as string[]).join('?')).includes('SET detection_summary'));
  const sqlOf = (c: unknown[]) => String((c[0] as string[]).join('?'));
  beforeEach(() => {
    matcher.summaryGate.mockResolvedValue(null);
    (service as unknown as { matcher: unknown }).matcher = matcher;
    consentState.isCurrent.mockResolvedValue(true);
    tx.userConsent.findMany.mockResolvedValue([]);
    tx.$queryRaw.mockResolvedValue([{ '?column?': 1 }]); // the in-transaction FOR SHARE re-checks (review S1) find the flag and the consent
    tx.room.create.mockImplementation(async ({ data }) => ({ ...record, id: 'new-room', ...data }));
    prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  });

  it('stores the resolved summary in the same transaction, carrier index mapped to the created object id, without touching updated_at', async () => {
    const view = await service.createCapture('owner', body(good) as never);
    const writes = summaryWrites();
    expect(writes).toHaveLength(1);
    const stored = JSON.parse(writes[0]![1] as string);
    expect(stored.lane[0].items[0]).toEqual({ id: uuid(1), size: [0.4, 0.4], carrierId: view.document.capturedObjects[0]!.id, local: [0.3, 0.1] });
    expect(String((writes[0]![0] as string[]).join('?'))).not.toContain('updated_at');
    expect(tx.room.update).not.toHaveBeenCalled(); // no Prisma update: it would bump updated_at behind the response
    expect(consentState.isCurrent).toHaveBeenCalledWith('owner', 'DETECTOR', tx);
    expect(consentState.count).not.toHaveBeenCalledWith('detection_summary_dropped', expect.anything());
    expect(JSON.stringify(view)).not.toContain('detection');
    expect(JSON.stringify(view)).not.toContain(uuid(1));
  });

  it('drops and counts (never a 400) when a gate fails: matcher off, no ROOM_DETECTOR, no matcher, no active DETECTOR consent', async () => {
    matcher.summaryGate.mockResolvedValueOnce('matcher_off');
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy();
    matcher.summaryGate.mockResolvedValueOnce('not_flagged');
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy();
    consentState.isCurrent.mockResolvedValueOnce(false);
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy(); // enforcement off but no DETECTOR row: isCurrent, not allows()
    (service as unknown as { matcher: unknown }).matcher = undefined;
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy();
    expect(summaryWrites()).toHaveLength(0);
    expect(consentState.allows).not.toHaveBeenCalledWith('owner', 'DETECTOR', expect.anything()); // no DETECTOR box in these bodies
    expect(consentState.count.mock.calls.filter((c) => c[0] === 'detection_summary_dropped').map((c) => c[1])).toEqual(['matcher_off', 'not_flagged', 'no_consent', 'no_matcher']);
    expect(tx.room.create).toHaveBeenCalledTimes(4); // every scan saved
  });

  it('a malformed or oversized summary still saves the room and is counted', async () => {
    for (const bad of ['text', 5, { version: 1, lane: 'x' }, { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 1, approx: false, items: Array.from({ length: 7 }, (_, i) => ({ id: uuid(i + 1), size: [0.4, 0.4] })) }] }]) {
      await expect(service.createCapture('owner', body(bad) as never)).resolves.toBeTruthy();
    }
    expect(summaryWrites()).toHaveLength(0);
    expect(consentState.count).toHaveBeenCalledTimes(4);
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_dropped', 'malformed');
    expect(tx.room.create).toHaveBeenCalledTimes(4);
  });

  it('a linked item counts nothing; an item that rounds to 0 mm is dropped alone and counted, the capture and the rest of the summary stay', async () => {
    await service.createCapture('owner', body(good) as never);
    expect(consentState.count).not.toHaveBeenCalledWith('detection_summary_unlinked', expect.anything(), expect.anything());
    const tiny = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 2, approx: false, items: [{ id: uuid(1), size: [0.0004, 0.4] }, { id: uuid(2), size: [0.4, 0.4] }] }] };
    await service.createCapture('owner', body(tiny) as never);
    const stored = JSON.parse(summaryWrites().at(-1)![1] as string);
    expect(stored.lane[0].items.map((i: { id: string }) => i.id)).toEqual([uuid(2)]);
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_items_dropped', 'size', 1);
  });

  it('six cushions (the phone limit) are stored, not rejected', async () => {
    const six = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 6, approx: false, items: Array.from({ length: 6 }, (_, i) => ({ id: uuid(i + 1), size: [0.4, 0.4] })) }] };
    await service.createCapture('owner', body(six) as never);
    expect(summaryWrites()).toHaveLength(1);
  });

  it('no summary sent (or null) touches nothing and counts nothing', async () => {
    await service.createCapture('owner', body(undefined) as never);
    await service.createCapture('owner', body(null) as never);
    expect(summaryWrites()).toHaveLength(0);
    expect(matcher.summaryGate).not.toHaveBeenCalled();
    expect(consentState.count).not.toHaveBeenCalled();
  });

  it('with the DETECTOR strip (no consent) the summary is dropped too: no consent, no carrier mix-up', async () => {
    consentState.allows.mockResolvedValue(false);
    consentState.isCurrent.mockResolvedValue(false);
    await service.createCapture('owner', body(good, [sofaIn, { ...sofaIn, source: 'DETECTOR' }]) as never);
    expect(summaryWrites()).toHaveLength(0);
  });

  it('a failed carrier check stores the item without carrier and offset', async () => {
    await service.createCapture('owner', body(good, [{ ...sofaIn, visible: false }]) as never);
    const stored = JSON.parse(summaryWrites()[0]![1] as string);
    expect(stored.lane[0].items[0]).toEqual({ id: uuid(1), size: [0.4, 0.4] });
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_unlinked', 'carrier', 1); // NIT 2: a geometry regression is visible
  });

  it('the home capture path (createCaptureInTx) stores it the same way', async () => {
    await service.createCaptureInTx(tx as never, 'owner', body(good) as never, { withHome: false, summaryGate: null });
    expect(summaryWrites()).toHaveLength(1);
  });

  it('S1: the account gate is decided before the transaction opens; inside it only isCurrent(..., tx) runs', async () => {
    const order: string[] = [];
    matcher.summaryGate.mockImplementation(async () => { order.push('gate'); return null; });
    prisma.$transaction.mockImplementation(async (fn) => { order.push('transaction'); return fn(tx); });
    consentState.isCurrent.mockImplementation(async () => { order.push('isCurrent'); return true; });
    await service.createCapture('owner', body(good) as never);
    expect(order).toEqual(['gate', 'transaction', 'isCurrent']);
    expect(matcher.summaryGate).toHaveBeenCalledTimes(1);
    expect(matcher.summaryGate).toHaveBeenCalledWith('owner');
    expect(summaryWrites()).toHaveLength(1);
  });

  it('S1: a caller that skipped decideSummaryGate fails closed (counted, the room still saves)', async () => {
    await service.createCaptureInTx(tx as never, 'owner', body(good) as never, { withHome: false });
    expect(summaryWrites()).toHaveLength(0);
    expect(matcher.summaryGate).not.toHaveBeenCalled();
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_dropped', 'gate_undecided');
  });

  it('S1: decideSummaryGate answers undefined without a summary, a code or null otherwise, and never asks without a matcher', async () => {
    expect(await service.decideSummaryGate('owner', body(undefined) as never)).toBeUndefined();
    expect(await service.decideSummaryGate('owner', body(null) as never)).toBeUndefined();
    expect(matcher.summaryGate).not.toHaveBeenCalled();
    expect(await service.decideSummaryGate('owner', body(good) as never)).toBeNull();
    (service as unknown as { matcher: unknown }).matcher = undefined;
    expect(await service.decideSummaryGate('owner', body(good) as never)).toBe('no_matcher');
  });

  it('S1: inside the transaction the flag and the DETECTOR consent are re-checked with a row lock (FOR SHARE); either one gone drops the summary and counts it', async () => {
    await service.createCapture('owner', body(good) as never);
    const locks = tx.$queryRaw.mock.calls.map(sqlOf).filter((q) => q.includes('FOR SHARE'));
    expect(locks).toHaveLength(2);
    expect(locks[0]).toMatch(/FROM users WHERE id = \? AND 'ROOM_DETECTOR' = ANY\(features\) FOR SHARE/);
    expect(locks[1]).toMatch(/FROM user_consents WHERE user_id = \? AND type = 'DETECTOR' AND withdrawn_at IS NULL FOR SHARE/);
    expect(summaryWrites()).toHaveLength(1);
    // the flag was removed after the pre-transaction gate
    tx.$queryRaw.mockImplementation(async (q: unknown) => (sqlOf([q]).includes('FROM users') ? [] : [{}]));
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy();
    // the consent was withdrawn after isCurrent read it
    tx.$queryRaw.mockImplementation(async (q: unknown) => (sqlOf([q]).includes('user_consents') ? [] : [{}]));
    await expect(service.createCapture('owner', body(good) as never)).resolves.toBeTruthy();
    expect(summaryWrites()).toHaveLength(1);
    expect(consentState.count.mock.calls.filter((c) => c[0] === 'detection_summary_dropped').map((c) => c[1])).toEqual(['not_flagged', 'no_consent']);
  });

  it('S2: a throwing summary UPDATE is rolled back to a savepoint, the room is still returned and the drop is counted write_failed', async () => {
    const order: string[] = [];
    tx.$executeRaw.mockImplementation(async (q: unknown) => {
      const sql = sqlOf([q]);
      if (sql.includes('lane_summary_sp') || sql.includes('SET detection_summary')) order.push(sql.replace(/\?.*$/, '').trim().split(' ').slice(0, 3).join(' '));
      if (sql.includes('SET detection_summary')) throw new Error('check constraint "rooms_detection_summary_size_check" violated: Failing row contains (secret document)');
      return 1;
    });
    const view = await service.createCapture('owner', body(good) as never);
    expect(view.id).toBe('new-room');
    expect(order).toEqual(['SAVEPOINT lane_summary_sp', 'UPDATE rooms SET', 'ROLLBACK TO SAVEPOINT']);
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_dropped', 'write_failed');
    expect(queue.add).toHaveBeenCalled(); // the post-commit capture check still runs
  });

  it('S2: a successful write releases its savepoint', async () => {
    const sqls: string[] = [];
    tx.$executeRaw.mockImplementation(async (q: unknown) => { sqls.push(sqlOf([q])); return 1; });
    await service.createCapture('owner', body(good) as never);
    const tail = sqls.filter((q) => q.includes('lane_summary_sp') || q.includes('SET detection_summary')).map((q) => q.split(' ').slice(0, 2).join(' '));
    expect(tail).toEqual(['SAVEPOINT lane_summary_sp', 'UPDATE rooms', 'RELEASE SAVEPOINT']);
  });

  it('S3: a summary of non-candidate rows only (hob, trash can) is not stored and is counted no_items', async () => {
    const only = { version: 1, lane: [{ cls: 'hob', key: 'appliances.hob', count: 1, approx: false, items: [{ id: uuid(1), size: [0.6, 0.5] }] }] };
    await service.createCapture('owner', body(only) as never);
    expect(summaryWrites()).toHaveLength(0);
    expect(consentState.count).toHaveBeenCalledWith('detection_summary_dropped', 'no_items');
  });

  it('remove() sets the column to NULL in the delete write', async () => {
    tx.room.findFirst.mockResolvedValue(record);
    const original = prisma.room;
    prisma.room = { findFirst: vi.fn(async () => record) } as never;
    try { await service.remove('owner', 'room'); } finally { prisma.room = original; }
    const data = tx.room.updateMany.mock.calls.at(-1)![0].data;
    expect(data.deletedAt).toBeInstanceOf(Date);
    expect(data).toHaveProperty('detectionSummary');
    expect(String(data.detectionSummary)).toContain('DbNull');
  });

  it('copyDocument leaves the copy without a summary, and no response view exposes the column', async () => {
    const persisted: Record<string, unknown>[] = [];
    tx.room.create.mockImplementation(async ({ data }) => { persisted.push(data); return { ...record, ...data }; });
    const source = { ...record, name: 'n', detectionSummary: good };
    await service.copyDocument(tx as never, 'other', source as never, new Map());
    expect(persisted[0]).not.toHaveProperty('detectionSummary');
    tx.room.findFirst.mockResolvedValue({ ...record, detectionSummary: good, space: null });
    const view = await service.getOwned('owner', 'room');
    expect(JSON.stringify(view)).not.toMatch(/detectionSummary|detection_summary|textiles\.cushion/);
  });
});

describe('room delete, shared by remove and the merge (review 2 A3 and item 8)', () => {
  const NOW = new Date('2026-11-15T12:00:00.000Z');
  it('softDeleteRoomInTx locks the space row first, soft-deletes the designs and the room, and clears the detection summary', async () => {
    tx.design.updateMany.mockResolvedValue({ count: 2 });
    const out = await service.softDeleteRoomInTx(tx as never, 'owner', 'room', NOW);
    expect(out).toEqual({ deleted: true, remainingDesigns: 0 });
    expect(tx.$queryRaw.mock.calls[0]![0].join('?')).toMatch(/FROM home_spaces WHERE room_id = \? FOR NO KEY UPDATE/);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.design.updateMany.mock.invocationCallOrder[0]!);
    expect(tx.design.updateMany).toHaveBeenCalledWith({ where: { roomId: 'room', deletedAt: null }, data: { deletedAt: NOW } });
    expect(tx.room.updateMany).toHaveBeenCalledWith({ where: { id: 'room', userId: 'owner', deletedAt: null }, data: { deletedAt: NOW, detectionSummary: expect.anything() } });
    expect(String(tx.room.updateMany.mock.calls[0]![0].data.detectionSummary)).toMatch(/DbNull/i);
  });
  it('with onlyDesigns it soft-deletes just those and reports the live designs left (a design nobody planned for)', async () => {
    tx.design.count.mockResolvedValue(1);
    const out = await service.softDeleteRoomInTx(tx as never, 'owner', 'room', NOW, { onlyDesigns: ['d1'] });
    expect(out).toEqual({ deleted: true, remainingDesigns: 1 });
    expect(tx.design.updateMany).toHaveBeenCalledWith({ where: { roomId: 'room', deletedAt: null, id: { in: ['d1'] } }, data: { deletedAt: NOW } });
    expect(tx.design.count).toHaveBeenCalledWith({ where: { roomId: 'room', deletedAt: null } });
  });
  it('a room that is not live is deleted: false', async () => {
    tx.room.updateMany.mockResolvedValue({ count: 0 });
    expect((await service.softDeleteRoomInTx(tx as never, 'owner', 'room', NOW)).deleted).toBe(false);
  });
  it('remove: home lock, the shared helper, afterRoomDeleted, then the purge and the match-run drop after commit', async () => {
    homes.lockRoomHome.mockResolvedValue({ id: 'space' });
    objectCrops.purgeRoomBestEffort.mockResolvedValue(undefined);
    tx.design.updateMany.mockResolvedValue({ count: 0 });
    await service.remove('owner', 'room');
    expect(homes.lockRoomHome).toHaveBeenCalledWith(tx, 'room');
    expect(homes.afterRoomDeleted).toHaveBeenCalledWith(tx, { id: 'space' }, expect.any(Date));
    expect(objectCrops.purgeRoomBestEffort).toHaveBeenCalledWith('owner', 'room');
  });
  it('remove of a room that is gone in the transaction is a 404 and runs no follow-up', async () => {
    tx.room.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.remove('owner', 'room')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(homes.afterRoomDeleted).not.toHaveBeenCalled();
    expect(objectCrops.purgeRoomBestEffort).not.toHaveBeenCalled();
  });
  it('afterRoomRemoved purges object data only when asked (the merge keeps B’s: its objects live in A now)', async () => {
    objectCrops.purgeRoomBestEffort.mockResolvedValue(undefined);
    await service.afterRoomRemoved('owner', 'room', { purgeObjectData: false });
    expect(objectCrops.purgeRoomBestEffort).not.toHaveBeenCalled();
    await service.afterRoomRemoved('owner', 'room', { purgeObjectData: true });
    expect(objectCrops.purgeRoomBestEffort).toHaveBeenCalledWith('owner', 'room');
  });
});

// LV-8f-4: a room write never carries the `dz:` id of a designed wall opening (it would become a room fact).
it('LV-8f-4: a room opening id starting with dz: is 400 OPENING_ID_RESERVED; ordinary and missing ids pass', () => {
  expect(() => assertOpeningIdsNotReserved([{ id: 'o1' }, {}])).not.toThrow();
  expect(() => assertOpeningIdsNotReserved([{ id: 'o1' }, { id: 'dz:abc' }])).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'OPENING_ID_RESERVED' }) }));
});
