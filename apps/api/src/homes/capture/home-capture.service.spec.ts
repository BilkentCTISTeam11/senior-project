import { BadRequestException, ConflictException, GoneException, NotFoundException } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { QuotaExceededException, type EntitlementsService } from '../../entitlements/entitlements.service';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { RoomsService } from '../../rooms/rooms.service';
import type { HomesService } from '../homes.service';
import type { CaptureHomeRoomDto, CaptureLayoutDto } from './dto/home-capture.dto';
import { HomeCaptureService } from './home-capture.service';

const seedMock = vi.hoisted(() => vi.fn());
vi.mock('@keyif/scene-engine', async (importOriginal) => ({ ...(await importOriginal<typeof import('@keyif/scene-engine')>()), seedStairParams: seedMock }));

const KEY = '00000000-0000-4000-8000-000000000001';
const KEY2 = '00000000-0000-4000-8000-000000000002';

function roomDto(extra: Partial<CaptureHomeRoomDto> = {}): CaptureHomeRoomDto {
  return {
    captureKey: KEY, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', x: 1, z: 2, rotationY: 0, elevation: 0,
    name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
    ...extra,
  } as CaptureHomeRoomDto;
}

function setup() {
  const order: string[] = [];
  const tx = {
    home: {
      create: vi.fn(async () => ({ id: 'home-new' })),
      findUniqueOrThrow: vi.fn(async () => ({ updatedAt: new Date('2026-10-30T10:00:00Z') })),
    },
    homeLevel: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'level-new', ...data })),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    homeSpace: {
      count: vi.fn(async () => 1),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { order.push('space'); return { id: 'space-new', ...data }; }),
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    homeConnection: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
    $queryRaw: vi.fn(async (): Promise<unknown[]> => []),
    $executeRaw: vi.fn(async () => 0),
  };
  const prisma = {
    homeSpace: { findUnique: vi.fn(async (): Promise<unknown> => null) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const homes = {
    lock: vi.fn(async (..._args: unknown[]) => { order.push('lock'); }),
    get: vi.fn(async () => ({ id: 'home', levels: [], spaces: [], connections: [] })),
    updatePlacementsInTx: vi.fn(async (..._args: unknown[]) => { order.push('placements'); return [] as string[]; }),
  };
  const rooms = {
    decideSummaryGate: vi.fn(async (): Promise<string | null | undefined> => undefined),
    createCaptureInTx: vi.fn(async () => {
      order.push('room');
      return { room: { id: 'room-new', homeId: null, spaceId: null }, originShift: [0.5, 0.25] };
    }),
    enqueueCapture: vi.fn(async () => { order.push('enqueue'); }),
    enqueueMatch: vi.fn(async () => { order.push('match'); }),
    getOwned: vi.fn(async () => ({ id: 'room-old', captureReport: null })),
  };
  const entitlements = { assertUser: vi.fn(async () => { order.push('entitlement'); }) };
  const service = new HomeCaptureService(
    prisma as unknown as PrismaService,
    homes as unknown as HomesService,
    rooms as unknown as RoomsService,
    entitlements as unknown as EntitlementsService,
  );
  return { service, prisma, tx, homes, rooms, entitlements, order };
}

describe('HomeCaptureService.captureRoom (§5.2)', () => {
  it('a replay of a live key returns the original ids and checks nothing else', async () => {
    const { service, prisma, rooms, entitlements } = setup();
    prisma.homeSpace.findUnique.mockResolvedValue({
      id: 'space-old', homeId: 'home-old', levelId: 'level-old',
      room: { id: 'room-old', userId: 'user', deletedAt: null }, home: { userId: 'user', updatedAt: new Date('2026-10-30T09:00:00Z'), deletedAt: null },
    });
    const result = await service.captureRoom('user', roomDto());
    expect(result.created).toBe(false);
    expect(result.view).toMatchObject({ homeId: 'home-old', levelId: 'level-old', spaceId: 'space-old', room: { id: 'room-old' } });
    expect(result.view.room).not.toHaveProperty('captureReport');
    expect(entitlements.assertUser).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(rooms.enqueueCapture).not.toHaveBeenCalled();
  });

  it('another user’s key → 409, a deleted room → 410', async () => {
    const { service, prisma } = setup();
    const row = (userId: string, deletedAt: Date | null, homeDeletedAt: Date | null = null) => ({
      id: 's', homeId: 'h', levelId: 'l', room: { id: 'r', userId, deletedAt }, home: { userId, updatedAt: new Date(), deletedAt: homeDeletedAt },
    });
    prisma.homeSpace.findUnique.mockResolvedValueOnce(row('other', null));
    await expect(service.captureRoom('user', roomDto())).rejects.toBeInstanceOf(ConflictException);
    prisma.homeSpace.findUnique.mockResolvedValueOnce(row('user', new Date()));
    const gone = await service.captureRoom('user', roomDto()).catch((e: unknown) => e);
    expect(gone).toBeInstanceOf(GoneException);
    expect((gone as GoneException).getResponse()).toMatchObject({ code: 'CAPTURE_ROOM_DELETED' });
    // Security review: a live room in a soft-deleted home is answered as gone too.
    prisma.homeSpace.findUnique.mockResolvedValueOnce(row('user', null, new Date()));
    await expect(service.captureRoom('user', roomDto())).rejects.toBeInstanceOf(GoneException);
  });

  it('takes the home lock first, then writes the room, then the space; enqueues after commit', async () => {
    const { service, order, tx } = setup();
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: false }]);
    const result = await service.captureRoom('user', roomDto({ homeId: 'home' }));
    expect(order).toEqual(['entitlement', 'lock', 'room', 'space', 'enqueue', 'match']);
    expect(result.created).toBe(true);
    // Level reused (±0.5 m), placement compensated by the origin shift (rotation 0: plain translation).
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
    expect(tx.homeSpace.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      levelId: 'ground', x: 1.5, z: 2.25, captureKey: KEY, captureManaged: true, captureAnchorX: 0.5, captureAnchorZ: 0.25,
    }) });
    expect(result.view.room).toMatchObject({ homeId: 'home', spaceId: 'space-new' });
  });

  it('stores placed:false at the home origin; a missing home is HOME_NOT_FOUND', async () => {
    const { service, tx, homes } = setup();
    await service.captureRoom('user', roomDto({ placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    expect(tx.home.create).toHaveBeenCalled();
    expect(tx.homeLevel.create).toHaveBeenCalledWith({ data: expect.objectContaining({ captureManaged: true, name: 'Zemin kat', elevation: 0 }) });
    expect(tx.homeSpace.create).toHaveBeenCalledWith({ data: expect.objectContaining({ x: 0, z: 0, rotationY: 0, elevation: 0 }) });
    homes.lock.mockRejectedValueOnce(new NotFoundException({ code: 'NOT_FOUND' }));
    const error = await service.captureRoom('user', roomDto({ homeId: 'gone' })).catch((e: unknown) => e);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'HOME_NOT_FOUND' });
  });

  it('M9-4 P3 S1: the detection-summary gate is decided before the transaction opens and handed to the room write', async () => {
    const { service, prisma, tx, rooms } = setup();
    const calls: string[] = [];
    rooms.decideSummaryGate.mockImplementation(async () => { calls.push('gate'); return null; });
    prisma.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) => { calls.push('transaction'); return fn(tx); });
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: false }]);
    await service.captureRoom('user', roomDto({ homeId: 'home' }));
    expect(calls).toEqual(['gate', 'transaction']);
    expect(rooms.createCaptureInTx).toHaveBeenLastCalledWith(tx, 'user', expect.anything(), { withHome: false, intoLiveHome: true, summaryGate: null });
  });

  it('M9-2 A1: a home room with DETECTOR objects takes the single-room write (the same body, the DETECTOR tripwire inside it) and then the matcher pass once; a replay enqueues nothing', async () => {
    const { service, prisma, rooms, order } = setup();
    const object = (source: string, category: string) => ({ category, source, anchor: 'FLOOR', width: 0.5, depth: 0.5, height: 0.8, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false });
    const capturedObjects = [object('ROOMPLAN', 'seating.sofa'), object('DETECTOR', 'decor.plant'), object('DETECTOR', 'climate.radiator')] as unknown as CaptureHomeRoomDto['capturedObjects'];
    const dto = roomDto({ capturedObjects });
    const result = await service.captureRoom('user', dto);
    // The home route adds no consent logic of its own: the dto goes to createCaptureInTx whole (the tripwire strips there), nothing is removed here.
    expect(rooms.createCaptureInTx).toHaveBeenCalledTimes(1);
    expect((rooms.createCaptureInTx.mock.calls[0] as unknown as [unknown, unknown, CaptureHomeRoomDto])[2]).toBe(dto);
    expect(dto.capturedObjects.filter((o) => o.source === 'DETECTOR')).toHaveLength(2);
    expect(dto).not.toHaveProperty('detectionSummary');
    expect(rooms.decideSummaryGate).toHaveBeenCalledWith('user', dto);
    // The matcher (SIZE pass over these objects) is enqueued after the commit, for the created room only.
    expect(rooms.enqueueMatch).toHaveBeenCalledTimes(1);
    expect(rooms.enqueueMatch).toHaveBeenCalledWith('room-new');
    expect(order.indexOf('match')).toBeGreaterThan(order.indexOf('space'));
    expect(result.created).toBe(true);
    prisma.homeSpace.findUnique.mockResolvedValue({
      id: 'space-old', homeId: 'home-old', levelId: 'level-old',
      room: { id: 'room-old', userId: 'user', deletedAt: null }, home: { userId: 'user', updatedAt: new Date('2026-10-30T09:00:00Z'), deletedAt: null },
    });
    rooms.enqueueMatch.mockClear();
    const replay = await service.captureRoom('user', roomDto({ capturedObjects: [] }));
    expect(replay.created).toBe(false);
    expect(rooms.enqueueMatch).not.toHaveBeenCalled();
    expect(rooms.createCaptureInTx).toHaveBeenCalledTimes(1);
  });

  it('P3-quota: a room into a home with live rooms uses no quota unit; a new home, or a locked home with no live room, pays one', async () => {
    const { service, tx, rooms } = setup();
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: false }]);
    tx.homeSpace.count.mockResolvedValue(3);
    await service.captureRoom('user', roomDto({ homeId: 'home' }));
    expect(rooms.createCaptureInTx).toHaveBeenLastCalledWith(tx, 'user', expect.anything(), { withHome: false, intoLiveHome: true });
    tx.homeSpace.count.mockResolvedValue(0);
    await service.captureRoom('user', roomDto({ homeId: 'home', captureKey: KEY2 }));
    expect(rooms.createCaptureInTx).toHaveBeenLastCalledWith(tx, 'user', expect.anything(), { withHome: false, intoLiveHome: false });
    await service.captureRoom('user', roomDto({ captureKey: '00000000-0000-4000-8000-000000000003' }));
    expect(tx.home.create).toHaveBeenCalled();
    expect(rooms.createCaptureInTx).toHaveBeenLastCalledWith(tx, 'user', expect.anything(), { withHome: false, intoLiveHome: false });
  });

  it('P3-quota: the 31st live room of a home is 422 HOME_LIMIT { what: rooms, limit: 30 } after the home lock, before any write', async () => {
    const { service, tx, rooms, order } = setup();
    tx.homeSpace.count.mockResolvedValue(29);
    await expect(service.captureRoom('user', roomDto({ homeId: 'home' }))).resolves.toMatchObject({ created: true });
    order.length = 0;
    tx.homeSpace.count.mockResolvedValue(30);
    const error = await service.captureRoom('user', roomDto({ homeId: 'home', captureKey: KEY2 })).catch((e: unknown) => e);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'rooms', limit: 30 } });
    expect(order).toEqual(['entitlement', 'lock']);
    expect(rooms.createCaptureInTx).toHaveBeenCalledTimes(1);
  });

  it('a concurrent duplicate (P2002 on capture_key) answers as a replay', async () => {
    const { service, prisma, tx, rooms } = setup();
    tx.homeSpace.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('Unique constraint failed on capture_key', { code: 'P2002', clientVersion: 'x' }));
    prisma.homeSpace.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'space-won', homeId: 'h', levelId: 'l', room: { id: 'room-won', userId: 'user', deletedAt: null }, home: { userId: 'user', updatedAt: new Date(), deletedAt: null } });
    const result = await service.captureRoom('user', roomDto());
    expect(result).toMatchObject({ created: false, view: { spaceId: 'space-won' } });
    expect(rooms.enqueueCapture).not.toHaveBeenCalled();
  });

  describe('a duplicate that waited on the user lock behind the request that saved the room', () => {
    const won = { id: 'space-won', homeId: 'h', levelId: 'l', room: { id: 'room-won', userId: 'user', deletedAt: null }, home: { userId: 'user', updatedAt: new Date(), deletedAt: null } };
    const quota = () => new QuotaExceededException('room.create', { used: 2, limit: 1 });

    it('QUOTA_EXCEEDED with a live row under the key answers as a replay', async () => {
      const { service, prisma, rooms } = setup();
      rooms.createCaptureInTx.mockRejectedValueOnce(quota());
      prisma.homeSpace.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(won);
      await expect(service.captureRoom('user', roomDto())).resolves.toMatchObject({ created: false, view: { spaceId: 'space-won' } });
      expect(rooms.enqueueCapture).not.toHaveBeenCalled();
    });

    it('HOME_LIMIT with a live row under the key answers as a replay', async () => {
      const { service, prisma, tx, rooms } = setup();
      tx.homeSpace.count.mockResolvedValue(30);
      prisma.homeSpace.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(won);
      await expect(service.captureRoom('user', roomDto({ homeId: 'home' }))).resolves.toMatchObject({ created: false, view: { spaceId: 'space-won' } });
      expect(rooms.enqueueCapture).not.toHaveBeenCalled();
    });

    it('QUOTA_EXCEEDED with no row under the key is still the error', async () => {
      const { service, rooms } = setup();
      rooms.createCaptureInTx.mockRejectedValueOnce(quota());
      await expect(service.captureRoom('user', roomDto())).rejects.toBeInstanceOf(QuotaExceededException);
    });

    it('a quota refusal on another user\'s key is a key conflict, not a replay', async () => {
      const { service, prisma, rooms } = setup();
      rooms.createCaptureInTx.mockRejectedValueOnce(quota());
      prisma.homeSpace.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...won, room: { ...won.room, userId: 'other' } });
      await expect(service.captureRoom('user', roomDto())).rejects.toBeInstanceOf(ConflictException);
    });
  });
});

