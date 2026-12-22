import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanFixture } from './__fixtures__/vendor-scan-db';
import { VENDOR_SCAN_COSTS } from './catalogue';
import { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { addUtcMonths, allocateScanCredits, missingScanGrants } from './vendor-scan-credits.service';

const d = (iso: string) => new Date(iso);
const months = (rows: { periodStart: Date; amount: number; expiresAt?: Date }[]) =>
  rows.map((r) => [r.periodStart.toISOString().slice(0, 7), r.amount, r.expiresAt?.toISOString().slice(0, 7)]);

describe('S6-5 vendor scan credits: pure rules', () => {
  const now = d('2026-12-15T10:00:00Z');

  it('prices: a product scan and (provisionally) an image-to-3D job cost 10 credits', () => {
    expect(VENDOR_SCAN_COSTS).toEqual({ product_scan: 10, image_to_3d: 10, photo_model_fast: 10, photo_model_detailed: 20, photo_model_revision: 5 });
  });

  it('grants the current month only when the plan started this month or the start is unknown', () => {
    expect(months(missingScanGrants({ now, planStartedAt: d('2026-12-02T00:00:00Z'), monthly: 200, granted: new Map() })))
      .toEqual([['2026-12', 200, '2027-03']]);
    expect(months(missingScanGrants({ now, planStartedAt: null, monthly: 200, granted: new Map() }))).toEqual([['2026-12', 200, '2027-03']]);
  });

  it('backfills missed months inside the 3-month window, never before it or before the plan started', () => {
    expect(months(missingScanGrants({ now, planStartedAt: d('2026-01-10T00:00:00Z'), monthly: 200, granted: new Map() })))
      .toEqual([['2026-10', 200, '2027-01'], ['2026-11', 200, '2027-02'], ['2026-12', 200, '2027-03']]);
    expect(months(missingScanGrants({ now, planStartedAt: d('2026-11-20T00:00:00Z'), monthly: 200, granted: new Map() })))
      .toEqual([['2026-11', 200, '2027-02'], ['2026-12', 200, '2027-03']]);
  });

  it('tops a month up to the plan amount: an upgrade adds the difference, a downgrade or repeat adds nothing', () => {
    const dec = d('2026-12-01T00:00:00Z').getTime();
    expect(months(missingScanGrants({ now, planStartedAt: now, monthly: 700, granted: new Map([[dec, 200]]) }))).toEqual([['2026-12', 500, '2027-03']]);
    expect(missingScanGrants({ now, planStartedAt: now, monthly: 200, granted: new Map([[dec, 700]]) })).toEqual([]);
    expect(missingScanGrants({ now, planStartedAt: now, monthly: 700, granted: new Map([[dec, 200], [dec + 0, 700]]) })).toEqual([]);
  });

  it('a past month that already has a grant is never topped up; a past month with none is backfilled', () => {
    const oct = d('2026-10-01T00:00:00Z').getTime();
    expect(months(missingScanGrants({ now, planStartedAt: d('2026-01-01T00:00:00Z'), monthly: 300, granted: new Map([[oct, 200]]) })))
      .toEqual([['2026-11', 300, '2027-02'], ['2026-12', 300, '2027-03']]);
  });

  it('plans without scan credits grant nothing (vendor_application, vendor_free)', () => {
    expect(missingScanGrants({ now, planStartedAt: d('2026-01-01T00:00:00Z'), monthly: 0, granted: new Map() })).toEqual([]);
  });

  it('allocates oldest-expiring grants first, across grants, or answers null when short', () => {
    const exp = (m: number) => addUtcMonths(now, m);
    const grants = [{ id: 'a', remaining: 4, expiresAt: exp(1) }, { id: 'b', remaining: 0, expiresAt: exp(2) }, { id: 'c', remaining: 200, expiresAt: exp(3) }];
    expect(allocateScanCredits(grants, 10)).toEqual([{ grantId: 'a', amount: 4 }, { grantId: 'c', amount: 6 }]);
    expect(allocateScanCredits(grants, 204)).toEqual([{ grantId: 'a', amount: 4 }, { grantId: 'c', amount: 200 }]);
    expect(allocateScanCredits(grants, 205)).toBeNull();
  });
});

describe('S6-5 VendorScanCreditsService', () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => { vi.useFakeTimers(); vi.setSystemTime(d(iso)); return d(iso); };

  it('balance grants the month once under the vendor lock and reports the next expiry', async () => {
    const now = at('2026-12-15T10:00:00Z');
    const f = scanFixture({ planStartedAt: d('2026-12-01T00:00:00Z') });
    expect(await f.service.balance('v1', now)).toEqual({ balance: 200, monthly: 200, granted: 0, nextExpiry: { at: d('2027-03-01T00:00:00Z'), amount: 200 } });
    expect(await f.service.balance('v1', now)).toMatchObject({ balance: 200 });
    expect(f.grants()).toHaveLength(1);
    expect(f.locks).toEqual(['v1']); // the second read found nothing missing and took no lock
  });

  it('backfills missed months and expires grants after 3 months (the balance drops the expired one)', async () => {
    const f = scanFixture({ planStartedAt: d('2026-09-05T00:00:00Z') });
    f.addGrant({ periodStart: d('2026-09-01T00:00:00Z'), amount: 200, remaining: 50, expiresAt: d('2026-12-01T00:00:00Z') });
    const now = at('2026-12-15T10:00:00Z');
    const balance = await f.service.balance('v1', now);
    // Sep expired on Dec 1; Oct, Nov, Dec were backfilled.
    expect(months(f.grants())).toEqual([['2026-09', 200, '2026-12'], ['2026-10', 200, '2027-01'], ['2026-11', 200, '2027-02'], ['2026-12', 200, '2027-03']]);
    expect(balance).toEqual({ balance: 600, monthly: 200, granted: 0, nextExpiry: { at: d('2027-01-01T00:00:00Z'), amount: 200 } });
  });

  it('spends from the oldest-expiring grant first, records allocations, and is idempotent on the operation key', async () => {
    const f = scanFixture({ planStartedAt: d('2026-11-05T00:00:00Z') });
    f.addGrant({ periodStart: d('2026-11-01T00:00:00Z'), amount: 200, remaining: 4, expiresAt: d('2027-02-01T00:00:00Z') });
    at('2026-12-15T10:00:00Z');
    const first = await f.service.spend('v1', { kind: 'product_scan', operationKey: 'scan:1' });
    expect(first.charged).toBe(true);
    expect(first.spend).toMatchObject({ kind: 'product_scan', amount: 10, status: 'SPENT' });
    expect(f.allocations().map((a) => a.amount)).toEqual([4, 6]);
    const again = await f.service.spend('v1', { kind: 'product_scan', operationKey: 'scan:1' });
    expect(again).toEqual({ spend: first.spend, charged: false });
    expect(f.spends()).toHaveLength(1);
    expect((await f.service.balance('v1', new Date()))?.balance).toBe(194);
  });

  it('refuses VENDOR_SCAN_CREDITS_EXHAUSTED with needed and balance and writes nothing', async () => {
    const f = scanFixture({ planStartedAt: d('2026-12-01T00:00:00Z'), monthly: 15 });
    at('2026-12-15T10:00:00Z');
    await f.service.spend('v1', { kind: 'image_to_3d', operationKey: 'a' });
    await expect(f.service.spend('v1', { kind: 'product_scan', operationKey: 'b' }))
      .rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_SCAN_CREDITS_EXHAUSTED', needed: 10, balance: 5 } });
    expect(f.spends().map((s) => s.operationKey)).toEqual(['a']);
    expect(f.grants()[0]!.remaining).toBe(5);
  });

  it('a vendor on a plan without scan credits cannot spend', async () => {
    const f = scanFixture({ monthly: 0, planId: 'vendor_free' });
    at('2026-12-15T10:00:00Z');
    await expect(f.service.spend('v1', { kind: 'product_scan', operationKey: 'x' })).rejects.toMatchObject({ response: { balance: 0 } });
    expect(f.grants()).toEqual([]);
  });

  it('refund returns the credits to the same grants, once', async () => {
    const f = scanFixture({ planStartedAt: d('2026-11-05T00:00:00Z') });
    f.addGrant({ periodStart: d('2026-11-01T00:00:00Z'), amount: 200, remaining: 4, expiresAt: d('2027-02-01T00:00:00Z') });
    at('2026-12-15T10:00:00Z');
    await f.service.spend('v1', { kind: 'product_scan', operationKey: 'k' });
    expect(f.grants().map((g) => g.remaining)).toEqual([0, 194]);
    expect(await f.service.refund('v1', 'k')).toEqual({ refunded: true });
    expect(f.grants().map((g) => g.remaining)).toEqual([4, 200]);
    expect(await f.service.refund('v1', 'k')).toEqual({ refunded: false });
    expect(await f.service.refund('v1', 'unknown')).toEqual({ refunded: false });
    expect(f.grants().map((g) => g.remaining)).toEqual([4, 200]);
    expect(f.allocations().map((a) => [a.grantId, a.refundedToGrantId])).toEqual([['g1', 'g1'], ['g2', 'g2']]);
  });

  it('repeated keys: identical SPENT → charged false; REFUNDED → 409 SCAN_OPERATION_REFUNDED; other kind → 409 SCAN_OPERATION_CONFLICT', async () => {
    const f = scanFixture({ planStartedAt: d('2026-12-01T00:00:00Z') });
    at('2026-12-15T10:00:00Z');
    await f.service.spend('v1', { kind: 'product_scan', operationKey: 'a' });
    expect((await f.service.spend('v1', { kind: 'product_scan', operationKey: 'a' })).charged).toBe(false);
    await expect(f.service.spend('v1', { kind: 'image_to_3d', operationKey: 'a' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'SCAN_OPERATION_CONFLICT' } });
    await f.service.refund('v1', 'a');
    await expect(f.service.spend('v1', { kind: 'product_scan', operationKey: 'a' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'SCAN_OPERATION_REFUNDED' } });
    expect(f.spends()).toHaveLength(1);
    expect((await f.service.balance('v1', new Date()))?.balance).toBe(200);
  });

  it('a refund whose grant expired meanwhile becomes a new refund grant of the current month (31 Dec → 1 Jan)', async () => {
    // Satıcı Pro since October: on 31 Dec the October grant (expires 1 Jan) is spent first.
    const f = scanFixture({ planStartedAt: d('2026-10-03T00:00:00Z') });
    f.addGrant({ periodStart: d('2026-10-01T00:00:00Z'), amount: 200, remaining: 4, expiresAt: d('2027-01-01T00:00:00Z') });
    at('2026-12-31T23:59:00Z');
    await f.service.spend('v1', { kind: 'product_scan', operationKey: 'nye' });
    const [oct] = f.grants();
    expect(oct!.remaining).toBe(0);
    at('2027-01-01T00:00:30Z');
    expect(await f.service.refund('v1', 'nye')).toEqual({ refunded: true });
    expect(oct!.remaining).toBe(0); // the expired grant is not touched
    const refund = f.grants().find((g) => g.kind === 'refund')!;
    expect(refund).toMatchObject({ amount: 4, remaining: 4, planId: null, periodStart: d('2027-01-01T00:00:00Z'), expiresAt: d('2027-04-01T00:00:00Z') });
    // The other 6 came from November's live grant and go back there; each allocation records its target.
    const nov = f.grants().find((g) => g.periodStart.getTime() === d('2026-11-01T00:00:00Z').getTime())!;
    expect(nov.remaining).toBe(200);
    expect(f.allocations().map((a) => [a.grantId, a.amount, a.refundedToGrantId])).toEqual([[oct!.id, 4, refund.id], [nov.id, 6, nov.id]]);
    // The refund grant does not count towards January's plan grant: the month still gets its full 200.
    const balance = await f.service.balance('v1', new Date());
    expect(f.grants().filter((g) => g.kind === 'plan' && g.periodStart.getTime() === d('2027-01-01T00:00:00Z').getTime()).map((g) => g.amount)).toEqual([200]);
    expect(balance?.balance).toBe(200 + 200 + 200 + 4); // Nov + Dec + Jan + refund
  });

  it('raising the plan amount tops up the current month only, never past months that already have a grant', async () => {
    const f = scanFixture({ planStartedAt: d('2026-10-03T00:00:00Z') });
    const now = at('2026-12-15T10:00:00Z');
    await f.service.balance('v1', now);
    expect(months(f.grants()).map((m) => m[1])).toEqual([200, 200, 200]);
    f.vendor.monthly = 300; // admin edits scanCreditsMonthly of the plan
    expect((await f.service.balance('v1', now))?.balance).toBe(700);
    expect(months(f.grants())).toEqual([['2026-10', 200, '2027-01'], ['2026-11', 200, '2027-02'], ['2026-12', 200, '2027-03'], ['2026-12', 100, '2027-03']]);
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('a %s vendor gets no grants, no balance (null) and cannot spend; existing grants stay', async (status) => {
    const f = scanFixture({ planStartedAt: d('2026-10-03T00:00:00Z'), status });
    f.addGrant({ periodStart: d('2026-12-01T00:00:00Z'), amount: 200, expiresAt: d('2027-03-01T00:00:00Z') });
    const now = at('2026-12-15T10:00:00Z');
    expect(await f.service.balance('v1', now)).toBeNull();
    await expect(f.service.spend('v1', { kind: 'product_scan', operationKey: 'x' })).rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_NOT_APPROVED', status } });
    expect(f.grants()).toHaveLength(1);
    expect(f.grants()[0]!.remaining).toBe(200);
    expect(f.spends()).toEqual([]);
  });

  it('a mid-month upgrade adds a second grant for the difference', async () => {
    const f = scanFixture({ planStartedAt: d('2026-12-01T00:00:00Z') });
    const now = at('2026-12-15T10:00:00Z');
    await f.service.balance('v1', now);
    Object.assign(f.vendor, { planId: 'vendor_business_monthly', monthly: 700, planStartedAt: now });
    expect(await f.service.balance('v1', now)).toMatchObject({ balance: 700, monthly: 700 });
    expect(f.grants().map((g) => [g.amount, g.planId])).toEqual([[200, 'vendor_pro_monthly'], [500, 'vendor_business_monthly']]);
  });

  it('an admin switch grants the old plan\'s missing months first, then restarts the plan month (upgrade adds the difference)', async () => {
    // Satıcı Pro since October, nobody read the balance; the admin upgrades to Business on Dec 15.
    const f = scanFixture({ planStartedAt: d('2026-10-03T00:00:00Z') });
    const now = at('2026-12-15T10:00:00Z');
    const entitlements = new EntitlementsService(f.db as unknown as PrismaService, {} as never);
    await entitlements.switchVendorPlan('v1', 'vendor_business_monthly', { by: 'admin' });
    expect(f.locks).toEqual(['v1']);
    expect(f.vendor).toMatchObject({ planId: 'vendor_business_monthly', planStartedAt: now });
    expect(months(f.grants())).toEqual([['2026-10', 200, '2027-01'], ['2026-11', 200, '2027-02'], ['2026-12', 200, '2027-03']]);
    expect(await f.service.balance('v1', now)).toMatchObject({ balance: 1100, monthly: 700 });
    expect(months(f.grants()).at(-1)).toEqual(['2026-12', 500, '2027-03']);
    // A downgrade takes nothing back and grants nothing this month.
    await entitlements.switchVendorPlan('v1', 'vendor_pro_monthly', { by: 'admin' });
    expect(await f.service.balance('v1', now)).toMatchObject({ balance: 1100, monthly: 200 });
    expect(f.grants()).toHaveLength(4);
  });

  it('rejects invalid keys and kinds before any write', async () => {
    const f = scanFixture();
    await expect(f.service.spend('v1', { kind: 'product_scan', operationKey: '' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(f.service.spend('v1', { kind: 'upload' as never, operationKey: 'x' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(f.service.refund('v1', 'x'.repeat(201))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    expect(f.db.$transaction).not.toHaveBeenCalled();
  });
});
