import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ObjectCropsService } from './object-crops.service';
import { cropStorageKey, sha256Hex } from './object-crops';
import { tinyJpeg } from './object-crops.fixtures';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const ROOM = '0198f1a2-0000-7000-8000-000000000002';
const REF = '0198f1a2-3b4c-7d5e-8f60-123456789abc';

/** An in-memory stand-in for the crop table and the private bucket, so "listing == rows" can be asserted. */
function harness(opts: { allowed?: boolean; storageOn?: boolean; room?: boolean } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const bucket = new Map<string, Buffer>();
  const rk = (w: { roomId: string; objectRef: string; index: number }) => `${w.roomId}/${w.objectRef}/${w.index}`;
  const state = { allowed: opts.allowed ?? true, room: opts.room ?? true, failUpsert: false };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: Record<string, any> = {
    $queryRaw: vi.fn(async () => (state.room ? [{ id: ROOM }] : [])),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    room: { findFirst: vi.fn(async () => (state.room ? { id: ROOM } : null)) },
    roomObjectCrop: {
      findUnique: vi.fn(async ({ where }) => {
        const row = rows.get(rk(where.roomId_objectRef_index));
        return row ? { id: rk(row as never), meta: null, createdAt: new Date(0), ...row } : null;
      }),
      update: vi.fn(async ({ where, data }) => {
        const row = [...rows.entries()].find(([k]) => k === where.id || (where.roomId_objectRef_index && k === rk(where.roomId_objectRef_index)));
        if (row) Object.assign(row[1], data);
        return row?.[1];
      }),
      count: vi.fn(async ({ where }) => [...rows.values()].filter((r) => r.roomId === where.roomId).length),
      upsert: vi.fn(async ({ where, create, update }) => {
        if (state.failUpsert) throw new Error('db down');
        const key = rk(where.roomId_objectRef_index);
        rows.set(key, rows.has(key) ? { ...rows.get(key), ...update } : { ...create });
        return rows.get(key);
      }),
      findMany: vi.fn(async ({ where, take }) =>
        [...rows.values()]
          .filter((r) => (where?.roomId ? r.roomId === where.roomId : true))
          .map((r) => ({ id: rk(r as never), createdAt: new Date(0), meta: null, ...r }))
          .slice(0, take ?? 1e9)),
      updateMany: vi.fn(async ({ where, data }) => {
        const row = rows.get(rk(where)); if (row) row.meta = data.meta; return { count: row ? 1 : 0 };
      }),
      deleteMany: vi.fn(async ({ where }) => {
        let count = 0;
        const skip: string[] = where?.AND?.[1]?.storageKey?.notIn ?? [];
        const base = where?.AND ? where.AND[0] : where;
        for (const [key, row] of [...rows]) {
          if (skip.includes(row.storageKey as string)) continue;
          const hit = !base || Object.keys(base).length === 0 || (base.roomId && row.roomId === base.roomId) || (base.userId && row.userId === base.userId) || (base.id && base.id.in.includes(key)) || (base.objectRef && row.objectRef === base.objectRef && row.index === base.index);
          if (hit) { rows.delete(key); count++; }
        }
        return { count };
      }),
    },
  };
  const storage = {
    enabled: opts.storageOn ?? true,
    put: vi.fn(async (key: string, body: Buffer) => { bucket.set(key, body); return key; }),
    delete: vi.fn(async (key: string) => { bucket.delete(key); }),
    list: vi.fn(async (prefix: string) => [...bucket.keys()].filter((k) => k.startsWith(prefix))),
  };
  const gate = { isAllowed: vi.fn(async () => state.allowed) };
  const service = new ObjectCropsService(prisma as never, gate as never, storage as never);
  return { service, prisma, storage, gate, rows, bucket, state };
}
const put = (h: ReturnType<typeof harness>, body = tinyJpeg(), index = 0, bin = 2, ref = REF) => h.service.putCrop(USER, ROOM, ref, index, bin, body);

