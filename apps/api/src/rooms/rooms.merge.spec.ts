import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { emptyScene, type RoomDocument, RoomDocumentSchema, type RoomZone, type Vec2 } from '@keyif/scene-schema';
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

// P3-4d S2: the document of the room that absorbs a nested one goes through the room validators (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §5).
const square: Vec2[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const room = (extra: Partial<RoomDocument> = {}, source: RoomDocument['source'] = 'CAPTURE'): RoomDocument =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source, originClass: 'A', floorPolygon: square, ceilingHeight: 2.6, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...extra });
const zone: RoomZone = { id: 'zm_b', name: 'Stairs', roomType: null, polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], source: 'USER' };
const updatedAt = new Date('2026-11-15T10:00:00.000Z');
const row = (document: RoomDocument, extra: Record<string, unknown> = {}) =>
  ({ id: 'room-a', userId: 'owner', name: 'A', source: document.source as RoomSource, originClass: CapabilityClass.A, document, ceilingHeight: document.ceilingHeight, updatedAt, captureStatus: null, ...extra }) as never;
const tx = { room: { updateMany: vi.fn() }, roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() }, design: { findMany: vi.fn(async (_args?: unknown) => [] as unknown[]) }, $executeRaw: vi.fn(async () => 1) };
let service: RoomsService;
const body = async (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return { status: (error as { getStatus: () => number }).getStatus(), ...((error as { getResponse: () => object }).getResponse() as { code: string; message: string; details: { code: string } }) };
  }
  throw new Error('expected a rejection');
};
const door = { id: 'd1', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' as const };
const box = room({ capturedObjects: [{ id: 'o1', category: 'storage.sofa', position: { x: 2, y: 0, z: 2 }, width: 1, height: 1, depth: 1, rotationY: 0, confidence: 'HIGH', visible: true, source: 'MANUAL', userCorrected: false } as never] }).capturedObjects[0]!;

beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: {} },
      { provide: EntitlementsService, useValue: {} },
      { provide: HomesService, useValue: {} },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: {} },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: { add: vi.fn() } },
      { provide: DesignsService, useValue: {} },
      { provide: ObjectCropsService, useValue: {} },
    ],
  }).compile();
  service = module.get(RoomsService);
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.design.findMany.mockResolvedValue([]);
});

describe('prepareMergeDocument', () => {
  it('builds the merged document through the room validators and keeps A’s polygon, wall ids and the new zone', () => {
    const stored = room({ openings: [door] });
    const merged = { ...stored, zones: [zone], capturedObjects: [box] } as RoomDocument;
    const out = service.prepareMergeDocument(row(stored), merged);
    expect(out.document.floorPolygon).toEqual(square);
    expect(out.document.walls).toEqual(stored.walls);
    expect(out.document.zones).toEqual([zone]);
    expect(out.document.capturedObjects).toEqual([box]);
    expect(out.document.openings).toEqual([door]);
    expect(out.originShift).toEqual([0, 0]);
  });

  it('a legacy room without wall ids gets them minted, exactly as a room update does', () => {
    const legacy = room({ walls: undefined });
    const out = service.prepareMergeDocument(row(legacy), { ...legacy, zones: [zone] } as RoomDocument);
    expect(out.document.walls).toHaveLength(4);
  });

  it('a zone that does not fit the floor is 422 MERGE_INVALID carrying the inner code, never a 400', async () => {
    const stored = room();
    const outside: RoomZone = { ...zone, polygon: [[5, 1], [9, 1], [9, 3], [5, 3]] };
    const e = await body(() => service.prepareMergeDocument(row(stored), { ...stored, zones: [outside] } as RoomDocument));
    expect(e).toMatchObject({ status: 422, code: 'MERGE_INVALID', details: { code: 'ZONES_INVALID' } });
  });

  it('two openings that overlap are 422 MERGE_INVALID (OPENING_OVERLAP)', async () => {
    const stored = room({ openings: [door] });
    const e = await body(() => service.prepareMergeDocument(row(stored), { ...stored, openings: [door, { ...door, id: 'd2', offset: 0.7 }] } as RoomDocument));
    expect(e).toMatchObject({ status: 422, code: 'MERGE_INVALID', details: { code: 'OPENING_OVERLAP' } });
  });

  it('an opening that does not fit its wall is 422 MERGE_INVALID (OPENING_TOO_WIDE)', async () => {
    const stored = room();
    const e = await body(() => service.prepareMergeDocument(row(stored), { ...stored, openings: [{ ...door, offset: 5.5 }] } as RoomDocument));
    expect(e).toMatchObject({ status: 422, code: 'MERGE_INVALID', details: { code: 'OPENING_TOO_WIDE' } });
  });

  it('a moved opening taller than the ceiling keeps its 400 OPENING_ABOVE_CEILING', async () => {
    const stored = room();
    const e = await body(() => service.prepareMergeDocument(row(stored), { ...stored, openings: [{ ...door, height: 2.7 }] } as RoomDocument));
    expect(e).toMatchObject({ status: 400, code: 'OPENING_ABOVE_CEILING' });
  });

  it('asks for a new capture check only for a scanned CAPTURE room whose fingerprint changes (zones alone do not)', () => {
    const stored = room({ capturedObjects: [box] });
    const zonesOnly = service.prepareMergeDocument(row(stored, { captureStatus: 'PASSED' }), { ...stored, zones: [zone] } as RoomDocument);
    expect(zonesOnly.changed).toBe(false);
    const moved = service.prepareMergeDocument(row(stored, { captureStatus: 'PASSED' }), { ...stored, zones: [zone], capturedObjects: [box, { ...box, id: 'o2', position: { x: 3, y: 0, z: 2 } }] } as RoomDocument);
    expect(moved.changed).toBe(true);
    const rect = room({ capturedObjects: [] }, 'CONFIGURATOR_RECT');
    expect(service.prepareMergeDocument(row(rect), { ...rect, capturedObjects: [box] } as RoomDocument).changed).toBe(false);
  });
});

