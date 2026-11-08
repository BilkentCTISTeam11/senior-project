import { ConflictException, GoneException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { EntitlementsService } from '../../entitlements/entitlements.service';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { RoomsService } from '../../rooms/rooms.service';
import type { HomesService } from '../homes.service';
import type { CaptureHomeRoomDto, CaptureLayoutDto } from './dto/home-capture.dto';
import { HomeCaptureService } from './home-capture.service';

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
    },
    $queryRaw: vi.fn(async (): Promise<unknown[]> => []),
  };
  const prisma = {
    homeSpace: { findUnique: vi.fn(async (): Promise<unknown> => null) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const homes = {
    lock: vi.fn(async () => { order.push('lock'); }),
    get: vi.fn(async () => ({ id: 'home', levels: [], spaces: [], connections: [] })),
  };
  const rooms = {
    createCaptureInTx: vi.fn(async () => {
      order.push('room');
      return { room: { id: 'room-new', homeId: null, spaceId: null }, originShift: [0.5, 0.25] };
    }),
    enqueueCapture: vi.fn(async () => { order.push('enqueue'); }),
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
    expect(order).toEqual(['entitlement', 'lock', 'room', 'space', 'enqueue']);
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
