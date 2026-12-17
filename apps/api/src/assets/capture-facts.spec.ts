import type { AssetJob } from '@keyif/jobs';
import { CAPTURE_ADVICE_CODES } from '@keyif/scene-schema';
import type { Queue } from 'bullmq';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { CAPTURE_FACTS_MAX_CHARS, parseCaptureFacts } from './capture-facts';
import { closedSideReview } from './closed-side-review';
import { repairReviewMetadata, VendorAssetsController } from './vendor-assets.controller';

/** OC-07 07e: what the phone shot, parsed strictly and stored on the asset; the closed-side flag as the asset routes show it. */
const hallway = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0 };

describe('parseCaptureFacts', () => {
  it('reads the closed shape; an absent field is unknown (undefined), never "complete"', () => {
    expect(parseCaptureFacts(JSON.stringify(hallway))).toEqual(hallway);
    expect(parseCaptureFacts(JSON.stringify({ ...hallway, userCompletedScanPass: true, scanPasses: 2, completedScanPasses: 1 })))
      .toEqual({ ...hallway, userCompletedScanPass: true, scanPasses: 2, completedScanPasses: 1 });
    expect(parseCaptureFacts(undefined)).toBeUndefined();
  });
  it.each([
    ['not JSON', '{'],
    ['not a string', 42],
    ['an empty string', ''],
    ['an array', '[]'],
    ['null', 'null'],
    ['an unknown key (no room for anything else)', JSON.stringify({ ...hallway, userId: 'u' })],
    ['a pose list', JSON.stringify({ ...hallway, poses: [[0, 0, 1]] })],
    ['another version', JSON.stringify({ ...hallway, schemaVersion: 2 })],
    ['a missing field', JSON.stringify({ ...hallway, shotsTaken: undefined })],
    ['a string count', JSON.stringify({ ...hallway, shotsTaken: '23' })],
    ['a fraction', JSON.stringify({ ...hallway, shotsTaken: 2.5 })],
    ['too many shots', JSON.stringify({ ...hallway, shotsTaken: 10_001 })],
    ['no pass begun', JSON.stringify({ ...hallway, scanPasses: 0 })],
    ['more completed than begun', JSON.stringify({ ...hallway, userCompletedScanPass: true, completedScanPasses: 2 })],
    ['a completed pass without the flag', JSON.stringify({ ...hallway, completedScanPasses: 1 })],
    ['the flag without a completed pass', JSON.stringify({ ...hallway, userCompletedScanPass: true })],
    ['a field longer than the limit', `${JSON.stringify(hallway)}${' '.repeat(CAPTURE_FACTS_MAX_CHARS)}`],
  ])('refuses %s with 400 CAPTURE_FACTS_INVALID', (_name, raw) => {
    let caught: unknown;
    try { parseCaptureFacts(raw); } catch (error) { caught = error; }
    expect(caught).toMatchObject({ status: 400, response: { code: 'CAPTURE_FACTS_INVALID' } });
  });
});

/** OC-11 rule 34(a) spike: v2 = v1 plus the camera pose of each kept evidence frame. */
const identity = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
const frame0 = {
  frame: 0, image: { width: 4032, height: 3024, orientation: 6 }, evidenceFrame: { width: 1200, height: 1600 },
  pose: { translation: [0.12, 0.4, -0.85], rotation: [0, 0.707107, 0, 0.707107] },
  intrinsics: [2900.5, 2900.5, 2016, 1512], intrinsicsSource: 'pose', captureTransform: identity, captureBoundingBox: identity,
};
const fullSet = Array.from({ length: 10 }, (_, frame) => ({ ...frame0, frame,
  pose: { translation: [0.123456, -1.23456, 2.34567], rotation: [-0.123456, 0.654321, -0.234567, 0.712345] },
  captureTransform: identity.map((n, i) => n + i * 0.123457), captureBoundingBox: identity.map((n, i) => n - i * 0.234568) }));
const withPoses = { ...hallway, schemaVersion: 2, framePosesStatus: 'OK', framePoses: [frame0, { frame: 1 }] };