describe('writeMergeInTx', () => {
  const merged = (stored: RoomDocument, extra: Partial<RoomDocument>) => ({ document: { ...stored, ...extra } as RoomDocument, changed: true });

  it('compare-and-sets A on its updatedAt, writes the document and marks the capture check PENDING', async () => {
    const stored = room();
    await service.writeMergeInTx(tx as never, 'owner', row(stored), merged(stored, { zones: [zone] }));
    expect(tx.room.updateMany).toHaveBeenCalledWith({
      where: { id: 'room-a', userId: 'owner', deletedAt: null, updatedAt },
      data: expect.objectContaining({ captureStatus: 'PENDING', floorPolygon: square, ceilingHeight: 2.6, document: expect.objectContaining({ zones: [zone] }) }),
    });
    // S6 §4.5 review: the merged floor recounts A's live designs in the same transaction (column-only compare-and-set).
    expect(tx.design.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { roomId: 'room-a', deletedAt: null } }));
  });

  it('S6 §4.5: a stale placement_count of A’s design is rewritten under the merged room, version untouched', async () => {
    const stored = room();
    tx.design.findMany.mockResolvedValue([{ id: 'd', version: 4, placementCount: 9, scene: { ...emptyScene('room-a'), items: [] } }]);
    await service.writeMergeInTx(tx as never, 'owner', row(stored), merged(stored, {}));
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = tx.$executeRaw.mock.calls[0] as unknown as [string[], ...unknown[]];
    expect(strings.join('?')).toContain('SET placement_count = ?');
    expect(values.slice(0, 3)).toEqual([0, 'd', 4]);
  });

  it('a lost compare-and-set is 409 ROOM_CHANGED and A’s openings are not touched', async () => {
    tx.room.updateMany.mockResolvedValue({ count: 0 });
    const stored = room();
    await expect(service.writeMergeInTx(tx as never, 'owner', row(stored), merged(stored, { openings: [door] }))).rejects.toMatchObject({ response: { code: 'ROOM_CHANGED' } });
    expect(tx.roomOpening.deleteMany).not.toHaveBeenCalled();
  });

  it('replaces A’s room_openings rows only when the merge brought openings', async () => {
    const stored = room({ openings: [door] });
    await service.writeMergeInTx(tx as never, 'owner', row(stored), merged(stored, { zones: [zone] }));
    expect(tx.roomOpening.deleteMany).not.toHaveBeenCalled();
    const added = { ...door, id: 'new-door', offset: 3 };
    await service.writeMergeInTx(tx as never, 'owner', row(stored), merged(stored, { openings: [door, added] }));
    expect(tx.roomOpening.deleteMany).toHaveBeenCalledWith({ where: { roomId: 'room-a' } });
    expect(tx.roomOpening.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ id: 'd1', roomId: 'room-a' }), expect.objectContaining({ id: 'new-door', roomId: 'room-a', offset: 3 })],
    });
  });

  it('leaves captureStatus alone when no new capture check is needed', async () => {
    const stored = room();
    await service.writeMergeInTx(tx as never, 'owner', row(stored), { ...merged(stored, { zones: [zone] }), changed: false });
    expect(tx.room.updateMany.mock.calls[0]![0].data).not.toHaveProperty('captureStatus');
  });
});