describe('ObjectCropsService', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('flag off, storage off, other or deleted room: 404 and nothing is written', async () => {
    h.state.allowed = false;
    await expect(put(h)).rejects.toMatchObject({ response: { code: 'CROPS_DISABLED' } });
    h.state.allowed = true;
    h.state.room = false;
    await expect(put(h)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(h.prisma.room.findFirst).toHaveBeenCalledWith({ where: { id: ROOM, userId: USER, deletedAt: null }, select: { id: true } });
    const off = harness({ storageOn: false });
    await expect(put(off)).rejects.toMatchObject({ response: { code: 'CROPS_DISABLED' } });
    await expect(h.service.list(USER, ROOM)).rejects.toThrow();
    await expect(h.service.deleteAll(USER, ROOM)).rejects.toThrow();
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.bucket.size + h.rows.size).toBe(0);
  });

  it('deleting a room\'s crops needs only ownership: no flag, no storage-enabled check', async () => {
    h.state.allowed = false;
    await put(harness(), tinyJpeg());
    h.state.allowed = false;
    h.bucket.set(`u/${USER}/rooms/${ROOM}/crops/${REF}/0.jpg`, Buffer.from('x'));
    expect(await h.service.deleteAll(USER, ROOM)).toEqual({ deleted: 0 });
    expect(h.bucket.size).toBe(0);
    expect(h.gate.isAllowed).not.toHaveBeenCalled();
    h.state.room = false;
    await expect(h.service.deleteAll(USER, ROOM)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('refuses non-JPEG bytes, a bad azimuth bin and an oversize or empty body with 400', async () => {
    for (const bad of [Buffer.from('not a jpeg at all'), Buffer.alloc(0), tinyJpeg(64, 48, 204_800)]) {
      await expect(put(h, bad)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    }
    for (const bin of [-1, 8, 1.5, Number.NaN]) await expect(put(h, tinyJpeg(), 0, bin)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    await expect(put(h, tinyJpeg(5000, 100))).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    expect(h.storage.put).not.toHaveBeenCalled();
  });

  it('stores one crop under the room prefix and records sha256, size and bin', async () => {
    const jpeg = tinyJpeg(448, 300);
    expect(await put(h, jpeg, 3, 5)).toEqual({ objectRef: REF, index: 3, sha256: sha256Hex(jpeg), bytes: jpeg.length, status: 'stored' });
    const key = cropStorageKey(USER, ROOM, REF, 3);
    expect(h.bucket.get(key)).toEqual(jpeg);
    expect(h.storage.put).toHaveBeenCalledWith(key, jpeg, 'image/jpeg', { metadata: { sha256: sha256Hex(jpeg) } });
    expect(h.prisma.roomObjectCrop.upsert.mock.calls[0]![0].create).toMatchObject({
      roomId: ROOM, userId: USER, objectRef: REF, index: 3, width: 448, height: 300, azimuthBin: 5, storageKey: key, bytes: jpeg.length,
    });
  });

  it('a retry with the same sha256 on the same index writes nothing; another sha256 overwrites', async () => {
    const a = tinyJpeg(64, 48);
    await put(h, a);
    h.storage.put.mockClear(); h.prisma.roomObjectCrop.upsert.mockClear();
    expect((await put(h, a)).status).toBe('unchanged');
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.prisma.roomObjectCrop.upsert).not.toHaveBeenCalled();
    const b = tinyJpeg(64, 48, 10);
    expect((await put(h, b)).status).toBe('stored');
    expect(h.storage.put).toHaveBeenCalledTimes(1);
    expect(h.rows.size).toBe(1);
    expect(h.bucket.get(cropStorageKey(USER, ROOM, REF, 0))).toEqual(b);
  });

  it('the same image with another azimuth bin updates the bin only', async () => {
    const a = tinyJpeg();
    await put(h, a, 0, 1);
    h.storage.put.mockClear();
    expect((await put(h, a, 0, 6)).status).toBe('unchanged');
    expect(h.rows.get(`${ROOM}/${REF}/0`)!.azimuthBin).toBe(6);
    expect(h.storage.put).not.toHaveBeenCalled();
  });

  it('a database failure writes no object', async () => {
    h.state.failUpsert = true;
    await expect(put(h)).rejects.toThrow('db down');
    expect(h.bucket.size).toBe(0);
    expect(h.storage.put).not.toHaveBeenCalled();
  });

  it('a failed object write drops a new row, and restores the old row of an overwrite', async () => {
    h.storage.put.mockRejectedValueOnce(new Error('bucket down'));
    await expect(put(h)).rejects.toThrow('bucket down');
    expect(h.rows.size).toBe(0);
    const a = tinyJpeg();
    await put(h, a, 0, 3);
    h.storage.put.mockRejectedValueOnce(new Error('bucket down'));
    await expect(put(h, tinyJpeg(64, 48, 9), 0, 4)).rejects.toThrow('bucket down');
    expect(h.rows.get(`${ROOM}/${REF}/0`)).toMatchObject({ sha256: sha256Hex(a), azimuthBin: 3 });
    expect(h.bucket.get(cropStorageKey(USER, ROOM, REF, 0))).toEqual(a);
  });

  it('the row is written inside a transaction that locks the live room row; a room deleted meanwhile is refused', async () => {
    await put(h);
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(String((h.prisma.$queryRaw.mock.calls[0] as unknown[][])[0]!.join('?'))).toMatch(/FOR UPDATE/);
    h.prisma.$queryRaw.mockResolvedValueOnce([]);
    await expect(put(h, tinyJpeg(64, 48, 2), 1)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(h.bucket.size).toBe(1);
  });

  it('a room keeps at most 200 crops (counted inside the transaction)', async () => {
    for (let i = 0; i < 200; i++) h.rows.set(`${ROOM}/o${i}/0`, { roomId: ROOM, objectRef: `o${i}`, index: 0 });
    await expect(put(h)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    expect(h.storage.put).not.toHaveBeenCalled();
  });

  it('list returns the rows and deleteAll empties the bucket prefix and the rows (listing == rows)', async () => {
    await put(h, tinyJpeg(64, 48), 0, 1);
    await put(h, tinyJpeg(64, 48, 3), 1, 2);
    h.bucket.set(`u/${USER}/rooms/${ROOM}/crops/orphan/0.jpg`, Buffer.from('x')); // an object without a row
    const listed = await h.service.list(USER, ROOM);
    expect(listed.crops.map((c) => [c.objectRef, c.index, c.azimuthBin])).toEqual([[REF, 0, 1], [REF, 1, 2]]);
    const keys = [...h.bucket.keys()].filter((k) => k.includes(REF)).sort();
    expect(keys).toEqual(listed.crops.map((c) => cropStorageKey(USER, ROOM, c.objectRef, c.index)).sort());
    expect(await h.service.deleteAll(USER, ROOM)).toEqual({ deleted: 2 });
    expect(h.bucket.size).toBe(0);
    expect(h.rows.size).toBe(0);
  });

  it('setManifest sets metadata on stored rows only and bounds its size', async () => {
    await put(h);
    const dto = { objects: [{ objectRef: REF.toUpperCase(), crops: [{ index: 0, meta: { score: 0.9 } }, { index: 1, meta: { score: 0.1 } }] }] };
    expect(await h.service.setManifest(USER, ROOM, dto)).toEqual({ updated: 1 });
    expect(h.rows.get(`${ROOM}/${REF}/0`)!.meta).toEqual({ score: 0.9 });
    await expect(h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ index: 0, meta: { x: 'y'.repeat(5000) } }] }] })).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
  });

  it('purgeRoomBestEffort never throws; purgeUser removes crop objects of every room of the account only', async () => {
    h.storage.list.mockRejectedValueOnce(new Error('bucket down'));
    await expect(h.service.purgeRoomBestEffort(USER, ROOM)).resolves.toBeUndefined();
    await put(h);
    h.bucket.set(`u/${USER}/rooms/other-room/crops/x/0.jpg`, Buffer.from('x'));
    h.bucket.set(`u/${USER}/rooms/other-room/other/y.bin`, Buffer.from('keep'));
    h.bucket.set('u/someone-else/rooms/r/crops/x/0.jpg', Buffer.from('keep'));
    await h.service.purgeUser(USER);
    expect([...h.bucket.keys()].sort()).toEqual([`u/${USER}/rooms/other-room/other/y.bin`, 'u/someone-else/rooms/r/crops/x/0.jpg']);
    expect(h.rows.size).toBe(0);
  });

  it('purgeUser pages without a cap, keeps rows whose object could not be deleted and throws', async () => {
    for (let i = 0; i < 12_000; i++) h.bucket.set(`u/${USER}/rooms/${ROOM}/crops/${REF}/x${i}.jpg`, Buffer.alloc(0));
    await put(h);
    const poison = cropStorageKey(USER, ROOM, REF, 0);
    h.storage.delete.mockImplementation(async (key: string) => { if (key === poison) throw new Error('nope'); h.bucket.delete(key); });
    await expect(h.service.purgeUser(USER)).rejects.toThrow('1 crop objects could not be deleted');
    expect(h.bucket.size).toBe(1);
    expect(h.rows.size).toBe(1);
    expect(h.storage.list).toHaveBeenCalledWith(`u/${USER}/rooms/`);
    h.storage.delete.mockImplementation(async (key: string) => { h.bucket.delete(key); });
    expect(await h.service.purgeAll()).toBe(1);
    expect(h.bucket.size + h.rows.size).toBe(0);
  });

  it('the sweep skips a row whose delete failed, carries on with the next rows and reports it', async () => {
    const batch = [{ id: 'a', storageKey: 'k/a' }, { id: 'b', storageKey: 'k/b' }, { id: 'c', storageKey: 'k/c' }];
    h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce(batch as never).mockResolvedValueOnce([{ id: 'd', storageKey: 'k/d' }] as never).mockResolvedValueOnce([]);
    h.storage.delete.mockImplementation(async (key: string) => { if (key === 'k/b') throw new Error('poison'); });
    h.prisma.roomObjectCrop.deleteMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length }));
    expect(await h.service.sweep(new Date())).toEqual({ removed: 3, failed: 1 });
    expect(h.prisma.roomObjectCrop.deleteMany.mock.calls[0]![0].where).toEqual({ id: { in: ['a', 'c'] } });
    const second = h.prisma.roomObjectCrop.findMany.mock.calls[1]![0];
    expect(second.orderBy).toEqual({ id: 'asc' });
    expect(JSON.stringify(second.where)).toContain('"id":{"gt":"c"}');
  });

  it('the scheduled sweep runs only for the process that gets the advisory lock', async () => {
    h.prisma.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    expect(await h.service.sweepExclusive()).toBeNull();
    expect(h.prisma.roomObjectCrop.findMany).not.toHaveBeenCalled();
    h.prisma.$queryRaw.mockResolvedValueOnce([{ locked: true }]);
    h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce([]);
    expect(await h.service.sweepExclusive()).toEqual({ removed: 0, failed: 0 });
  });

  it('the retention sweep asks for old crops, deleted rooms or accounts and accounts without the flag, objects before rows', async () => {
    await put(h);
    const order: string[] = [];
    h.storage.delete.mockImplementation(async () => { order.push('object'); });
    h.prisma.roomObjectCrop.deleteMany.mockImplementationOnce(async () => { order.push('rows'); return { count: 1 }; });
    h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce([{ id: 'x', storageKey: cropStorageKey(USER, ROOM, REF, 0) }] as never).mockResolvedValueOnce([]);
    const now = new Date('2026-11-08T00:00:00Z');
    expect(await h.service.sweep(now)).toEqual({ removed: 1, failed: 0 });
    expect(order).toEqual(['object', 'rows']);
    const where = h.prisma.roomObjectCrop.findMany.mock.calls[0]![0].where;
    expect(where.OR[0]).toEqual({ createdAt: { lt: new Date('2026-10-09T00:00:00Z') } });
    expect(JSON.stringify(where)).toContain('ROOM_DETECTOR');
    expect(JSON.stringify(where)).toContain('deletedAt');
  });

  it('does not need a registered detector model: the gate is the only dependency of the crop path', async () => {
    expect((await put(h)).status).toBe('stored');
    expect(h.gate.isAllowed).toHaveBeenCalledWith(USER);
  });
});
