import { describe, expect, it, vi } from 'vitest';
import { assetReviewResponse, detectFormat, repairFollowState, repairReviewMetadata, VendorAssetsController } from './vendor-assets.controller';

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

describe('OC-07 v2 repair metadata', () => {
  // A stored v2 analysis (worker contracts.ts analysisReportV2Schema) and the D1 partial-scan record on a rejected source.
  const v2Analysis = {
    schemaVersion: 2, selector: 'heuristic-v2', inputHash: 'a'.repeat(64), units: 'm', openBase: false, boundaryEdgeCount: 40, nonManifoldEdgeCount: 0,
    strategy: { strategy: 'cap_back' }, operations: ['cap_back'], skipReasons: [{ code: 'OPEN_FACE_UNSUPPORTED', message: 'left 0.30 m².' }],
    declared: { width: 1, depth: 1, height: 1 },
    alignment: { yaw: 0.3, fit: 0.05, runnerUpGap: 0.2, width: 1, depth: 0.4, uncertain: false, opening: true, rivalOpening: false },
    openBack: { area: 0.9, projectedArea: 0.9, perimeter: 3.6, maxGap: 0.01, vertexCount: 40 }, unsupported: [{ facing: 'left', area: 0.3 }],
  };
  const v1Analysis = { ...v2Analysis, schemaVersion: 1, selector: 'heuristic-v1', strategy: { strategy: 'cap_base' }, operations: ['cap_base'] };
  for (const v of ['declared', 'alignment', 'openBack', 'unsupported'] as const) delete (v1Analysis as Record<string, unknown>)[v];
  const storage = { presignReviewGet: vi.fn(async () => 'signed') };
  it('returns the same shape for a v2 blob as for a v1 blob, without the v2-only fields', async () => {
    const v1 = await repairReviewMetadata({ id: 'source', repairMetadata: { schemaVersion: 1, state: 'ANALYSED', analysis: v1Analysis, before: null } }, storage);
    const v2 = await repairReviewMetadata({ id: 'source', repairMetadata: { schemaVersion: 1, state: 'ANALYSED', analysis: v2Analysis, before: null, partialScan: { faces: ['back'] } } }, storage);
    expect(Object.keys(v2!).sort()).toEqual(Object.keys(v1!).sort());
    expect(Object.keys(v2!.analysis!).sort()).toEqual(Object.keys(v1!.analysis!).sort());
    expect(v2).toEqual({ sourceAssetId: 'source', state: 'ANALYSED', previews: {},
      analysis: { openBase: false, strategy: { strategy: 'cap_back' }, skipReasons: v2Analysis.skipReasons, boundaryEdgeCount: 40, nonManifoldEdgeCount: 0 } });
    for (const leaked of ['partialScan', 'alignment', 'declared', 'openBack', 'unsupported', 'yaw']) expect(JSON.stringify(v2)).not.toContain(leaked);
  });
  it('reads a completed v2 child as a v1 child', async () => {
    const child = await repairReviewMetadata({ id: 'child', repairSourceAssetId: 'source', repairMetadata: { schemaVersion: 1, state: 'COMPLETED', analysis: v2Analysis,
      afterAnalysis: v2Analysis, metrics: { schemaVersion: 2, operations: ['cap_back'], newFaceCount: 4, yaw: 0.3, warnings: [] }, before: null } }, storage);
    expect(child).toMatchObject({ sourceAssetId: 'source', state: 'COMPLETED', analysis: { strategy: { strategy: 'cap_back' } }, previews: {} });
    expect(JSON.stringify(child)).not.toContain('yaw');
  });
});

