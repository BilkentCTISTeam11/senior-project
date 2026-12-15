import sharp from 'sharp';
import { UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DesignBakesService } from './design-bakes.service';
import type { DesignBake } from '../generated/prisma/client';

async function makeWebp(width = 64, height = 64): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 180, b: 150 } } })
    .webp({ quality: 80 })
    .toBuffer();
}

const SIG_A = 'a'.repeat(64);
const SIG_B = 'b'.repeat(64);
const SIG_C = 'c'.repeat(64);

/** AppConfigService stand-in: BAKE_UPLOADS_ENABLED on or off (S9 kill switch). */
function bakeConfig(enabled: boolean) {
  return { get: (key: string) => (key === 'BAKE_UPLOADS_ENABLED' ? enabled : undefined) } as never;
}
const bakesOn = bakeConfig(true);

function makeBakeRow(id: string, designId: string, sig: string, createdAt = new Date()): DesignBake {
  return {
    id,
    designId,
    designVersion: 1,
    sceneSignature: sig,
    resolution: 1024,
    itemResolution: 0,
    manifest: { version: 1 },
    dayShellKey: `bakes/${designId}/${id}/day-shell.webp`,
    dayShellUrl: `https://cdn.example/bakes/${designId}/${id}/day-shell.webp`,
    dayItemsKey: null,
    dayItemsUrl: null,
    nightShellKey: `bakes/${designId}/${id}/night-shell.webp`,
    nightShellUrl: `https://cdn.example/bakes/${designId}/${id}/night-shell.webp`,
    nightItemsKey: null,
    nightItemsUrl: null,
    totalBytes: 1000,
    createdAt,
  };
}

