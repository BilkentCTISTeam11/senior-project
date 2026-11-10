import { NotFoundException } from '@nestjs/common';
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
