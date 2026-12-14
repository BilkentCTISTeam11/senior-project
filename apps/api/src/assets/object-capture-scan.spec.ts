import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { AssetJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import type { Request } from 'express';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import { VendorCaptureLeaveCheckController } from '../capture-ai/capture-leave-check.controller';
import { VendorCapturePrecheckController } from '../capture-ai/capture-precheck.controller';
import { VendorCaptureEvidenceController } from '../capture-evidence/capture-evidence.controller';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { isPhoneScanUpload, OBJECT_CAPTURE_SCAN_OFF, ObjectCaptureScanGuard } from './object-capture-scan';
import { VendorAssetsController } from './vendor-assets.controller';

const NATIVE_UA = 'Renoda/42 CFNetwork/1568.100.1 Darwin/24.0.0';
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const liveScanFile = { originalname: 'model.usdz', mimetype: 'model/vnd.usdz+zip' };

describe('OC-19 which upload is a phone scan', () => {
  it('any captureFacts field is a scan (only the phone sends it)', () => {
    expect(isPhoneScanUpload({ captureFacts: '{"schemaVersion":1}', file: { originalname: 'x.glb', mimetype: 'model/gltf-binary' }, headers: { 'user-agent': SAFARI_UA } })).toBe(true);
  });
  it('the live app\'s fixed model.usdz from a native client is a scan', () => {
    expect(isPhoneScanUpload({ captureFacts: undefined, file: liveScanFile, headers: { 'user-agent': NATIVE_UA } })).toBe(true);
    expect(isPhoneScanUpload({ captureFacts: undefined, file: liveScanFile, headers: {} })).toBe(true);
    expect(isPhoneScanUpload({ captureFacts: '', file: liveScanFile })).toBe(true);
  });
  it('a browser upload (the web panel, also inside the app WebView) is never a scan, whatever the file is called', () => {
    expect(isPhoneScanUpload({ captureFacts: undefined, file: liveScanFile, headers: { 'user-agent': SAFARI_UA } })).toBe(false);
    expect(isPhoneScanUpload({ captureFacts: undefined, file: liveScanFile, headers: { 'user-agent': NATIVE_UA, origin: 'https://renoda.app' } })).toBe(false);
  });
  it('a ready model file from any client with another name or type is not a scan', () => {
    expect(isPhoneScanUpload({ captureFacts: undefined, file: { originalname: 'chair.usdz', mimetype: 'model/vnd.usdz+zip' }, headers: { 'user-agent': NATIVE_UA } })).toBe(false);
    expect(isPhoneScanUpload({ captureFacts: undefined, file: { originalname: 'model.usdz', mimetype: 'application/octet-stream' }, headers: { 'user-agent': NATIVE_UA } })).toBe(false);
    expect(isPhoneScanUpload({ captureFacts: undefined, file: { originalname: 'model.glb', mimetype: 'model/gltf-binary' } })).toBe(false);
  });
});

describe('OC-19 the scan-only routes carry the guard', () => {
  it('POST capture-evidence, capture-precheck and capture-leave-check; the GETs and the withdrawal do not', () => {
    const reflector = new Reflector();
    const guards = (handler: (...args: never[]) => unknown) => reflector.get<unknown[]>(GUARDS_METADATA, handler) ?? [];
    expect(guards(VendorCaptureEvidenceController.prototype.upload)).toContain(ObjectCaptureScanGuard);
    expect(guards(VendorCapturePrecheckController.prototype.check)).toContain(ObjectCaptureScanGuard);
    expect(guards(VendorCaptureLeaveCheckController.prototype.check)).toContain(ObjectCaptureScanGuard);
    expect(guards(VendorCapturePrecheckController.prototype.latest)).not.toContain(ObjectCaptureScanGuard);
  });
  it('the guard refuses with 403 OBJECT_CAPTURE_SCAN_OFF while off and lets the request through while on', () => {
    expect(() => new ObjectCaptureScanGuard({ objectCaptureScanEnabled: false } as AppConfigService).canActivate())
      .toThrow(expect.objectContaining({ status: 403, response: OBJECT_CAPTURE_SCAN_OFF }));
    expect(new ObjectCaptureScanGuard({ objectCaptureScanEnabled: true } as AppConfigService).canActivate()).toBe(true);
  });
});

describe('OC-19 the model upload while the scan is off', () => {
  function harness(scanOn: boolean) {
    const product = { id: 'p', kind: 'OBJECT', vendorId: 'v', name: 'Chair', width: 0.47, depth: 0.54, height: 0.99, anchorType: 'FLOOR' };
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'a', ...data }));
    const tx = { $queryRaw: vi.fn(async () => [{ kind: 'OBJECT' }]), asset3D: { aggregate: vi.fn(async () => ({ _max: { version: 0 } })), create } };
    const prisma = {
      product: { findFirst: vi.fn(async () => product) },
      asset3D: { count: vi.fn(async () => 0), update: vi.fn() },
      $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const storage = { newKey: vi.fn(() => 'raw'), put: vi.fn(async () => 'url') };
    const queue = { add: vi.fn(async () => ({ id: 'job' })) };
    const controller = new VendorAssetsController(prisma as unknown as PrismaService, { assertOwned: vi.fn(async () => product) } as unknown as TenantService,
      storage as unknown as StorageService, { objectCaptureScanEnabled: scanOn } as AppConfigService, queue as unknown as Queue<AssetJob>, {} as AuditService);
    const upload = (file: { originalname: string; mimetype: string }, headers: Record<string, string>, captureFacts?: unknown) =>
      controller.upload('v', 'p', { buffer: Buffer.from('glTF'), size: 4, ...file } as Express.Multer.File,
        { id: 'u' } as AuthUser, { method: 'POST', originalUrl: '/', headers, res: { status: vi.fn() } } as unknown as Request, captureFacts);
    return { create, storage, queue, upload };
  }
  const facts = JSON.stringify({ schemaVersion: 1, userCompletedScanPass: true, shotsTaken: 40, scanPasses: 3, completedScanPasses: 3 });

  it.each([
    ['the live app\'s scan', liveScanFile, { 'user-agent': NATIVE_UA }, undefined],
    ['a newer build\'s scan (captureFacts)', liveScanFile, { 'user-agent': NATIVE_UA }, facts],
  ])('refuses %s with 403 before anything is stored, versioned or queued', async (_name, file, headers, captureFacts) => {
    const h = harness(false);
    await expect(h.upload(file, headers, captureFacts)).rejects.toMatchObject({ status: 403, response: { code: 'OBJECT_CAPTURE_SCAN_OFF' } });
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });
  it.each([
    ['a ready model file from the web panel', { originalname: 'chair.glb', mimetype: 'model/gltf-binary' }, { 'user-agent': SAFARI_UA, origin: 'https://renoda.app' }],
    ['a browser upload named model.usdz', liveScanFile, { 'user-agent': SAFARI_UA, origin: 'https://renoda.app' }],
  ])('keeps %s open', async (_name, file, headers) => {
    const h = harness(false);
    await h.upload(file, headers);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it('takes the scan as before while the switch is on (the test stack)', async () => {
    const h = harness(true);
    await h.upload(liveScanFile, { 'user-agent': NATIVE_UA }, facts);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});