describe('HomeCaptureService.captureLayout (§5.3)', () => {
  const space = (id: string, captureKey: string, extra: Record<string, unknown> = {}) => ({
    id, roomId: `room-${id}`, captureKey, captureManaged: true, captureAnchorX: 0, captureAnchorZ: 0, levelId: 'ground', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, ...extra,
  });
  const body = (extra: Partial<CaptureLayoutDto> = {}): CaptureLayoutDto => ({
    levels: [{ elevation: 0, name: 'Zemin kat' }],
    spaces: [{ captureKey: KEY, levelElevation: 0, x: 3, z: 0, rotationY: 0, elevation: 0 }, { captureKey: KEY2, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 }],
    connections: [{ kind: 'DOOR', a: { captureKey: KEY, openingId: 'o1' }, b: { captureKey: KEY2, openingId: 'o2' } }],
    ...extra,
  });

  it('skips a user-edited space and an opening held by a USER connection; the rest applies', async () => {
    const { service, tx, homes } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY), space('b', KEY2, { captureManaged: false })])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: false }]);
    tx.homeConnection.findMany
      .mockResolvedValueOnce([]) // CAPTURE rows
      .mockResolvedValueOnce([{ spaceAId: 'a', openingAId: 'o1', spaceBId: null, openingBId: null }]); // a USER entrance
    tx.$queryRaw.mockResolvedValue([
      { id: 'room-a', floor_polygon: [[0, 0], [1, 0], [1, 1]], openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' }], structure_openings: null },
      { id: 'room-b', floor_polygon: [[0, 0], [1, 0], [1, 1]], openings: [{ id: 'o2', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' }], structure_openings: null },
    ]);
    const view = await service.captureLayout('user', 'home', body());
    expect(homes.lock).toHaveBeenCalledWith(tx, 'user', 'home');
    expect(view.skipped).toEqual([
      { kind: 'space', ref: KEY2, code: 'USER_EDITED' },
      { kind: 'connection', ref: 'connections[0]', code: 'OPENING_IN_USE' },
    ]);
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(1);
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { levelId: 'ground', x: 3, z: 0, rotationY: 0, elevation: 0, placed: true } });
    expect(tx.homeConnection.createMany).not.toHaveBeenCalled();
  });

  it('an identical retry writes nothing (placements equal, connection kept)', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY, { x: 3 }), space('b', KEY2)])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true }]);
    tx.homeConnection.findMany.mockResolvedValueOnce([{ id: 'c1', kind: 'DOOR', spaceAId: 'b', openingAId: 'o2', spaceBId: 'a', openingBId: 'o1' }]);
    const view = await service.captureLayout('user', 'home', body());
    expect(view.skipped).toEqual([]);
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeConnection.deleteMany).not.toHaveBeenCalled();
    expect(tx.homeConnection.createMany).not.toHaveBeenCalled();
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
    expect(tx.homeLevel.update).not.toHaveBeenCalled();
    expect(tx.homeLevel.deleteMany).not.toHaveBeenCalled();
  });

  it('P3-3d: placing a capture-managed space forgets its scan pose, even when the placement itself is unchanged', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY, { x: 3, scanPose: { x: 1, z: 1, rotationY: 0 } }), space('b', KEY2)])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true }]);
    await service.captureLayout('user', 'home', body({ connections: [] }));
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(1);
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: expect.objectContaining({ x: 3, placed: true, scanPose: Prisma.DbNull }) });
  });

  it('creates only levels a placed, capture-managed space lands on (no churn for user-edited or unplaced spaces)', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY), space('b', KEY2, { captureManaged: false })])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true }]);
    await service.captureLayout('user', 'home', body({
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 3, name: '1. kat' }, { elevation: 6, name: '2. kat' }],
      spaces: [{ captureKey: KEY, placed: false }, { captureKey: KEY2, levelElevation: 3, x: 0, z: 0, rotationY: 0, elevation: 0 }],
      connections: [],
    }));
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
    expect(tx.homeLevel.update).not.toHaveBeenCalled();
    expect(tx.homeLevel.deleteMany).not.toHaveBeenCalled();
  });

  it('does not rewrite placements that differ only by float noise (≤ 1e-9)', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY, { x: 3 + 1e-12, rotationY: 1e-13 }), space('b', KEY2)])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true }]);
    await service.captureLayout('user', 'home', body({ connections: [] }));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('an unknown or foreign captureKey is 404 before any write', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany.mockResolvedValueOnce([space('a', KEY)]);
    const error = await service.captureLayout('user', 'home', body()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'CAPTURE_SPACE_NOT_FOUND', details: { captureKey: KEY2 } });
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('P3-5a review: a connection whose two spaces are both absent from spaces is 400 before any read or write; one named side is fine', async () => {
    const { service, tx, homes } = setup();
    const stray = body({ spaces: [body().spaces[0]!], connections: [{ kind: 'STAIR', a: { captureKey: KEY2 }, b: { captureKey: 'k3' } }] });
    const error = await service.captureLayout('user', 'home', stray).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'CONNECTION_SPACE_NOT_NAMED', details: { ref: 'connections[0]' } });
    expect(homes.lock).not.toHaveBeenCalled();
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('removes empty capture levels only, and re-ranks the rest', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('a', KEY)])
      .mockResolvedValueOnce([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([
      { id: 'cap-empty', elevation: -2.8, sortOrder: 0, captureManaged: true },
      { id: 'ground', elevation: 0, sortOrder: 1, captureManaged: true },
      { id: 'user-empty', elevation: 2.9, sortOrder: 2, captureManaged: false },
    ]);
    await service.captureLayout('user', 'home', body({ spaces: [body().spaces[0]!], connections: [] }));
    expect(tx.homeLevel.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['cap-empty'] } } });
    expect(tx.homeLevel.update).toHaveBeenCalledWith({ where: { id: 'ground' }, data: { sortOrder: 0 } });
    expect(tx.homeLevel.update).toHaveBeenCalledWith({ where: { id: 'user-empty' }, data: { sortOrder: 1 } });
  });
});

