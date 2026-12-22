/**
 * OC-36 against a real PostgreSQL: the credits an admin gives and takes back, and the photo-model charge over them
 * (`ScanCreditsCharge` over `VendorScanCreditsService`). Row locks, CHECKs and the unique keys are the database's own, so the
 * races are real ones. No AppModule, no Redis, no storage, no network.
 *
 * Runs only against a disposable local database whose name holds `_tmp_`, migrated to head:
 *   DATABASE_URL=postgresql://…@127.0.0.1:5463/oc36_tmp_checks pnpm --filter @keyif/api exec vitest run --config test/vitest.vendor-credits-db.config.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SCAN_ADMIN_GRANT_MAX, VendorScanCreditsService } from '../src/billing/vendor-scan-credits.service';
import type { AppConfigService } from '../src/config/app-config.service';
import { ScanCreditsCharge } from '../src/photo-model/charge';
import { PrismaService } from '../src/prisma/prisma.service';

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://refused/');
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.includes('_tmp_')) throw new Error('vendor-credits.db-check: refused, not a disposable local database');

let prisma: PrismaService;
let credits: VendorScanCreditsService;
let charge: ScanCreditsCharge;
let vendorId: string;
const users: string[] = [];
const plans: Record<string, string> = {};
const nothing = async () => undefined;
const ask = (amount: number, operationKey = randomUUID(), reason = 'pilot') => ({ amount, reason, actorId: 'admin-1', operationKey });
const start = (key = `pm-${randomUUID()}-${randomUUID()}`) => prisma.$transaction((tx) => charge.charge(vendorId, { kind: 'photo_model_detailed', operationKey: key, credits: 20 }, tx));
const balance = async () => { const b = await credits.balance(vendorId); return b && { balance: b.balance, granted: b.granted }; };

async function vendorOn(plan: 'free' | 'pro', status: 'APPROVED' | 'PENDING' = 'APPROVED'): Promise<string> {
  const user = await prisma.user.create({ data: { email: `oc36-${randomUUID()}@example.test`, name: 'OC-36', passwordHash: 'x', role: 'VENDOR_USER' } as never });
  users.push(user.id);
  const vendor = await prisma.vendorProfile.create({ data: { userId: user.id, companyName: 'OC-36', slug: `oc36-${randomUUID()}`, taxId: randomUUID().slice(0, 10), planId: plans[plan]!, status } as never });
  return vendor.id;
}

beforeAll(async () => {
  prisma = new PrismaService({ get: () => url.href, isProduction: false, isTest: true } as unknown as AppConfigService);
  await prisma.$connect();
  credits = new VendorScanCreditsService(prisma);
  charge = new ScanCreditsCharge(credits);
  for (const [name, audience, scanCreditsMonthly] of [['free', 'VENDOR', 0], ['pro', 'VENDOR', 200]] as const) {
    plans[name] = (await prisma.planDefinition.create({ data: { code: `oc36-${name}-${randomUUID().slice(0, 8)}`, name, audience, period: 'MONTHLY', price: 0, currency: 'TRY', scanCreditsMonthly } as never })).id;
  }
});
beforeEach(async () => { vendorId = await vendorOn('free'); });
afterAll(async () => {
  await prisma.vendorProfile.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.planDefinition.deleteMany({ where: { id: { in: Object.values(plans) } } });
  await prisma.$disconnect();
});

describe('OC-36: credits given by an admin', () => {
  it('a vendor without plan credits cannot start; once given credits it can, and a failed round comes back to them', async () => {
    expect(await start()).toBe('EXHAUSTED');
    expect(await credits.adminGrant(vendorId, ask(30), nothing)).toEqual({ granted: true });
    const key = `pm-${randomUUID()}-${randomUUID()}`;
    expect(await start(key)).toBe('OK');
    expect(await start(key)).toBe('OK'); // the same round again is not charged again
    expect(await balance()).toEqual({ balance: 10, granted: 10 });
    await prisma.$transaction((tx) => charge.refund(vendorId, key, tx));
    await prisma.$transaction((tx) => charge.refund(vendorId, key, tx));
    expect(await balance()).toEqual({ balance: 30, granted: 30 });
  });

  it('two starts at once on the last credits: one is paid', async () => {
    await credits.adminGrant(vendorId, ask(20), nothing);
    expect((await Promise.all([start(), start()])).sort()).toEqual(['EXHAUSTED', 'OK']);
    expect(await balance()).toEqual({ balance: 0, granted: 0 });
  });

  it('a start and a grant at once: nothing is lost or counted twice', async () => {
    await credits.adminGrant(vendorId, ask(20), nothing);
    const [first] = await Promise.all([start(), credits.adminGrant(vendorId, ask(50), nothing)]);
    expect(first).toBe('OK');
    expect(await balance()).toEqual({ balance: 50, granted: 50 });
  });

  it('a double click gives once and is audited once; the key with another amount is refused', async () => {
    let audits = 0;
    const audit = async () => { audits += 1; };
    const request = ask(40);
    const both = await Promise.all([credits.adminGrant(vendorId, request, audit), credits.adminGrant(vendorId, request, audit)]);
    expect(both.filter((each) => each.granted)).toHaveLength(1);
    expect(audits).toBe(1);
    await expect(credits.adminGrant(vendorId, { ...request, amount: 400 }, audit)).rejects.toMatchObject({ response: { code: 'SCAN_OPERATION_CONFLICT' } });
    expect(await balance()).toEqual({ balance: 40, granted: 40 });
  });

  it('a failed audit record gives nothing', async () => {
    await expect(credits.adminGrant(vendorId, ask(40), async () => { throw new Error('audit'); })).rejects.toThrow('audit');
    expect(await balance()).toEqual({ balance: 0, granted: 0 });
  });

  it('takes back only what is unspent, once per key, and never below 0', async () => {
    await credits.adminGrant(vendorId, ask(30), nothing);
    await start();
    await expect(credits.adminTakeBack(vendorId, ask(11), nothing)).rejects.toMatchObject({ response: { code: 'SCAN_TAKEBACK_TOO_MUCH', available: 10 } });
    const request = ask(10);
    expect(await credits.adminTakeBack(vendorId, request, nothing)).toEqual({ taken: true });
    expect(await credits.adminTakeBack(vendorId, request, nothing)).toEqual({ taken: false });
    expect(await balance()).toEqual({ balance: 0, granted: 0 });
  });

  it('a round refunded after a take-back returns to its own grant, and can then be taken back', async () => {
    await credits.adminGrant(vendorId, ask(30), nothing);
    const key = `pm-${randomUUID()}-${randomUUID()}`;
    await start(key);
    await credits.adminTakeBack(vendorId, ask(10), nothing);
    await prisma.$transaction((tx) => charge.refund(vendorId, key, tx));
    expect(await balance()).toEqual({ balance: 20, granted: 20 });
    await credits.adminTakeBack(vendorId, ask(20), nothing);
    expect(await balance()).toEqual({ balance: 0, granted: 0 });
  });

  it('a take-back and a start at once on the last credits: one of them wins', async () => {
    await credits.adminGrant(vendorId, ask(20), nothing);
    const [round, back] = await Promise.all([start(), credits.adminTakeBack(vendorId, ask(20), nothing).catch(() => null)]);
    expect([round === 'OK', back?.taken === true].filter(Boolean)).toHaveLength(1);
    expect((await balance())?.balance).toBe(0);
  });

  it('the plan\'s credits are spent first and cannot be taken back; granted ones have no expiry', async () => {
    vendorId = await vendorOn('pro');
    await credits.adminGrant(vendorId, ask(50), nothing);
    await start();
    expect(await balance()).toEqual({ balance: 230, granted: 50 });
    expect((await credits.balance(vendorId))?.nextExpiry?.amount).toBe(180);
    await expect(credits.adminTakeBack(vendorId, ask(51), nothing)).rejects.toMatchObject({ response: { code: 'SCAN_TAKEBACK_TOO_MUCH', available: 50 } });
  });

  it('refuses a vendor that is not approved, amounts out of range and an empty reason', async () => {
    const pending = await vendorOn('free', 'PENDING');
    await expect(credits.adminGrant(pending, ask(10), nothing)).rejects.toMatchObject({ response: { code: 'VENDOR_NOT_APPROVED' } });
    for (const amount of [0, -5, 1.5, SCAN_ADMIN_GRANT_MAX + 1, Number.NaN]) await expect(credits.adminGrant(vendorId, ask(amount), nothing)).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(credits.adminGrant(vendorId, ask(10, randomUUID(), '  '), nothing)).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(credits.spend(vendorId, { kind: 'admin_takeback' as never, operationKey: 'x' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
  });
});
