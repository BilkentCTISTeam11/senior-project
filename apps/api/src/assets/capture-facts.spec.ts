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
      storage as unknown as StorageService, {} as AppConfigService, queue as unknown as Queue<AssetJob>, {} as AuditService);
    const upload = (field?: unknown) => controller.upload('v', 'p', { buffer: Buffer.from('glTF'), originalname: 'model.glb', size: 4 } as Express.Multer.File,
      { id: 'u' } as AuthUser, { method: 'POST', originalUrl: '/', res: { status: vi.fn() } } as unknown as Request, field);
    return { create, storage, queue, upload };
  }
  it('as sent', async () => {
    const h = harness();
    await h.upload(JSON.stringify(hallway));
    expect(h.create.mock.calls[0]![0].data.captureFacts).toEqual(hallway);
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