describe('HomeCaptureService.captureLayout stair seeding (P3-6i i3)', () => {
  const UP = '00000000-0000-4000-8000-0000000000a1';
  const LOW = '00000000-0000-4000-8000-0000000000a2';
  const seed = { version: 1, type: 'STRAIGHT', origin: [2, 4], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
  const space = (id: string, captureKey: string, extra: Record<string, unknown> = {}) => ({
    id, roomId: `room-${id}`, captureKey, captureManaged: true, captureAnchorX: 0, captureAnchorZ: 0, levelId: 'ground', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, ...extra,
  });
  const body = (): CaptureLayoutDto => ({
    levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }],
    spaces: [{ captureKey: UP, levelElevation: 2.8, x: 0, z: 0, rotationY: 0, elevation: 0 }, { captureKey: LOW, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 }],
    connections: [{ kind: 'STAIR', a: { captureKey: UP }, b: { captureKey: LOW } }],
  });
  const seedRow = (params: unknown) => ({ id: 'stair', spaceAId: 'low', spaceBId: 'up', params });
  /** A home whose one CAPTURE stair (low → up) is kept by the layout; `seedRows` is what the seeding query returns. */
  function kept(seedRows: unknown[]) {
    const ctx = setup();
    const { tx } = ctx;
    tx.homeSpace.findMany
      .mockResolvedValueOnce([space('up', UP, { levelId: 'upper' }), space('low', LOW)]) // layout rows
      .mockResolvedValueOnce([ // seeding: the home's live spaces
        { id: 'up', levelId: 'upper', kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, captureManaged: true, room: { id: 'room-up', name: 'Merdiven', ceilingHeight: 2.6 } },
        { id: 'low', levelId: 'ground', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, captureManaged: true, room: { id: 'room-low', name: 'Salon', ceilingHeight: 2.6 } },
        { id: 'other', levelId: 'ground', kind: 'ROOM', roomType: null, x: 9, z: 9, rotationY: 0, elevation: 0, placed: true, captureManaged: true, room: { id: 'room-other', name: 'Oda', ceilingHeight: 2.6 } },
      ])
      .mockResolvedValue([{ levelId: 'ground' }, { levelId: 'upper' }]);
    tx.homeLevel.findMany.mockResolvedValue([
      { id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true },
      { id: 'upper', elevation: 2.8, sortOrder: 1, captureManaged: true },
    ]);
    tx.homeConnection.findMany
      .mockResolvedValueOnce([]) // USER stairs
      .mockResolvedValueOnce([{ id: 'stair', kind: 'STAIR', spaceAId: 'low', spaceBId: 'up', openingAId: null, openingBId: null }]) // CAPTURE rows
      .mockResolvedValueOnce(seedRows);
    tx.$queryRaw.mockResolvedValue([
      { id: 'room-up', floor_polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: null, structure_openings: null },
      { id: 'room-low', floor_polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: null, structure_openings: null },
    ]);
    return ctx;
  }
  const updates = (tx: ReturnType<typeof setup>['tx']) => tx.homeConnection.update;

  it('seeds a stair whose stored params are empty: one batched read, one write, only the stairs’ rooms read', async () => {
    seedMock.mockReset().mockReturnValue(seed);
    const { service, tx } = kept([seedRow(null)]);
    await service.captureLayout('user', 'home', body());
    expect(seedMock).toHaveBeenCalledTimes(1);
    const [input, ids] = seedMock.mock.calls[0]!;
    expect(ids).toEqual({ spaceAId: 'low', spaceBId: 'up' });
    expect(input.levels).toEqual([{ id: 'ground', sortOrder: 0, elevation: 0 }, { id: 'upper', sortOrder: 1, elevation: 2.8 }]);
    expect(input.spaces).toHaveLength(3);
    expect(input.spaces.find((s: { id: string }) => s.id === 'up').room.floorPolygon).toHaveLength(4);
    expect(tx.homeConnection.findMany).toHaveBeenLastCalledWith({ where: { homeId: 'home', source: 'CAPTURE', kind: 'STAIR' }, select: expect.any(Object) });
    expect(updates(tx)).toHaveBeenCalledTimes(1);
    expect(updates(tx)).toHaveBeenCalledWith({ where: { id: 'stair' }, data: { params: seed } });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // SAVEPOINT, RELEASE
  });

  it('writes nothing when the stored params equal the seed (key order is irrelevant), so updatedAt is not bumped', async () => {
    seedMock.mockReset().mockReturnValue(seed);
    const { service, tx } = kept([seedRow({ treadDepth: 0.25, riserCount: 14, width: 0.9, direction: 0, origin: [2, 4], type: 'STRAIGHT', version: 1 })]);
    await service.captureLayout('user', 'home', body());
    expect(updates(tx)).not.toHaveBeenCalled();
  });

  it('re-seeds when the stored params differ and clears a previous seed when there is none now', async () => {
    seedMock.mockReset().mockReturnValue({ ...seed, origin: [3, 4] });
    const first = kept([seedRow(seed)]);
    await first.service.captureLayout('user', 'home', body());
    expect(updates(first.tx)).toHaveBeenCalledWith({ where: { id: 'stair' }, data: { params: { ...seed, origin: [3, 4] } } });
    seedMock.mockReset().mockReturnValue(null);
    const second = kept([seedRow(seed)]);
    await second.service.captureLayout('user', 'home', body());
    expect(updates(second.tx)).toHaveBeenCalledWith({ where: { id: 'stair' }, data: { params: Prisma.DbNull } });
    const third = kept([seedRow(null)]);
    await third.service.captureLayout('user', 'home', body());
    expect(updates(third.tx)).not.toHaveBeenCalled();
  });

  it('only reads CAPTURE rows (USER rows are filtered in the query) and ignores rows outside the layout’s stair pairs', async () => {
    seedMock.mockReset().mockReturnValue(seed);
    const { service, tx } = kept([{ id: 'stale', spaceAId: 'x', spaceBId: 'y', params: null }]);
    await service.captureLayout('user', 'home', body());
    expect(seedMock).not.toHaveBeenCalled();
    expect(updates(tx)).not.toHaveBeenCalled();
    expect(tx.homeConnection.findMany).toHaveBeenLastCalledWith({ where: expect.objectContaining({ source: 'CAPTURE', kind: 'STAIR' }), select: expect.any(Object) });
  });

  it('a seed a PATCH would refuse is not stored', async () => {
    seedMock.mockReset().mockReturnValue({ ...seed, width: 9 });
    const { service, tx } = kept([seedRow(null)]);
    await service.captureLayout('user', 'home', body());
    expect(updates(tx)).not.toHaveBeenCalled();
  });

  it('a failure in the seeding is swallowed: savepoint rolled back, warn without geometry, layout result unchanged', async () => {
    seedMock.mockReset().mockImplementation(() => { throw new Error('boom [[0,0],[4,0]]'); });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, tx, homes } = kept([seedRow(null)]);
    homes.get.mockResolvedValue({ id: 'home', levels: [], spaces: [], connections: [] });
    const view = await service.captureLayout('user', 'home', body());
    expect(view).toEqual({ id: 'home', levels: [], spaces: [], connections: [], skipped: [] });
    expect(updates(tx)).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // SAVEPOINT, ROLLBACK TO
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('[[');
    warn.mockRestore();
  });

  it('a layout without a stair does no seeding work at all', async () => {
    const { service, tx } = setup();
    tx.homeSpace.findMany.mockResolvedValueOnce([space('up', UP), space('low', LOW)]).mockResolvedValue([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true }]);
    await service.captureLayout('user', 'home', { ...body(), levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [], connections: [] });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

const SESSION = '00000000-0000-4000-8000-0000000000b1';
const SESSION2 = '00000000-0000-4000-8000-0000000000b2';

/** P3-5 5b S2 (Rev 2 D3, D4): an unplaced capture room of a resumed session gets its session pose, level and elevation, never x, z or placed. */
describe('HomeCaptureService.captureLayout unplaced rows (P3-5 5b S2, D3)', () => {
  const space = (id: string, captureKey: string, extra: Record<string, unknown> = {}) => ({
    id, roomId: `room-${id}`, captureKey, captureManaged: true, captureAnchorX: 0, captureAnchorZ: 0, levelId: 'ground', x: 0, z: 0, rotationY: 0, elevation: 0, placed: false, scanPose: null, sessionPose: null, ...extra,
  });
  const pose = (extra: Record<string, unknown> = {}) => ({ key: SESSION, x: 3, z: 4, rotationY: 0, ...extra });
  const body = (spaces: CaptureLayoutDto['spaces'], levels: CaptureLayoutDto['levels'] = [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }]): CaptureLayoutDto => ({ levels, spaces, connections: [] });
  const ground = { id: 'ground', elevation: 0, sortOrder: 0, captureManaged: true, name: 'Zemin kat' };
  function run(rows: Record<string, unknown>[], levels: Record<string, unknown>[] = [ground]) {
    const ctx = setup();
    ctx.tx.homeSpace.findMany.mockResolvedValueOnce(rows).mockResolvedValue([{ levelId: 'ground' }, { levelId: 'level-new' }, { levelId: 'upper' }]);
    ctx.tx.homeLevel.findMany.mockResolvedValue(levels);
    return ctx;
  }
  const dataOf = (tx: ReturnType<typeof setup>['tx'], n = 0) => (tx.homeSpace.update.mock.calls[n]![0] as { data: Record<string, unknown> }).data;

  it('writes the compensated session pose, the level and the elevation of an unplaced row, and nothing else', async () => {
    const { service, tx } = run([space('a', KEY, { captureAnchorX: 1, captureAnchorZ: 0.5 })]);
    await service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 2.8, elevation: 0.1, sessionPose: pose() }] as never));
    expect(tx.homeLevel.create).toHaveBeenCalledTimes(1);
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(1);
    // The anchor is added (rotation 0): the same compensation as a placed row.
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { levelId: 'level-new', elevation: 0.1, sessionPose: { key: SESSION, x: 4, z: 4.5, rotationY: 0 } } });
    const data = dataOf(tx);
    for (const forbidden of ['x', 'z', 'rotationY', 'placed', 'captureManaged', 'scanPose']) expect(data).not.toHaveProperty(forbidden);
  });

  it('each of the three fields is written on its own', async () => {
    const level = run([space('a', KEY)]);
    await level.service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 0.2 }] as never));
    expect(level.tx.homeSpace.update).not.toHaveBeenCalled(); // already on that level
    const up = run([space('a', KEY)], [ground, { id: 'upper', elevation: 2.8, sortOrder: 1, captureManaged: true, name: '1. kat' }]);
    await up.service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 2.8 }] as never));
    expect(dataOf(up.tx)).toEqual({ levelId: 'upper' });
    const elevation = run([space('a', KEY)]);
    await elevation.service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, elevation: -0.2 }] as never));
    expect(dataOf(elevation.tx)).toEqual({ elevation: -0.2 });
    const onlyPose = run([space('a', KEY)]);
    await onlyPose.service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, sessionPose: pose() }] as never));
    expect(dataOf(onlyPose.tx)).toEqual({ sessionPose: { key: SESSION, x: 3, z: 4, rotationY: 0 } });
  });

  it('a plain placed:false item (single session) writes nothing and creates no level', async () => {
    const { service, tx } = run([space('a', KEY)]);
    await service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false }]));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
  });

  it('an identical retry writes nothing', async () => {
    const stored = { key: SESSION, x: 4, z: 4.5, rotationY: 0 };
    const { service, tx } = run([space('a', KEY, { captureAnchorX: 1, captureAnchorZ: 0.5, elevation: 0.1, sessionPose: stored })]);
    await service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 0, elevation: 0.1, sessionPose: pose() }] as never));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('a row that is already placed is not unplaced, re-levelled or given a pose again by a later placed:false item', async () => {
    const { service, tx } = run([space('a', KEY, { placed: true, x: 7 })]);
    await service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 2.8, elevation: 1, sessionPose: pose() }] as never));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
  });

  it('a user-edited unplaced row is skipped (USER_EDITED), with no level created for it', async () => {
    const { service, tx } = run([space('a', KEY, { captureManaged: false })]);
    const view = await service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 2.8, sessionPose: pose() }] as never));
    expect(view.skipped).toEqual([{ kind: 'space', ref: KEY, code: 'USER_EDITED' }]);
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeLevel.create).not.toHaveBeenCalled();
  });

  it('a levelElevation that matches no level of the home or the body is 400 VALIDATION_FAILED', async () => {
    const { service, tx } = run([space('a', KEY)]);
    await expect(service.captureLayout('user', 'home', body([{ captureKey: KEY, placed: false, levelElevation: 9 }] as never))).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('D4: placing a row clears its session pose, even when the placement itself is unchanged; a row without one is written as before', async () => {
    const stored = { key: SESSION, x: 1, z: 1, rotationY: 0 };
    const cleared = run([space('a', KEY, { placed: true, x: 3, sessionPose: stored })]);
    await cleared.service.captureLayout('user', 'home', body([{ captureKey: KEY, levelElevation: 0, x: 3, z: 0, rotationY: 0, elevation: 0 }]));
    expect(cleared.tx.homeSpace.update).toHaveBeenCalledTimes(1);
    expect(dataOf(cleared.tx)).toMatchObject({ x: 3, placed: true, sessionPose: Prisma.DbNull });
    const plain = run([space('a', KEY, { placed: false })]);
    await plain.service.captureLayout('user', 'home', body([{ captureKey: KEY, levelElevation: 0, x: 3, z: 0, rotationY: 0, elevation: 0 }]));
    expect(dataOf(plain.tx)).toEqual({ levelId: 'ground', x: 3, z: 0, rotationY: 0, elevation: 0, placed: true });
  });

  it('D8: connections between unplaced rows are inserted, and a repeat of the same body keeps them (the scope names the rows)', async () => {
    const ctx = setup();
    const { tx } = ctx;
    tx.homeSpace.findMany.mockResolvedValueOnce([space('a', KEY), space('b', KEY2)]).mockResolvedValue([{ levelId: 'ground' }]);
    tx.homeLevel.findMany.mockResolvedValue([ground]);
    tx.homeConnection.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    tx.$queryRaw.mockResolvedValue([
      { id: 'room-a', floor_polygon: [[0, 0], [1, 0], [1, 1]], openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' }], structure_openings: null },
      { id: 'room-b', floor_polygon: [[0, 0], [1, 0], [1, 1]], openings: [{ id: 'o2', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' }], structure_openings: null },
    ]);
    const spaces = [{ captureKey: KEY, placed: false }, { captureKey: KEY2, placed: false }] as CaptureLayoutDto['spaces'];
    const connections = [{ kind: 'DOOR' as const, a: { captureKey: KEY, openingId: 'o1' }, b: { captureKey: KEY2, openingId: 'o2' } }];
    await ctx.service.captureLayout('user', 'home', { levels: [], spaces, connections });
    expect(tx.homeConnection.createMany).toHaveBeenCalledTimes(1);
    tx.homeConnection.createMany.mockClear();
    tx.homeSpace.findMany.mockResolvedValueOnce([space('a', KEY), space('b', KEY2)]).mockResolvedValue([{ levelId: 'ground' }]);
    tx.homeConnection.findMany.mockResolvedValueOnce([{ id: 'c1', kind: 'DOOR', spaceAId: 'a', openingAId: 'o1', spaceBId: 'b', openingBId: 'o2' }]);
    await ctx.service.captureLayout('user', 'home', { levels: [], spaces, connections });
    expect(tx.homeConnection.createMany).not.toHaveBeenCalled();
    expect(tx.homeConnection.deleteMany).not.toHaveBeenCalled();
  });
});

/** P3-5 5b S2 (Rev 2 D5, D7): `PUT /homes/:id/capture-blocks/:sessionKey/placement`. */
describe('HomeCaptureService.placeCaptureBlock (P3-5 5b S2, D7)', () => {
  const BASE = '2026-11-15T10:00:00.000Z';
  const member = (id: string, extra: Record<string, unknown> = {}) => ({ id, placed: false, sessionPose: { key: SESSION, x: 0, z: 0, rotationY: 0 }, ...extra });
  const poses = (...ids: string[]) => ids.map((id, i) => ({ id, x: 10 + i, z: 5, rotationY: 0 }));
  function run(rows: Record<string, unknown>[]) {
    const ctx = setup();
    ctx.tx.homeSpace.findMany.mockResolvedValueOnce(rows);
    return ctx;
  }
  async function refusal(promise: Promise<unknown>) {
    const error = (await promise.then(() => null, (e: unknown) => e)) as ConflictException | null;
    expect(error).toBeInstanceOf(ConflictException);
    return error!.getResponse() as { code: string; details?: Record<string, string[]> };
  }

  it('locks the home with the base first, checks the members, places them through the shared core, then answers the home', async () => {
    const { service, tx, homes, order } = run([member('a'), member('b'), member('c'), member('other', { sessionPose: { key: SESSION2, x: 0, z: 0, rotationY: 0 } }), member('placed', { placed: true, sessionPose: null })]);
    const view = await service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('c', 'a', 'b') });
    expect(homes.lock).toHaveBeenCalledWith(tx, 'user', 'home', BASE);
    expect(homes.updatePlacementsInTx).toHaveBeenCalledWith(tx, 'home', poses('c', 'a', 'b'));
    expect(order).toEqual(['lock', 'placements']);
    expect(view).toEqual({ id: 'home', levels: [], spaces: [], connections: [] });
    expect(homes.get).toHaveBeenCalledWith('user', 'home', tx);
  });

  it('a partial set is 409 BLOCK_CHANGED naming the members left out; nothing is placed', async () => {
    const { service, homes } = run([member('a'), member('b'), member('c')]);
    const body = await refusal(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a', 'b') }));
    expect(body).toMatchObject({ code: 'BLOCK_CHANGED', details: { missing: ['c'], unexpected: [] } });
    expect(homes.updatePlacementsInTx).not.toHaveBeenCalled();
  });

  it('a placed space, another session’s space, an unknown or foreign id is 409 BLOCK_CHANGED naming the unexpected ids', async () => {
    const rows = [member('a'), member('placed', { placed: true, sessionPose: null }), member('other', { sessionPose: { key: SESSION2, x: 0, z: 0, rotationY: 0 } }), member('plain', { sessionPose: null })];
    for (const stray of ['placed', 'other', 'plain', 'foreign']) {
      const { service, homes } = run(rows);
      const body = await refusal(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a', stray) }));
      expect(body).toMatchObject({ code: 'BLOCK_CHANGED', details: { missing: [], unexpected: [stray] } });
      expect(homes.updatePlacementsInTx).not.toHaveBeenCalled();
    }
  });

  it('a key with no member left (placed meanwhile) is 409 BLOCK_CHANGED', async () => {
    const { service } = run([member('a', { placed: true, sessionPose: null })]);
    expect(await refusal(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a') }))).toMatchObject({ code: 'BLOCK_CHANGED', details: { unexpected: ['a'] } });
  });

  it('a stale base is HOME_CHANGED from the lock, before any read', async () => {
    const { service, tx, homes } = run([member('a')]);
    homes.lock.mockRejectedValue(new ConflictException({ code: 'HOME_CHANGED', message: 'x' }));
    expect(await refusal(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a') }))).toMatchObject({ code: 'HOME_CHANGED' });
    expect(tx.homeSpace.findMany).not.toHaveBeenCalled();
  });

  it('an unknown or foreign home is 404 HOME_NOT_FOUND', async () => {
    const { service, homes } = run([member('a')]);
    homes.lock.mockRejectedValue(new NotFoundException({ code: 'NOT_FOUND', message: 'x' }));
    await expect(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a') })).rejects.toMatchObject({ response: { code: 'HOME_NOT_FOUND' } });
  });

  it('a space listed twice or a base that is not a date is 400 before the transaction', async () => {
    const { service, prisma } = run([member('a')]);
    await expect(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: [...poses('a'), ...poses('a')] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: 'x', spaces: poses('a') })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('stairs between members', () => {
    const seed = { version: 1, type: 'STRAIGHT', origin: [2, 4], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    it('seeds the CAPTURE stairs whose two ends are both members, after the placement', async () => {
      seedMock.mockReset().mockReturnValue(seed);
      const { service, tx } = run([member('low'), member('up')]);
      tx.homeConnection.findMany
        .mockResolvedValueOnce([{ spaceAId: 'low', spaceBId: 'up' }, { spaceAId: 'low', spaceBId: 'old' }, { spaceAId: 'old', spaceBId: 'up' }]) // stairs of the home
        .mockResolvedValueOnce([{ id: 'stair', spaceAId: 'low', spaceBId: 'up', params: null }]); // seeding rows
      tx.homeLevel.findMany.mockResolvedValue([{ id: 'ground', elevation: 0, sortOrder: 0 }, { id: 'upper', elevation: 2.8, sortOrder: 1 }]);
      tx.homeSpace.findMany.mockResolvedValueOnce([
        { id: 'low', levelId: 'ground', kind: 'STAIR_HALL', roomType: null, x: 10, z: 5, rotationY: 0, elevation: 0, placed: true, captureManaged: false, room: { id: 'room-low', name: 'Hol', ceilingHeight: 2.6 } },
        { id: 'up', levelId: 'upper', kind: 'ROOM', roomType: null, x: 11, z: 5, rotationY: 0, elevation: 0, placed: true, captureManaged: false, room: { id: 'room-up', name: 'Oda', ceilingHeight: 2.6 } },
      ]);
      tx.$queryRaw.mockResolvedValue([]);
      await service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('low', 'up') });
      expect(seedMock).toHaveBeenCalledTimes(1);
      expect(seedMock.mock.calls[0]![1]).toEqual({ spaceAId: 'low', spaceBId: 'up' });
      expect(tx.homeConnection.update).toHaveBeenCalledWith({ where: { id: 'stair' }, data: { params: seed } });
      expect(tx.homeConnection.findMany).toHaveBeenNthCalledWith(1, { where: { homeId: 'home', source: 'CAPTURE', kind: 'STAIR' }, select: expect.any(Object) });
    });

    it('does no seeding work when no CAPTURE stair has both ends in the block', async () => {
      seedMock.mockReset();
      const { service, tx } = run([member('a'), member('b')]);
      tx.homeConnection.findMany.mockResolvedValueOnce([{ spaceAId: 'a', spaceBId: 'old' }]);
      await service.placeCaptureBlock('user', 'home', SESSION, { baseUpdatedAt: BASE, spaces: poses('a', 'b') });
      expect(seedMock).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });
  });
});
