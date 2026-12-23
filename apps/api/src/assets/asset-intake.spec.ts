import type { Queue } from 'bullmq';
import type { Request } from 'express';
import type { AssetJob } from '@keyif/jobs';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import { AssetSourceFormat } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { putRawModel, putRawModelAt } from './asset-intake';
import { VendorAssetsController } from './vendor-assets.controller';

/** GENEL-07: the server chooses the stored type of a raw model from the detected format. */
const TYPES = {
  GLB: 'model/gltf-binary',
  GLTF: 'model/gltf+json',
  OBJ: 'model/obj',
  USDZ: 'model/vnd.usdz+zip',
  FBX: 'application/octet-stream',
  GENERATED: 'application/octet-stream',
} as const satisfies Record<AssetSourceFormat, string>;

describe('raw model content type (GENEL-07)', () => {
  it.each(Object.values(AssetSourceFormat))('stores %s with its fixed type, private', async (format) => {
    const storage = { newKey: vi.fn(() => 'products/p/raw/k'), put: vi.fn(async () => 'url') };
    const body = Buffer.from('x');
    expect(await putRawModel(storage, 'p', format, body)).toBe('products/p/raw/k');
    expect(storage.put).toHaveBeenCalledWith('products/p/raw/k', body, TYPES[format], 'private, max-age=0');
  });

  it('stores a format it does not know as application/octet-stream', async () => {
    const storage = { put: vi.fn(async () => 'url') };
    await putRawModelAt(storage, 'k', Buffer.from('x'), 'text/html' as AssetSourceFormat);
    expect(storage.put).toHaveBeenCalledWith('k', expect.anything(), 'application/octet-stream', 'private, max-age=0');
  });

  function upload(body: string, originalname: string, mimetype: string) {
    const product = { id: 'p', kind: 'OBJECT', vendorId: 'v', name: 'Chair', width: 0.5, depth: 0.5, height: 1, anchorType: 'FLOOR' };
    const tx = {
      $queryRaw: vi.fn(async () => [{ kind: 'OBJECT' }]),
      asset3D: { aggregate: vi.fn(async () => ({ _max: { version: 0 } })), create: vi.fn(async ({ data }: { data: object }) => ({ id: 'a', ...data })) },
    };
    const prisma = { product: { findFirst: vi.fn(async () => product) }, asset3D: { count: vi.fn(async () => 0) }, $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)) };
    const storage = { newKey: vi.fn(() => 'raw'), put: vi.fn(async () => 'url') };
    const controller = new VendorAssetsController(
      prisma as unknown as PrismaService,
      { assertOwned: vi.fn(async () => product) } as unknown as TenantService,
      storage as unknown as StorageService,
      { objectCaptureScanEnabled: false } as AppConfigService,
      { add: vi.fn(async () => ({ id: 'job' })) } as unknown as Queue<AssetJob>,
      {} as AuditService,
    );
    const buffer = Buffer.from(body);
    const done = controller.upload('v', 'p', { buffer, size: buffer.length, originalname, mimetype } as Express.Multer.File, { id: 'u' } as AuthUser, {
      method: 'POST', originalUrl: '/', headers: {}, res: { status: vi.fn() },
    } as unknown as Request);
    return { done, storage };
  }

  it.each(['text/html', 'image/svg+xml', 'application/javascript', ''])('the vendor upload ignores the declared type %j', async (declared) => {
    const h = upload('v 0 0 0\nf 1 1 1\n', 'chair.obj', declared);
    await h.done;
    expect(h.storage.put).toHaveBeenCalledWith('raw', expect.anything(), 'model/obj', 'private, max-age=0');
  });

  it('the vendor upload refuses markup and stores nothing', async () => {
    const h = upload('<!doctype html>\n<title>page</title>\n# note\n', 'chair.obj', 'model/obj');
    await expect(h.done).rejects.toMatchObject({ status: 400, response: { code: 'ASSET_FORMAT' } });
    expect(h.storage.put).not.toHaveBeenCalled();
  });
});
