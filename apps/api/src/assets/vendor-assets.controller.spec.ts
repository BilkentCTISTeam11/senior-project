import { describe, expect, it, vi } from 'vitest';
import { assetReviewResponse, detectFormat, repairReviewMetadata, VendorAssetsController } from './vendor-assets.controller';

const firstEntry = (name: string, content = 'USD', compression = 0): Buffer => {
  const filename = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(compression, 8);
  header.writeUInt16LE(filename.length, 26);
  return Buffer.concat([header, filename, Buffer.from(content)]);
};
describe('vendor model content sniffing', () => {
  it.each(['model.usdc', 'nested/model.usda', 'model.usd'])('accepts an uncompressed first USD entry %s based on content', (name) => {
    expect(detectFormat(firstEntry(name), 'scan.bin')).toBe('USDZ');
  });
  it('recognizes USDZ before OBJ text embedded in its binary data', () => {
    expect(detectFormat(firstEntry('model.usdc', '\nv 0 0 0\nf 1 2 3\n'), 'scan.usdz')).toBe('USDZ');
  });
  it('rejects other ZIPs even with USDZ/OBJ extensions and OBJ-looking payloads', () => {
    expect(detectFormat(firstEntry('photo.png', '\nv 0 0 0\n'), 'model.usdz')).toBeNull();
    expect(detectFormat(firstEntry('photo.png', '\nv 0 0 0\n'), 'model.obj')).toBeNull();
    expect(detectFormat(Buffer.from([0x50, 0x4b, 0x05, 0x06]), 'model.glb')).toBeNull();
  });
  it('rejects compressed USD entries', () => {
    expect(detectFormat(firstEntry('model.usdc', 'USD', 8), 'model.usdz')).toBeNull();
  });
  it('rejects a truncated header, filename, or empty entry name', () => {
    const zip = firstEntry('model.usdc');
    expect(detectFormat(zip.subarray(0, 20), 'scan.usdz')).toBeNull();
    expect(detectFormat(zip.subarray(0, 32), 'scan.usdz')).toBeNull();
    expect(detectFormat(firstEntry(''), 'scan.usdz')).toBeNull();
  });
  it('never accepts USDZ by extension or text fallback', () => {
    expect(detectFormat(Buffer.from('not USDZ'), 'scan.usdz')).toBeNull();
    expect(detectFormat(Buffer.from('v 0 0 0\nf 1 2 3'), 'scan.usdz')).toBeNull();
  });
  it('retains existing GLB, FBX, glTF and OBJ content detection', () => {
    expect(detectFormat(Buffer.from('glTF'), 'model.bin')).toBe('GLB');
    expect(detectFormat(Buffer.from('Kaydara FBX Binary'), 'model.bin')).toBe('FBX');
    expect(detectFormat(Buffer.from('{"asset":{"version":"2.0"}}'), 'model.bin')).toBe('GLTF');
    expect(detectFormat(Buffer.from('v 0 0 0\nf 1 2 3'), 'model.bin')).toBe('OBJ');
  });
});

describe('AI-08 review-only metadata', () => {
  const hash = 'a'.repeat(64);
  const views = ['front', 'back', 'left', 'right', 'top', 'bottom'];
  const manifest = (assetId = 'source', phase = 'before') => ({
    schemaVersion: 1, assetId, inputHash: hash, phase,
    entries: [...views].reverse().map(view => ({ view, sha256: hash, objectKey: `review/scan-repair/${assetId}/${phase}/${hash}-${view}.png`, width: 256, height: 256, contentType: 'image/png' })),
  });
  it('returns ordered, 300-second private links without raw metadata/tokens/keys', async () => {
    const storage = { presignReviewGet: vi.fn(async () => 'signed') };
    const result = await assetReviewResponse({ id: 'child', repairSourceAssetId: 'source', repairMetadata: { state: 'COMPLETE', token: 'secret', before: manifest(), after: manifest('child', 'after') } }, storage);
    expect(result).not.toHaveProperty('repairMetadata');
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('objectKey');
    expect(result.repairReview?.previews.before).toEqual(views.map(view => ({ view, width: 256, height: 256, contentType: 'image/png', url: 'signed' })));
    expect(storage.presignReviewGet).toHaveBeenCalledTimes(12);
    expect(storage.presignReviewGet).toHaveBeenCalledWith(`review/scan-repair/source/before/${hash}-front.png`, 300);
  });
  it.each(['other-product', '../escape'])('refuses a manifest belonging to %s', async id => {
    const storage = { presignReviewGet: vi.fn(async () => 'signed') };
    const result = await repairReviewMetadata({ id: 'source', repairMetadata: { before: manifest(id) } }, storage);
    expect(result?.previews).toEqual({});
    expect(storage.presignReviewGet).not.toHaveBeenCalled();
  });
  it('never substitutes a public URL when private signing is unavailable', async () => {
    const storage = { presignReviewGet: vi.fn(async () => { throw Error('unavailable'); }) };
    expect((await repairReviewMetadata({ id: 'source', repairMetadata: { before: manifest() } }, storage))?.previews).toEqual({});
  });
  it('refuses an incomplete or duplicate view set', async () => {
    const before = manifest();
    before.entries[0] = before.entries[1]!;
    const storage = { presignReviewGet: vi.fn(async () => 'signed') };
    expect((await repairReviewMetadata({ id: 'source', repairMetadata: { before } }, storage))?.previews).toEqual({});
    expect(storage.presignReviewGet).not.toHaveBeenCalled();
  });
});

describe('AI-08 transactional version allocation', () => {
  it.each(['upload', 'parametric'] as const)('%s locks the product before reading max and inserting', async operation => {
    const calls: string[] = [];
    const product = { id: 'p', kind: 'OBJECT', vendorId: 'v', name: 'Product', width: 1, depth: 1, height: 1, anchorType: 'FLOOR' };
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => { calls.push('create'); return { id: 'a', ...data }; });
    const tx = {
      $queryRaw: vi.fn(async () => { calls.push('lock'); return [{ kind: 'OBJECT' }]; }),
      asset3D: { aggregate: vi.fn(async () => { calls.push('max'); return { _max: { version: 9 } }; }), create },
    };
    const prisma = {
      product: { findFirst: vi.fn(async () => product) },
      productImage: { findFirst: vi.fn(async () => null) },
      $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const storage = { newKey: vi.fn(() => 'raw'), put: vi.fn(async () => 'url') };
    const tenant = { assertOwned: vi.fn(async () => product) };
    const controller = new VendorAssetsController(prisma as unknown as PrismaService, tenant as unknown as TenantService, storage as unknown as StorageService, {} as AppConfigService, { add: vi.fn() } as unknown as Queue<AssetJob>, {} as AuditService);
    const user = { id: 'u' } as AuthUser;
    const req = { method: 'POST', originalUrl: '/', res: { status: vi.fn() } } as unknown as Request;
    if (operation === 'upload') await controller.upload('v', 'p', { buffer: Buffer.from('glTF'), originalname: 'model.glb', size: 4 } as Express.Multer.File, user, req);
    else await controller.parametric('v', 'p', { usePhoto: false }, user, req);
    expect(calls).toEqual(['lock', 'max', 'create']);
    expect(create.mock.calls[0]?.[0].data.version).toBe(10);
  });
});

import type { PrismaService } from '../prisma/prisma.service';
import type { TenantService } from '../tenancy/tenant.service';
import type { StorageService } from '../storage/storage.service';
import type { AppConfigService } from '../config/app-config.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { Queue } from 'bullmq';
import type { AssetJob } from '@keyif/jobs';
import type { Request } from 'express';
