import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { LeaveCheckStore } from './leave-check-store';

/** OC-08d: what the store asks the database for (the SQL itself needs a database). It only reads. */
describe('LeaveCheckStore', () => {
  it('the asset is looked up within the product, with the columns that decide a root vendor scan', async () => {
    const findFirst = vi.fn(async () => null);
    const store = new LeaveCheckStore({ asset3D: { findFirst } } as unknown as PrismaService);
    expect(await store.asset('p', 'a')).toBeNull();
    expect(findFirst).toHaveBeenCalledWith({ where: { id: 'a', productId: 'p' }, select: { id: true, tier: true, repairSourceAssetId: true } });
  });

  it('the user\'s active OBJECT_CAPTURE rows that name a text, with version, locale and sha only', async () => {
    const findMany = vi.fn(async () => []);
    const store = new LeaveCheckStore({ userConsent: { findMany } } as unknown as PrismaService);
    expect(await store.objectCaptureConsents('u')).toEqual([]);
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'u', type: 'OBJECT_CAPTURE', withdrawnAt: null, textSha256: { not: null } },
      select: { textVersion: true, locale: true, textSha256: true },
    });
  });

  it('the uploader of a scan-frame set only (a product photo set never matches)', async () => {
    const findFirst = vi.fn(async () => ({ uploadedById: 'u' }));
    const store = new LeaveCheckStore({ captureEvidence: { findFirst } } as unknown as PrismaService);
    expect(await store.scanSetUploader('e')).toEqual({ uploadedById: 'u' });
    expect(findFirst).toHaveBeenCalledWith({ where: { id: 'e', purpose: 'SCAN_FRAMES' }, select: { uploadedById: true } });
  });

  it('the asset\'s count is the vendor\'s billed capture-precheck rows whose operation id is leave-<assetId>-…, since a bound', async () => {
    const count = vi.fn(async () => 2);
    const store = new LeaveCheckStore({ aiCall: { count } } as unknown as PrismaService);
    const since = new Date('2026-10-16T10:00:00.000Z');
    expect(await store.assetCalls('v', 'a', since)).toBe(2);
    expect(count).toHaveBeenCalledWith({
      where: { vendorId: 'v', feature: 'capture-precheck', createdAt: { gte: since }, operationId: { startsWith: 'leave-a-' }, costMicroUsd: { not: null } },
    });
  });
});