describe('OC-06 06d-4: whether a repair child follows a root (`repair`)', () => {
  const sizeOnly = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH' }] });
  const root = (over: Record<string, unknown> = {}) => ({ id: 'root', status: 'REJECTED', rejectionReason: sizeOnly, repairSourceAssetId: null,
    repairMetadata: null as unknown, reviewedAt: null as Date | null, ...over });
  /** The worker's mark (review M3): set now, ended at the latest in 20 minutes. */
  const running = (until = new Date(Date.now() + 20 * 60_000)) => ({ sizeCheck: 'RUNNING', sizeCheckAt: new Date().toISOString(), sizeCheckUntil: until.toISOString() });
  it('CHECKING only while the worker\'s size check is marked running and no child exists', () => {
    expect(repairFollowState(root({ repairMetadata: running() }), false)).toBe('CHECKING');
    expect(repairFollowState(root({ repairMetadata: running() }), true)).toBe('CHILD');
  });
  it('review M3: a mark past its own time is ended (a crash, a failed end write): NONE, not CHECKING for good', () => {
    const now = new Date('2026-11-16T12:00:00Z');
    expect(repairFollowState(root({ repairMetadata: running(new Date('2026-11-16T12:00:01Z')) }), false, now)).toBe('CHECKING');
    expect(repairFollowState(root({ repairMetadata: running(new Date('2026-11-16T12:00:00Z')) }), false, now)).toBe('NONE');
    // A mark without its time (a worker before M3): from the row's last update, with the worker's default longest check.
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'RUNNING' }, updatedAt: new Date(now.getTime() - 23 * 60_000) }), false, now)).toBe('CHECKING');
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'RUNNING' }, updatedAt: new Date(now.getTime() - 25 * 60_000) }), false, now)).toBe('NONE');
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'RUNNING' } }), false, now)).toBe('NONE');
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'RUNNING', sizeCheckUntil: 'soon' } }), false, now)).toBe('NONE');
  });
  it('NONE for a rejection whose check ended, never ran (old rows), or that an admin made', () => {
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'NO_REPAIR' } }), false)).toBe('NONE');
    expect(repairFollowState(root(), false)).toBe('NONE');
    expect(repairFollowState(root({ repairMetadata: { schemaVersion: 1, state: 'ANALYSED' } }), false)).toBe('NONE');
    expect(repairFollowState(root({ repairMetadata: { sizeCheck: 'RUNNING' }, reviewedAt: new Date() }), false)).toBe('NONE');
  });
  it('null for a repair child and for a root in another state; CHILD for any root with a child', () => {
    expect(repairFollowState(root({ repairSourceAssetId: 'parent', repairMetadata: { sizeCheck: 'RUNNING' } }), false)).toBeNull();
    expect(repairFollowState(root({ status: 'VALIDATING', repairMetadata: { sizeCheck: 'RUNNING' } }), false)).toBeNull();
    expect(repairFollowState(root({ status: 'ADMIN_REVIEW' }), false)).toBeNull();
    expect(repairFollowState(root({ status: 'ADMIN_REVIEW' }), true)).toBe('CHILD');
  });
  it.each([
    [running(), 'CHECKING'],
    [running(new Date(Date.now() - 1000)), 'NONE'],
    [{ sizeCheck: 'NO_REPAIR' }, 'NONE'],
  ])('GET one answers %j as %s, without the metadata itself', async (repairMetadata, repair) => {
    const product = { id: 'p', kind: 'OBJECT', vendorId: 'v' };
    const prisma = {
      product: { findFirst: vi.fn(async () => product) },
      asset3D: { findFirst: vi.fn(async ({ where }: { where: { id?: string } }) => (where.id ? root({ repairMetadata }) : null)) },
    };
    const controller = new VendorAssetsController(prisma as unknown as PrismaService, { assertOwned: vi.fn(async () => product) } as unknown as TenantService,
      { presignReviewGet: vi.fn() } as unknown as StorageService, {} as AppConfigService, { add: vi.fn() } as unknown as Queue<AssetJob>, {} as AuditService);
    const result = await controller.one('v', 'p', 'root', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request);
    expect(result).toMatchObject({ id: 'root', status: 'REJECTED', repairedAssetId: null, repair });
    expect(result).not.toHaveProperty('repairMetadata');
  });
});

describe('CV2-24 4c drape products take no vendor version', () => {
  it.each(['upload', 'parametric'] as const)('%s is refused with 409 before any storage, quota or queue effect', async operation => {
    const product = { id: 'p', kind: 'OBJECT', vendorId: 'v', name: 'Product', width: 1, depth: 1, height: 1, anchorType: 'FLOOR' };
    const prisma = {
      product: { findFirst: vi.fn(async () => product) },
      productImage: { findFirst: vi.fn(async () => null) },
      asset3D: { count: vi.fn(async () => 1) },
      $transaction: vi.fn(),
    };
    const storage = { newKey: vi.fn(() => 'raw'), put: vi.fn(async () => 'url') };
    const queue = { add: vi.fn() };
    const tenant = { assertOwned: vi.fn(async () => product) };
    const controller = new VendorAssetsController(prisma as unknown as PrismaService, tenant as unknown as TenantService, storage as unknown as StorageService, {} as AppConfigService, queue as never, {} as never);
    const user = { id: 'u' } as AuthUser;
    const req = { method: 'POST', originalUrl: '/', res: { status: vi.fn() } } as unknown as Request;
    const call = operation === 'upload'
      ? controller.upload('v', 'p', { buffer: Buffer.from('glTF'), originalname: 'model.glb', size: 4 } as Express.Multer.File, user, req)
      : controller.parametric('v', 'p', { usePhoto: false }, user, req);
    await expect(call).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_DRAPE_METADATA' } });
    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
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
      asset3D: { count: vi.fn(async () => 0) }, // CV2-24 4c: assertNotDrapeProduct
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
