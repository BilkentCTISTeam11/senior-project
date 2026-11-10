import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { HomesService, roomGeometries } from './homes.service';

const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?');

function setup() {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    home: { updateMany: vi.fn(async () => ({ count: 0 })), count: vi.fn(async () => 0) },
  };
  const prisma = {
    room: { findFirst: vi.fn(async () => ({ id: 'room' })) },
    home: { findFirst: vi.fn(async () => ({ id: 'target' })) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const service = new HomesService(prisma as unknown as PrismaService);
  vi.spyOn(service, 'ensureHomeNow').mockResolvedValue({ homeId: 'source', spaceId: 'space' });
  return { service, prisma, tx };
}

describe('HomesService.moveSpace locking (review fix 1/2)', () => {
  it('locks both homes FOR NO KEY UPDATE, only rows of the caller, in id order', async () => {
    const { service, tx } = setup();
    // The §5.1 lock then finds nothing (404): enough to stop right after the row locks.
    await expect(service.moveSpace('user', 'target', { roomId: 'room', levelId: 'level' })).rejects.toBeInstanceOf(NotFoundException);
    const lock = tx.$queryRaw.mock.calls.map((c) => ({ sql: sqlOf(c as unknown[]), values: (c as unknown[]).slice(1) }))
      .find((c) => c.sql.includes('FROM homes'));
    expect(lock).toBeDefined();
    expect(lock!.sql).toMatch(/FOR NO KEY UPDATE\s*$/);
    expect(lock!.sql).not.toMatch(/FOR UPDATE/);
    expect(lock!.sql).toContain('user_id = ?');
    expect(lock!.values).toEqual(['source', 'target', 'user']);
  });

  it('checks the target home is the caller’s before taking any lock', async () => {
    const { service, prisma, tx } = setup();
    prisma.home.findFirst.mockResolvedValue(null as never);
    await expect(service.moveSpace('user', 'foreign', { roomId: 'room', levelId: 'level' })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.home.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'foreign', userId: 'user', deletedAt: null, spaces: { some: expect.anything() } }) }));
    expect(service.ensureHomeNow).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('roomGeometries (P3-2g §5.1)', () => {
  const floorPolygon = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const wall = { id: 'w', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
  const read = async (row: Record<string, unknown>) => {
    const db = { $queryRaw: vi.fn(async () => [{ id: 'r', floor_polygon: floorPolygon, openings: [], structure_openings: null, structures: null, ...row }]) };
    const map = await roomGeometries(db as never, ['r']);
    return { geometry: map.get('r'), sql: sqlOf(db.$queryRaw.mock.calls[0] as unknown[]) };
  };

  it('reads the structures slice with the other geometry', async () => {
    const { geometry, sql } = await read({ structures: [wall] });
    expect(sql).toContain("document->'structures' AS structures");
    expect(geometry?.structures).toEqual([wall]);
  });

  it('gives [] for absent structures', async () => {
    expect((await read({ structures: null })).geometry?.structures).toEqual([]);
  });

  it('degrades malformed structures to [] without making the space invalid', async () => {
    for (const structures of [[{ id: 'w', kind: 'ROOF' }], 'oops', [{ ...wall, width: -1 }]]) {
      const { geometry } = await read({ structures });
      expect(geometry).not.toBeNull();
      expect(geometry?.structures).toEqual([]);
      expect(geometry?.floorPolygon).toEqual(floorPolygon);
    }
  });

  it('reads the stairs boxes slim (P3-6l): geometry and the resolved category only, hidden and broken ones skipped', async () => {
    const box = { category: 'structure.stairs', rawCategory: 'stairs', visible: true, width: 1.1, depth: 1.6, height: 1.3, position: { x: 0.5, y: 0, z: 0.8 }, rotationY: 3.14 };
    const { geometry, sql } = await read({ stair_objects: [box, { ...box, visible: false }, { ...box, width: 'x' }, { ...box, category: 'seating.sofa', rawCategory: 'sofa' }] });
    expect(sql).toContain("'position', o->'position'");
    expect(geometry?.hasCapturedStairs).toBe(true);
    expect(geometry?.stairObjects).toEqual([{ category: 'structure.stairs', width: 1.1, depth: 1.6, height: 1.3, position: { x: 0.5, y: 0, z: 0.8 }, rotationY: 3.14 }]);
    expect((await read({ stair_objects: null })).geometry?.stairObjects).toEqual([]);
  });

  it('reads raisedAreas leniently (P3-3c C0)', async () => {
    const area = { id: 'ra', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.15 };
    const ok = await read({ raised_areas: [area] });
    expect(ok.sql).toContain("document->'raisedAreas' AS raised_areas");
    expect(ok.geometry?.raisedAreas).toEqual([area]);
    expect((await read({ raised_areas: null })).geometry?.raisedAreas).toEqual([]);
    const bad = await read({ raised_areas: [{ id: 'x', width: -1 }] });
    expect(bad.geometry).not.toBeNull();
    expect(bad.geometry?.raisedAreas).toEqual([]);
  });
});

describe('HomesService.updatePlacements (P3-3d)', () => {
  const stairParams = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.2 };
  function setupPlacements(rows: Record<string, unknown>[], stairs: Record<string, unknown>[] = []) {
    const tx = {
      home: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => 1) },
      homeSpace: { findMany: vi.fn(async () => rows), update: vi.fn() },
      homeConnection: { findMany: vi.fn(async () => stairs), update: vi.fn() },
      homeLevel: { findMany: vi.fn(async () => []) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new HomesService(prisma as unknown as PrismaService);
    const get = vi.spyOn(service, 'get').mockResolvedValue({ id: 'home' } as never);
    return { service, tx, get };
  }
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, x: 1, z: 2, rotationY: 0, placed: true, captureManaged: true, scanPose: null, ...extra });
  const BASE = '2026-11-10T10:00:00.000Z';

  it('rejects a space listed twice before touching the database', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'a', x: 0, z: 0, rotationY: 0 }, { id: 'a', x: 1, z: 1, rotationY: 0 }] }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(tx.home.updateMany).not.toHaveBeenCalled();
  });

  it('takes the home lock with the base first, and answers 404 for a space that is not a live space of the home', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'nope', x: 0, z: 0, rotationY: 0 }] })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.home.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'home', userId: 'u', updatedAt: new Date(BASE) }) }));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('a stale base is HOME_CHANGED (409) from the lock and nothing is read', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    tx.home.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'a', x: 5, z: 5, rotationY: 0 }] })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.homeSpace.findMany).not.toHaveBeenCalled();
  });

  it('writes only real moves: placed, captureManaged false and the scan pose the first time; no-ops are dropped', async () => {
    const { service, tx } = setupPlacements([row('a'), row('b', { x: 4, scanPose: { x: 9, z: 9, rotationY: 0 } }), row('c')]);
    await service.updatePlacements('u', 'home', {
      baseUpdatedAt: BASE,
      spaces: [{ id: 'a', x: 1.2, z: 2, rotationY: 0.1 }, { id: 'b', x: 4.5, z: 2, rotationY: 0 }, { id: 'c', x: 1 + 5e-7, z: 2, rotationY: 0 }],
    });
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(2);
    expect(tx.homeSpace.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { x: 1.2, z: 2, rotationY: 0.1, placed: true, captureManaged: false, scanPose: { x: 1, z: 2, rotationY: 0 } },
    });
    // b already has a scan pose: it is kept, not overwritten
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { x: 4.5, z: 2, rotationY: 0, placed: true, captureManaged: false } });
  });

  it('an unplaced space or one the user already placed records no scan pose; an unplaced one at its stored coordinates is placed', async () => {
    const { service, tx } = setupPlacements([row('u1', { placed: false, x: 0, z: 0 }), row('u2', { captureManaged: false })]);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'u1', x: 0, z: 0, rotationY: 0 }, { id: 'u2', x: 3, z: 3, rotationY: 0 }] });
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { x: 0, z: 0, rotationY: 0, placed: true, captureManaged: false } });
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'u2' }, data: { x: 3, z: 3, rotationY: 0, placed: true, captureManaged: false } });
  });

  it('re-bases the stairs of a moved lower space (only origin and direction), none for the upper space', async () => {
    const stairs = [{ id: 's1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: stairParams }];
    const { service, tx } = setupPlacements([row('hall', { x: 0, z: 0 }), row('up', { x: 0, z: 0 })], stairs);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'hall', x: 0.5, z: -0.25, rotationY: 0 }] });
    expect(tx.homeConnection.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { params: { ...stairParams, origin: [1.5, 0.75], direction: 0 } } });
    tx.homeConnection.update.mockClear();
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'up', x: 2, z: 2, rotationY: 0 }] });
    expect(tx.homeConnection.update).not.toHaveBeenCalled();
  });

  it('a re-based stair that would leave the valid range is 422 STAIR_PARAMS (the transaction rolls back)', async () => {
    const stairs = [{ id: 's1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: { ...stairParams, origin: [9999.5, 0] } }];
    const { service } = setupPlacements([row('hall', { x: 0, z: 0 }), row('up')], stairs);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'hall', x: 5, z: 0, rotationY: 0 }] })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('no real move writes nothing but the lock', async () => {
    const { service, tx, get } = setupPlacements([row('a')]);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'a', x: 1, z: 2, rotationY: 0 }] });
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeConnection.findMany).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalled();
  });
});