describe('parseCaptureFacts v2 (frame poses)', () => {
  it('reads v2 and keeps v1 valid', () => {
    expect(parseCaptureFacts(JSON.stringify(withPoses))).toEqual(withPoses);
    expect(parseCaptureFacts(JSON.stringify({ ...withPoses, framePosesStatus: 'FAILED', framePoses: [] })))
      .toEqual({ ...withPoses, framePosesStatus: 'FAILED', framePoses: [] });
    expect(parseCaptureFacts(JSON.stringify(hallway))).toEqual(hallway);
  });
  it('takes a full set of ten frames, with every part, within the field limit', () => {
    const raw = JSON.stringify({ ...withPoses, framePoses: fullSet });
    expect(raw.length).toBeLessThan(CAPTURE_FACTS_MAX_CHARS);
    expect(parseCaptureFacts(raw)).toMatchObject({ schemaVersion: 2, framePoses: { length: 10 } });
  });
  it.each([
    ['poses on a v1 record', { ...hallway, framePosesStatus: 'OK', framePoses: [] }],
    ['v2 without poses', { ...hallway, schemaVersion: 2 }],
    ['v2 without a status', { ...withPoses, framePosesStatus: undefined }],
    ['an unknown status', { ...withPoses, framePosesStatus: 'MAYBE' }],
    ['inconsistent v1 fields', { ...withPoses, completedScanPasses: 1 }],
    ['eleven frames', { ...withPoses, framePoses: [...fullSet, { frame: 0 }] }],
    ['a repeated slot', { ...withPoses, framePoses: [frame0, frame0] }],
    ['a close-up slot', { ...withPoses, framePoses: [{ ...frame0, frame: 10 }] }],
    ['an unknown key in a frame (a file name)', { ...withPoses, framePoses: [{ ...frame0, source: 'IMG_0004.HEIC' }] }],
    ['image data in a frame', { ...withPoses, framePoses: [{ ...frame0, pixels: 'AAAA' }] }],
    ['a short translation', { ...withPoses, framePoses: [{ ...frame0, pose: { ...frame0.pose, translation: [0, 0] } }] }],
    ['a rotation outside a unit quaternion', { ...withPoses, framePoses: [{ ...frame0, pose: { ...frame0.pose, rotation: [0, 2, 0, 0] } }] }],
    ['a 3x3 matrix', { ...withPoses, framePoses: [{ ...frame0, captureTransform: identity.slice(0, 9) }] }],
    ['intrinsics without their source', { ...withPoses, framePoses: [{ ...frame0, intrinsicsSource: undefined }] }],
    ['a source without intrinsics', { ...withPoses, framePoses: [{ ...frame0, intrinsics: undefined }] }],
    ['a negative focal length', { ...withPoses, framePoses: [{ ...frame0, intrinsics: [-1, 2900, 2016, 1512] }] }],
    ['an orientation out of range', { ...withPoses, framePoses: [{ ...frame0, image: { ...frame0.image, orientation: 0 } }] }],
    ['a fractional image size', { ...withPoses, framePoses: [{ ...frame0, evidenceFrame: { width: 1200.5, height: 1600 } }] }],
  ])('refuses %s', (_name, value) => {
    expect(() => parseCaptureFacts(JSON.stringify(value))).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'CAPTURE_FACTS_INVALID' }) }));
  });
});

describe('the scan upload stores the facts on the asset', () => {
  function harness() {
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
      storage as unknown as StorageService, { objectCaptureScanEnabled: true } as AppConfigService, queue as unknown as Queue<AssetJob>, {} as AuditService);
    const upload = (field?: unknown) => controller.upload('v', 'p', { buffer: Buffer.from('glTF'), originalname: 'model.glb', size: 4 } as Express.Multer.File,
      { id: 'u' } as AuthUser, { method: 'POST', originalUrl: '/', res: { status: vi.fn() } } as unknown as Request, field);
    return { create, storage, queue, upload };
  }
  it('as sent', async () => {
    const h = harness();
    await h.upload(JSON.stringify(hallway));
    expect(h.create.mock.calls[0]![0].data.captureFacts).toEqual(hallway);
  });
  it('v2 with its frame poses, in the same JSON column', async () => {
    const h = harness();
    await h.upload(JSON.stringify(withPoses));
    expect(h.create.mock.calls[0]![0].data.captureFacts).toEqual(withPoses);
  });
  it('as NULL (no key) when the phone sent none', async () => {
    const h = harness();
    await h.upload(undefined);
    expect(h.create.mock.calls[0]![0].data).not.toHaveProperty('captureFacts');
  });
  it('refuses a malformed field before anything is stored or queued', async () => {
    const h = harness();
    await expect(h.upload('{"schemaVersion":1}')).rejects.toMatchObject({ status: 400, response: { code: 'CAPTURE_FACTS_INVALID' } });
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });
});