describe('S7-03 DesignBakesService', () => {
  it('uploads valid day+night WebP lightmaps, deducts zero credits, and evicts oldest bakes beyond bakeMaxPerDesign post-commit', async () => {
    const webp = await makeWebp(64, 64);
    const put = vi.fn(async (key: string) => `https://cdn.example/${key}`);
    const del = vi.fn(async () => undefined);
    const storage = { put, delete: del };
    const entitlements = {
      forUser: vi.fn(async () => ({ bakeMaxResolution: 1024, bakeMaxPerDesign: 2 })),
    };

    const rows: DesignBake[] = [
      makeBakeRow('b-old', 'd1', SIG_A, new Date('2026-12-01T00:00:00Z')),
      makeBakeRow('b-mid', 'd1', SIG_B, new Date('2026-12-02T00:00:00Z')),
    ];

    const prisma = {
      design: { findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => (where.id === 'd1' && where.userId === 'u1' ? { id: 'd1' } : null)) },
      designBake: {
        findMany: vi.fn(async () => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())),
        findUnique: vi.fn(async () => null),
        upsert: vi.fn(async ({ create }: { create: DesignBake }) => {
          const inserted = { ...create, createdAt: new Date('2026-12-08T00:00:00Z') };
          rows.push(inserted);
          return inserted;
        }),
        deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
          for (const id of where.id.in) {
            const idx = rows.findIndex((r) => r.id === id);
            if (idx >= 0) rows.splice(idx, 1);
          }
          return { count: where.id.in.length };
        }),
      },
      $queryRaw: vi.fn(async () => [{ id: 'd1' }]),
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    };

    const service = new DesignBakesService(prisma as never, entitlements as never, storage as never, bakesOn);
    const result = await service.upload(
      'u1',
      'd1',
      JSON.stringify({ designVersion: 3, sceneSignature: SIG_C, resolution: 1024, itemResolution: 0, manifest: { version: 1 } }),
      {
        dayShell: [{ buffer: webp } as Express.Multer.File],
        nightShell: [{ buffer: webp } as Express.Multer.File],
      },
    );

    expect(result.sceneSignature).toBe(SIG_C);
    expect(put).toHaveBeenCalledTimes(2);
    // Oldest bake ('b-old') evicted -> its 2 S3 keys deleted post-commit
    expect(del).toHaveBeenCalledWith('bakes/d1/b-old/day-shell.webp');
    expect(del).toHaveBeenCalledWith('bakes/d1/b-old/night-shell.webp');
    expect(rows.map((r) => r.sceneSignature)).toEqual([SIG_B, SIG_C]);
  });

  it('rejects non-WebP files, oversized dimensions, resolution above plan limit, invalid signature, and non-owners', async () => {
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const bigWebp = await makeWebp(1024, 1024);
    const storage = { put: vi.fn(), delete: vi.fn() };
    const entitlements = { forUser: vi.fn(async () => ({ bakeMaxResolution: 1024, bakeMaxPerDesign: 2 })) };
    const prisma = {
      design: { findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => (where.userId === 'u1' ? { id: 'd1' } : null)) },
    };
    const service = new DesignBakesService(prisma as never, entitlements as never, storage as never, bakesOn);

    // Non-owner -> 404
    await expect(service.list('u2', 'd1')).rejects.toThrow(/Design not found/);

    // Resolution > plan limit (2048 > 1024)
    await expect(
      service.upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 2048, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: bigWebp } as Express.Multer.File],
        nightShell: [{ buffer: bigWebp } as Express.Multer.File],
      }),
    ).rejects.toThrow(/exceeds plan limit/);

    // Invalid signature
    await expect(
      service.upload('u1', 'd1', { designVersion: 1, sceneSignature: 'not-hex', resolution: 512, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: bigWebp } as Express.Multer.File],
        nightShell: [{ buffer: bigWebp } as Express.Multer.File],
      }),
    ).rejects.toThrow(/64-char hex/);

    // Spoofed PNG uploaded as WebP
    await expect(
      service.upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 512, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: png } as Express.Multer.File],
        nightShell: [{ buffer: png } as Express.Multer.File],
      }),
    ).rejects.toMatchObject({ response: { code: 'BAKE_FILE_NOT_WEBP', details: { field: 'dayShell', format: 'png' } } });

    // S7-06f: not an image at all
    await expect(
      service.upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 512, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: Buffer.from('definitely not an image') } as Express.Multer.File],
        nightShell: [{ buffer: png } as Express.Multer.File],
      }),
    ).rejects.toMatchObject({ response: { code: 'BAKE_FILE_UNREADABLE', field: 'dayShell' } });

    // WebP dimensions (1024) > declared resolution (512)
    await expect(
      service.upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 512, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: bigWebp } as Express.Multer.File],
        nightShell: [{ buffer: bigWebp } as Express.Multer.File],
      }),
    ).rejects.toMatchObject({
      response: { code: 'BAKE_FILE_DIMENSIONS', details: { field: 'dayShell', width: 1024, height: 1024, maxDimension: 512 } },
    });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('S9 kill switch: with BAKE_UPLOADS_ENABLED off, upload is 422 FEATURE_DISABLED before any ownership, parsing or storage work', async () => {
    const webp = await makeWebp(64, 64);
    const storage = { put: vi.fn(), delete: vi.fn() };
    const entitlements = { forUser: vi.fn() };
    const prisma = { design: { findFirst: vi.fn(async () => ({ id: 'd1' })) } };
    const service = new DesignBakesService(prisma as never, entitlements as never, storage as never, bakeConfig(false));

    const err = await service
      .upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 64 as never, itemResolution: 0, manifest: {} }, {
        dayShell: [{ buffer: webp } as Express.Multer.File],
        nightShell: [{ buffer: webp } as Express.Multer.File],
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      code: 'FEATURE_DISABLED',
      details: { feature: 'BAKE_UPLOADS_ENABLED' },
    });
    expect(prisma.design.findFirst).not.toHaveBeenCalled();
    expect(entitlements.forUser).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('S9 kill switch: with BAKE_UPLOADS_ENABLED off, list and remove still work', async () => {
    const del = vi.fn(async () => undefined);
    const row = makeBakeRow('b1', 'd1', SIG_A);
    const prisma = {
      design: { findFirst: vi.fn(async () => ({ id: 'd1' })) },
      designBake: {
        findMany: vi.fn(async () => [row]),
        findFirst: vi.fn(async () => row),
        delete: vi.fn(async () => row),
      },
    };
    const entitlements = { forUser: vi.fn(async () => ({ bakeMaxResolution: 1024, bakeMaxPerDesign: 2 })) };
    const service = new DesignBakesService(prisma as never, entitlements as never, { put: vi.fn(), delete: del } as never, bakeConfig(false));

    const listed = await service.list('u1', 'd1');
    expect(listed.bakes).toHaveLength(1);
    await service.remove('u1', 'd1', 'b1');
    expect(prisma.designBake.delete).toHaveBeenCalledWith({ where: { id: 'b1' } });
    expect(del).toHaveBeenCalledWith('bakes/d1/b1/day-shell.webp');
  });

  it('purgeForDesignIds lists each design prefix, deletes every object (rowless ones too), then the rows; never throws', async () => {
    const del = vi.fn(async () => undefined);
    const listKeys = vi.fn(async (prefix: string) => [`${prefix}b1/day-shell.webp`, `${prefix}b1/night-shell.webp`, `${prefix}orphan/day-shell.webp`]);
    const deleteMany = vi.fn(async () => ({ count: 1 }));
    const prisma = { designBake: { deleteMany } };
    const service = new DesignBakesService(prisma as never, {} as never, { put: vi.fn(), delete: vi.fn(), deleteStrict: del, listKeys } as never, bakesOn);
    await service.purgeForDesignIds(['d1']);
    expect(listKeys).toHaveBeenCalledWith('bakes/d1/');
    expect(del).toHaveBeenCalledWith('bakes/d1/b1/day-shell.webp');
    expect(del).toHaveBeenCalledWith('bakes/d1/orphan/day-shell.webp');
    expect(deleteMany).toHaveBeenCalledWith({ where: { designId: 'd1' } });

    // A storage failure keeps the rows and does not throw (design/room delete must not fail on it).
    del.mockRejectedValueOnce(new Error('down'));
    deleteMany.mockClear();
    await expect(service.purgeForDesignIds(['d2'])).resolves.toBeUndefined();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('S9: new bake objects get a one-day cache header, not a year immutable (deleted bakes leave the edge cache)', async () => {
    const webp = await makeWebp(64, 64);
    const put = vi.fn(async (key: string, _body: Buffer, _type: string, _cacheControl?: string) => `https://cdn.example/${key}`);
    const prisma = {
      design: { findFirst: vi.fn(async () => ({ id: 'd1' })) },
      $transaction: vi.fn(async () => ({ row: makeBakeRow('b-new', 'd1', SIG_A), keysToDelete: [] })),
    };
    const entitlements = { forUser: vi.fn(async () => ({ bakeMaxResolution: 1024, bakeMaxPerDesign: 2 })) };
    const service = new DesignBakesService(prisma as never, entitlements as never, { put, delete: vi.fn() } as never, bakesOn);
    await service.upload('u1', 'd1', { designVersion: 1, sceneSignature: SIG_A, resolution: 256, itemResolution: 0, manifest: {} }, {
      dayShell: [{ buffer: webp } as Express.Multer.File],
      nightShell: [{ buffer: webp } as Express.Multer.File],
    });
    expect(put).toHaveBeenCalledTimes(2);
    for (const call of put.mock.calls) expect(call[3]).toBe('public, max-age=86400');
  });

  it('S7-06c: accepts an item atlas larger than the shell atlas, up to min(1024, plan limit)', () => {
    const service = new DesignBakesService({} as never, {} as never, {} as never, bakesOn);
    const parse = (resolution: number, itemResolution: number, maxResolution: number) =>
      (service as unknown as { parseMeta: (raw: unknown, max: number) => { itemResolution: number } }).parseMeta(
        JSON.stringify({ designVersion: 1, sceneSignature: SIG_A, resolution, itemResolution, manifest: { version: 2 } }),
        maxResolution,
      );
    expect(parse(512, 1024, 1024).itemResolution).toBe(1024);
    expect(parse(256, 1024, 2048).itemResolution).toBe(1024);
    expect(() => parse(512, 1024, 512)).toThrow(/Invalid itemResolution/);
    expect(() => parse(512, 2048, 2048)).toThrow(/Invalid itemResolution/);
  });
});

