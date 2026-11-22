import { ForbiddenException } from '@nestjs/common';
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
  const rk = (w: { roomId: string; objectRef: string; index: number; kind?: string }) => `${w.roomId}/${w.objectRef}/${w.kind === 'GEN' ? 'gen-' : ''}${w.index}`;
  const state = { allowed: opts.allowed ?? true, room: opts.room ?? true, failUpsert: false, consent: { OBJECT_PHOTOS: true, OBJECT_PHOTOS_GEN: true } as Record<string, boolean> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: Record<string, any> = {
    $queryRaw: vi.fn(async () => (state.room ? [{ id: ROOM }] : [])),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    room: { findFirst: vi.fn(async () => (state.room ? { id: ROOM } : null)) },
    roomObjectCrop: {
      findUnique: vi.fn(async ({ where }) => {
        const row = rows.get(rk(where.roomId_objectRef_kind_index));
        return row ? { id: rk(row as never), meta: null, createdAt: new Date(0), ...row } : null;
      }),
      update: vi.fn(async ({ where, data }) => {
        const row = [...rows.entries()].find(([k]) => k === where.id || (where.roomId_objectRef_kind_index && k === rk(where.roomId_objectRef_kind_index)));
        if (row) Object.assign(row[1], data);
        return row?.[1];
      }),
      count: vi.fn(async ({ where }) => [...rows.values()].filter((r) => r.roomId === where.roomId && (!where.kind || (r.kind ?? 'MATCH') === where.kind)).length),
      upsert: vi.fn(async ({ where, create, update }) => {
        if (state.failUpsert) throw new Error('db down');
        const key = rk(where.roomId_objectRef_kind_index);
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
          const hit = !base || Object.keys(base).length === 0 || (base.roomId && row.roomId === base.roomId) || (base.userId && row.userId === base.userId) || (base.id && base.id.in.includes(key)) || (base.objectRef && row.objectRef === base.objectRef && row.index === base.index && (row.kind ?? 'MATCH') === (base.kind ?? 'MATCH'));
          const kindOk = !base?.kind?.in || base.kind.in.includes((row.kind as string | undefined) ?? 'MATCH');
          if (hit && kindOk) { rows.delete(key); count++; }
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
  const gate = {
    isAllowed: vi.fn(async () => state.allowed),
    assertConsent: vi.fn(async (_user: string, type: string) => { if (!state.consent[type]) throw new ForbiddenException({ code: `${type}_CONSENT_REQUIRED` }); }),
  };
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
    expect(await put(h, jpeg, 3, 5)).toEqual({ objectRef: REF, kind: 'MATCH', index: 3, sha256: sha256Hex(jpeg), bytes: jpeg.length, status: 'stored' });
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

  describe('M9-4 PHOTO trigger', () => {
    const dto = { objects: [{ objectRef: REF, crops: [{ index: 0, meta: { score: 1 } }] }] } as never;
    it('the manifest PUT queues the PHOTO pass after its writes; a refused manifest queues nothing', async () => {
      const matcher = { onCropManifest: vi.fn(async () => undefined) };
      const service = new ObjectCropsService(h.prisma as never, h.gate as never, h.storage as never, undefined, matcher as never);
      await put(h);
      await service.setManifest(USER, ROOM, dto);
      expect(matcher.onCropManifest).toHaveBeenCalledWith(ROOM);
      matcher.onCropManifest.mockClear();
      h.state.consent.OBJECT_PHOTOS = false;
      await expect(service.setManifest(USER, ROOM, dto)).rejects.toMatchObject({ status: 403 });
      await expect(service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ index: 9, meta: {} }] }] } as never)).rejects.toBeDefined();
      expect(matcher.onCropManifest).not.toHaveBeenCalled();
    });
    it('deleting crops, purging a room or an account and the retention sweep drop the PHOTO runs whose crops are gone', async () => {
      const matcher = { onCropManifest: vi.fn(), dropPhotoRunsWithoutCrops: vi.fn(async () => 0) };
      const service = new ObjectCropsService(h.prisma as never, h.gate as never, h.storage as never, undefined, matcher as never);
      await service.deleteAll(USER, ROOM);
      expect(matcher.dropPhotoRunsWithoutCrops).toHaveBeenLastCalledWith({ roomId: ROOM, userId: USER });
      await service.purgeObjectData(USER, ROOM);
      expect(matcher.dropPhotoRunsWithoutCrops).toHaveBeenLastCalledWith({ roomId: ROOM, userId: USER });
      await service.purgeObjectData(USER);
      expect(matcher.dropPhotoRunsWithoutCrops).toHaveBeenLastCalledWith({ userId: USER });
    });
    it('without an enqueuer (scripts, older tests) the manifest works as before', async () => {
      await put(h);
      expect(await h.service.setManifest(USER, ROOM, dto)).toEqual({ updated: 1 });
    });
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
    const failure = await h.service.purgeUser(USER).catch((e: Error) => e);
    expect((failure as Error).message).toBe('1 crop objects could not be deleted'); // no account or room id in the message
    expect((failure as Error).message).not.toContain(USER);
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

  it('the scheduled sweep also nulls the detection summaries and strips the surface copies of deleted rooms and accounts and of accounts without ROOM_DETECTOR (no age limit)', async () => {
    h.prisma.$queryRaw.mockResolvedValueOnce([{ locked: true }]);
    h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce([]);
    h.prisma.$executeRaw.mockClear();
    await h.service.sweepExclusive();
    const sql = h.prisma.$executeRaw.mock.calls.map((c: unknown[][]) => String(c[0]!.join('?')));
    expect(sql).toHaveLength(5);
    expect(sql[0]).toMatch(/UPDATE rooms r SET detection_summary = NULL/);
    expect(sql[1]).toMatch(/UPDATE room_match_runs m SET proposal = proposal - 'surface'/);
    expect(sql[2]).toMatch(/UPDATE room_match_design_state s/);
    // audit 2026-11-15 (LOW): then the run and review-state rows of soft-deleted rooms go (a best-effort dropRoomRuns that failed leaves them)
    expect(sql[3]).toMatch(/DELETE FROM room_match_design_state s .*r\.deleted_at IS NOT NULL/s);
    expect(sql[4]).toMatch(/DELETE FROM room_match_runs m .*r\.deleted_at IS NOT NULL/s);
    for (const q of sql.slice(0, 3)) {
      expect(q).toMatch(/deleted_at IS NOT NULL/);
      expect(q).toMatch(/NOT \('ROOM_DETECTOR' = ANY\(u\.features\)\)/);
      expect(q).not.toMatch(/interval|now\(\)|created_at|updated_at/i); // owner decision: no N-day expiry
    }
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
    // M9-3W: a withdrawn, not re-granted CAPTURE consent is a sweep reason too (and never-granted accounts are not).
    const withdrawn = where.OR.find((c: { user?: { consents?: unknown } }) => c.user?.consents);
    expect(withdrawn.user.consents).toEqual({ some: { type: 'CAPTURE', withdrawnAt: { not: null } }, none: { type: 'CAPTURE', withdrawnAt: null } });
    // M9-3b: a withdrawn photo consent removes everything; a withdrawn generation consent removes the GEN crops only.
    const consentOf = (type: string) => where.OR.find((c: { user?: { consents?: { some?: { type?: string } } }; kind?: string }) => c.user?.consents?.some?.type === type);
    expect(consentOf('OBJECT_PHOTOS').kind).toBeUndefined();
    expect(consentOf('OBJECT_PHOTOS_GEN').kind).toBe('GEN');
  });

  describe('consent gates (M9-3b)', () => {
    it('a crop PUT without OBJECT_PHOTOS is a 403 before any room lookup, and list/manifest too; delete stays open', async () => {
      h.state.consent.OBJECT_PHOTOS = false;
      await expect(put(h)).rejects.toMatchObject({ status: 403 });
      await expect(h.service.list(USER, ROOM)).rejects.toMatchObject({ status: 403 });
      await expect(h.service.setManifest(USER, ROOM, { objects: [] } as never)).rejects.toMatchObject({ status: 403 });
      expect(h.prisma.room.findFirst).not.toHaveBeenCalled();
      expect(h.storage.put).not.toHaveBeenCalled();
      expect(await h.service.deleteAll(USER, ROOM)).toEqual({ deleted: 0 });
    });
    it('the flag/plan 404 still comes before the consent 403', async () => {
      h.state.allowed = false;
      h.state.consent.OBJECT_PHOTOS = false;
      await expect(put(h)).rejects.toMatchObject({ status: 404, response: { code: 'CROPS_DISABLED' } });
      expect(h.gate.assertConsent).not.toHaveBeenCalled();
    });
    it('a GEN photo also needs OBJECT_PHOTOS_GEN; a matching crop does not', async () => {
      h.state.consent.OBJECT_PHOTOS_GEN = false;
      await expect(h.service.putCrop(USER, ROOM, REF, 0, 1, tinyJpeg(), 'GEN')).rejects.toMatchObject({ status: 403, response: { code: 'OBJECT_PHOTOS_GEN_CONSENT_REQUIRED' } });
      await expect(put(h)).resolves.toMatchObject({ status: 'stored' });
      await expect(h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 0, meta: {} }] }] } as never)).rejects.toMatchObject({ status: 403 });
    });
    it('a GEN-only purge removes the GEN crops and keeps the matching crops', async () => {
      await put(h);
      await h.service.putCrop(USER, ROOM, REF, 0, 1, tinyJpeg(), 'GEN');
      expect(h.rows.size).toBe(2);
      await h.service.purgeObjectData(USER, undefined, { kinds: ['GEN'] });
      expect([...h.bucket.keys()]).toEqual([cropStorageKey(USER, ROOM, REF, 0)]);
      expect([...h.rows.values()].map((r) => r.kind ?? 'MATCH')).toEqual(['MATCH']);
      await h.service.purgeObjectData(USER);
      expect(h.rows.size + h.bucket.size).toBe(0);
    });
  });

  describe('purgeObjectData (M9-3W)', () => {
    const generated = (result = { objects: 2, cleared: 1, kept: 0, failed: 0 }) => ({ purgeGenerated: vi.fn(async () => result), sweepGenerated: vi.fn(async () => result) });
    const withGenerated = (g: ReturnType<typeof generated>) => new ObjectCropsService(h.prisma as never, h.gate as never, h.storage as never, g as never);

    it('purges crops and generated models of the account or of one room and says done', async () => {
      await put(h);
      const g = generated();
      const service = withGenerated(g);
      expect(await service.purgeObjectData(USER)).toEqual({ purge: 'done', crops: 1, generated: { objects: 2, cleared: 1, kept: 0, failed: 0 } });
      expect(g.purgeGenerated).toHaveBeenCalledWith(USER, undefined);
      expect(h.bucket.size + h.rows.size).toBe(0);
      await service.purgeObjectData(USER, ROOM);
      expect(g.purgeGenerated).toHaveBeenLastCalledWith(USER, ROOM);
    });

    it('is idempotent and works without the generated part (the crops-only script)', async () => {
      expect(await h.service.purgeObjectData(USER)).toEqual({ purge: 'done', crops: 0, generated: { objects: 0, cleared: 0, kept: 0, failed: 0 } });
      expect(await h.service.purgeObjectData(USER)).toMatchObject({ purge: 'done', crops: 0 });
    });

    it('a storage failure is pending, keeps the row (the retry marker), still runs the model part, and a retry says done', async () => {
      await put(h);
      const g = generated();
      const service = withGenerated(g);
      h.storage.delete.mockRejectedValueOnce(new Error('bucket down'));
      const first = await service.purgeObjectData(USER);
      expect(first.purge).toBe('pending');
      expect(g.purgeGenerated).toHaveBeenCalledTimes(1);
      expect(h.rows.size).toBe(1);
      expect(await service.purgeObjectData(USER)).toMatchObject({ purge: 'done', crops: 1 });
      expect(h.rows.size).toBe(0);
    });

    it('a model failure (failed > 0 or a throw) is pending and the crop part still ran', async () => {
      await put(h);
      const failing = generated({ objects: 0, cleared: 0, kept: 0, failed: 1 });
      expect((await withGenerated(failing).purgeObjectData(USER)).purge).toBe('pending');
      expect(h.rows.size).toBe(0);
      const throwing = generated();
      throwing.purgeGenerated.mockRejectedValueOnce(new Error('db down'));
      expect((await withGenerated(throwing).purgeObjectData(USER)).purge).toBe('pending');
    });

    it('best-effort variants never throw, even for a malformed id, and report the outcome', async () => {
      const service = withGenerated(generated());
      await expect(service.purgeRoomBestEffort('../x', ROOM)).resolves.toBeUndefined();
      await expect(service.purgeUserBestEffort('nope')).resolves.toBeUndefined();
      expect(await service.purgeUserBestEffort(USER)).toEqual({ purge: 'done' });
    });

    it('concurrent withdrawals of one account share one purge', async () => {
      const g = generated();
      const service = withGenerated(g);
      await Promise.all([service.purgeUserBestEffort(USER), service.purgeUserBestEffort(USER), service.purgeUserBestEffort(USER)]);
      expect(g.purgeGenerated).toHaveBeenCalledTimes(1);
      await service.purgeUserBestEffort(USER);
      expect(g.purgeGenerated).toHaveBeenCalledTimes(2);
    });

    it('logs counts and never an id', async () => {
      const service = withGenerated(generated());
      const log = vi.spyOn((service as unknown as { log: { log: () => void } }).log, 'log');
      await service.purgeObjectData(USER, ROOM);
      expect(JSON.stringify(log.mock.calls)).not.toContain(USER);
      expect(JSON.stringify(log.mock.calls)).not.toContain(ROOM);
    });

    it('purgeUser and purgeRoom refuse a non-UUID id (it would become part of a bucket prefix)', async () => {
      await expect(h.service.purgeUser('x/../y')).rejects.toThrow('UUID');
      await expect(h.service.purgeRoom(USER, '../z')).rejects.toThrow('UUID');
      expect(h.storage.list).not.toHaveBeenCalled();
    });

    it('the scheduled sweep also runs the model pass and reports it', async () => {
      const g = generated({ objects: 1, cleared: 1, kept: 0, failed: 0 });
      const service = withGenerated(g);
      h.prisma.$queryRaw.mockResolvedValueOnce([{ locked: true }]);
      h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce([]);
      expect(await service.sweepExclusive()).toEqual({ removed: 0, failed: 0, generated: { objects: 1, cleared: 1, kept: 0, failed: 0 } });
      expect(g.sweepGenerated).toHaveBeenCalledTimes(1);
    });
  });

  describe('GEN crops (M9-1c2)', () => {
    const putGen = (body = tinyJpeg(), index = 0, bin = 2, ref = REF) => h.service.putCrop(USER, ROOM, ref, index, bin, body, 'GEN');
    const genKey = (index: number) => `u/${USER}/rooms/${ROOM}/crops/${REF}/gen-${index}.jpg`;

    it('cropStorageKey: MATCH unchanged, GEN is gen-<index>.jpg under the same crops prefix', () => {
      expect(cropStorageKey(USER, ROOM, REF, 3)).toBe(`u/${USER}/rooms/${ROOM}/crops/${REF}/3.jpg`);
      expect(cropStorageKey(USER, ROOM, REF, 3, 'MATCH')).toBe(`u/${USER}/rooms/${ROOM}/crops/${REF}/3.jpg`);
      expect(cropStorageKey(USER, ROOM, REF, 3, 'GEN')).toBe(genKey(3));
    });

    it('stores a GEN photo (up to 1 MB) beside a MATCH crop of the same index, keyed by kind', async () => {
      const big = tinyJpeg(800, 600, 500_000);
      expect(big.length).toBeGreaterThan(204_800);
      expect(await putGen(big, 1, 3)).toMatchObject({ index: 1, status: 'stored', bytes: big.length });
      await put(h, tinyJpeg(), 1, 5);
      expect(h.bucket.get(genKey(1))).toEqual(big);
      expect(h.bucket.has(cropStorageKey(USER, ROOM, REF, 1))).toBe(true);
      expect(h.rows.size).toBe(2);
      expect(h.prisma.roomObjectCrop.upsert.mock.calls[0]![0].create).toMatchObject({ kind: 'GEN', index: 1, azimuthBin: 3, storageKey: genKey(1) });
      expect(h.prisma.roomObjectCrop.upsert.mock.calls[0]![0].where).toEqual({ roomId_objectRef_kind_index: { roomId: ROOM, objectRef: REF, kind: 'GEN', index: 1 } });
    });

    it('refuses GEN over 1 MB, index 4, quadrant 4, non-JPEG; MATCH still refuses over 200 KB and bin 8', async () => {
      await expect(putGen(tinyJpeg(64, 48, 1_048_576))).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(putGen(tinyJpeg(), 4)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(putGen(tinyJpeg(), 0, 4)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(putGen(Buffer.from('nope'))).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(put(h, tinyJpeg(64, 48, 204_800))).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(put(h, tinyJpeg(), 0, 8)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      expect(h.storage.put).not.toHaveBeenCalled();
    });

    it('flag off, other room: 404 for GEN as well', async () => {
      h.state.allowed = false;
      await expect(putGen()).rejects.toMatchObject({ response: { code: 'CROPS_DISABLED' } });
      h.state.allowed = true; h.state.room = false;
      await expect(putGen()).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    });

    it('the same sha256 is unchanged, another overwrites; a failed object write restores the old GEN row', async () => {
      const a = tinyJpeg();
      await putGen(a, 0, 1);
      expect((await putGen(a, 0, 2)).status).toBe('unchanged');
      expect(h.rows.get(`${ROOM}/${REF}/gen-0`)!.azimuthBin).toBe(2);
      h.storage.put.mockRejectedValueOnce(new Error('bucket down'));
      await expect(putGen(tinyJpeg(64, 48, 9), 0, 3)).rejects.toThrow('bucket down');
      expect(h.rows.get(`${ROOM}/${REF}/gen-0`)).toMatchObject({ sha256: sha256Hex(a), azimuthBin: 2 });
      h.storage.put.mockRejectedValueOnce(new Error('bucket down'));
      await expect(putGen(tinyJpeg(), 2)).rejects.toThrow('bucket down');
      expect(h.rows.has(`${ROOM}/${REF}/gen-2`)).toBe(false);
    });

    it('caps are per kind: 400 GEN and 200 MATCH independently', async () => {
      for (let i = 0; i < 400; i++) h.rows.set(`${ROOM}/g${i}/gen-0`, { roomId: ROOM, objectRef: `g${i}`, kind: 'GEN', index: 0 });
      await expect(putGen()).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      expect((await put(h)).status).toBe('stored'); // 400 GEN rows do not count against MATCH
      const h2 = harness();
      for (let i = 0; i < 200; i++) h2.rows.set(`${ROOM}/o${i}/0`, { roomId: ROOM, objectRef: `o${i}`, index: 0 });
      expect((await h2.service.putCrop(USER, ROOM, REF, 0, 1, tinyJpeg(), 'GEN')).status).toBe('stored');
      await expect(put(h2)).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    });

    it('manifest: kind selects the row, meta cap 8 KB for GEN and 4 KB for MATCH, GEN index above 3 refused', async () => {
      await putGen(tinyJpeg(), 1);
      await put(h, tinyJpeg(), 1);
      const meta = { quadrant: 1, pad: 'y'.repeat(6000) };
      expect(await h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 1, meta }, { index: 1, meta: { m: 1 } }] }] })).toEqual({ updated: 2 });
      expect(h.rows.get(`${ROOM}/${REF}/gen-1`)!.meta).toEqual(meta);
      expect(h.rows.get(`${ROOM}/${REF}/1`)!.meta).toEqual({ m: 1 });
      await expect(h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ index: 1, meta }] }] })).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 1, meta: { x: 'y'.repeat(9000) } }] }] })).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
      await expect(h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 4, meta: {} }] }] })).rejects.toMatchObject({ response: { code: 'INVALID_CROP' } });
    });

    it('RS-01: a GEN manifest is observed (counts in the log, no ids), never rejected; an observation failure never fails the request', async () => {
      await putGen(tinyJpeg(), 1);
      const logs: unknown[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const logger = (h.service as any).log;
      const spy = vi.spyOn(logger, 'log').mockImplementation((entry: unknown) => { logs.push(entry); });
      const bad = { quadrant: 1, azimuthDeg: 120, matrixOrder: 'row-major' };
      expect(await h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 1, meta: bad }] }] })).toEqual({ updated: 1 });
      expect(h.rows.get(`${ROOM}/${REF}/gen-1`)!.meta).toEqual(bad);
      const entry = logs.find((l) => (l as { event?: string }).event === 'object_crops.gen_meta_observed') as Record<string, unknown>;
      expect(entry).toMatchObject({ mode: 'observe', crops: 1, clean: 0 });
      expect((entry.rules as Record<string, number>).DQ01_missing).toBe(1);
      expect(JSON.stringify(entry)).not.toContain(REF);
      expect(JSON.stringify(entry)).not.toContain(ROOM);
      h.prisma.roomObjectCrop.findMany.mockRejectedValueOnce(new Error('db down'));
      expect(await h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ kind: 'GEN', index: 1, meta: bad }] }] })).toEqual({ updated: 1 });
      logs.length = 0;
      await h.service.setManifest(USER, ROOM, { objects: [{ objectRef: REF, crops: [{ index: 0, meta: { score: 1 } }] }] });
      expect(logs.some((l) => (l as { event?: string }).event === 'object_crops.gen_meta_observed')).toBe(false);
      spy.mockRestore();
    });

    it('list returns kind and the GEN key joins the listing == rows invariant; deleteAll and purgeUser remove gen keys', async () => {
      await putGen(tinyJpeg(), 0);
      await put(h, tinyJpeg(), 0);
      const listed = await h.service.list(USER, ROOM);
      expect(listed.crops.map((c) => [c.kind, c.index])).toEqual(expect.arrayContaining([['GEN', 0], ['MATCH', 0]]));
      expect([...h.bucket.keys()].sort()).toEqual(listed.crops.map((c) => cropStorageKey(USER, ROOM, c.objectRef, c.index, c.kind)).sort());
      expect(await h.service.deleteAll(USER, ROOM)).toEqual({ deleted: 2 });
      expect(h.bucket.size + h.rows.size).toBe(0);
      await putGen(tinyJpeg(), 3);
      h.bucket.set(`u/${USER}/rooms/other/crops/z/gen-1.jpg`, Buffer.from('x'));
      h.bucket.set('u/someone-else/rooms/r/crops/x/gen-0.jpg', Buffer.from('keep'));
      await h.service.purgeUser(USER);
      expect([...h.bucket.keys()]).toEqual(['u/someone-else/rooms/r/crops/x/gen-0.jpg']);
      expect(h.rows.size).toBe(0);
      await putGen(tinyJpeg(), 2);
      expect(await h.service.purgeAll()).toBe(1);
      expect([...h.bucket.keys()].some((k) => k.includes('/gen-'))).toBe(false);
    });

    it('the retention sweep deletes a GEN row by its stored key', async () => {
      await putGen(tinyJpeg(), 0);
      h.prisma.roomObjectCrop.findMany.mockResolvedValueOnce([{ id: 'x', storageKey: genKey(0) }] as never).mockResolvedValueOnce([]);
      h.prisma.roomObjectCrop.deleteMany.mockImplementationOnce(async () => ({ count: 1 }));
      expect(await h.service.sweep(new Date())).toEqual({ removed: 1, failed: 0 });
      expect(h.bucket.has(genKey(0))).toBe(false);
    });
  });

  it('does not need a registered detector model: the gate is the only dependency of the crop path', async () => {
    expect((await put(h)).status).toBe('stored');
    expect(h.gate.isAllowed).toHaveBeenCalledWith(USER);
  });
});