describe('closedSideReview', () => {
  const record = { schemaVersion: 1, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'], side: 'back', phone: 'NO_SCAN_PASS',
    file: { closed: true, boundaryEdgeCount: 0, sides: { back: { trianglesPerM2: 8200 } } } };
  it('shows the flag, its basis, its side and the vendor\'s advice code, without the measured numbers', () => {
    const review = closedSideReview({ closedSide: record });
    expect(review).toEqual({ suspected: true, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'], side: 'back', phone: 'NO_SCAN_PASS',
      advice: [{ code: 'SIDE_NOT_SHOT', params: {} }] });
    expect(JSON.stringify(review)).not.toContain('8200');
    // The advice code is released (owner-approved 2026-11-15): it is in the shared list, so both clients show its sentence.
    expect(CAPTURE_ADVICE_CODES as readonly string[]).toContain('SIDE_NOT_SHOT');
  });
  it('a record that is not suspected says so, with no advice', () => {
    expect(closedSideReview({ closedSide: { ...record, code: null, basis: [], side: null, phone: 'SCAN_PASS' } }))
      .toEqual({ suspected: false, code: null, basis: [], side: null, phone: 'SCAN_PASS', advice: [] });
  });
  it('unknown values are dropped, never shown as something else', () => {
    expect(closedSideReview({ closedSide: { ...record, basis: ['PHONE_NO_SCAN_PASS', 'GUESS'], side: 'top', phone: 'MAYBE' } }))
      .toMatchObject({ suspected: true, basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'UNKNOWN' });
    expect(closedSideReview({ closedSide: { ...record, basis: ['GUESS'] } })).toMatchObject({ suspected: false, advice: [] });
  });
  it('a repaired child whose back panel closed the side and whose flag is the phone\'s alone keeps the flag but no advice', () => {
    const phoneOnly = { ...record, basis: ['PHONE_NO_SCAN_PASS'], side: null };
    const panel = { closedSide: phoneOnly, analysis: { operations: ['cap_back'] } };
    expect(closedSideReview(panel, true)).toMatchObject({ suspected: true, basis: ['PHONE_NO_SCAN_PASS'], advice: [] });
    // The root of the same scan, a child without a panel, or a file signal: the advice stays.
    expect(closedSideReview(panel, false)?.advice).toHaveLength(1);
    expect(closedSideReview({ closedSide: phoneOnly, analysis: { operations: ['cap_base'] } }, true)?.advice).toHaveLength(1);
    expect(closedSideReview({ closedSide: record, analysis: { operations: ['cap_back'] } }, true)?.advice).toHaveLength(1);
  });
  it('null without a record of this version', () => {
    for (const closedSide of [undefined, null, 'x', [], { ...record, schemaVersion: 2 }]) expect(closedSideReview({ closedSide })).toBeNull();
    expect(closedSideReview(undefined)).toBeNull();
  });
  it('is part of the review block of the asset routes, and absent without a record', async () => {
    const storage = { presignReviewGet: vi.fn(async () => 'signed') };
    const flagged = await repairReviewMetadata({ id: 'a', repairMetadata: { schemaVersion: 1, state: 'ANALYSED', analysis: null, closedSide: record } }, storage);
    expect(flagged?.closedSide).toMatchObject({ suspected: true, side: 'back' });
    const plain = await repairReviewMetadata({ id: 'a', repairMetadata: { schemaVersion: 1, state: 'ANALYSED', analysis: null } }, storage);
    expect(plain).not.toHaveProperty('closedSide');
  });
});
