import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { CreditOperationStatus, type Prisma, VendorStatus, type VendorScanSpend } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { utcMonth } from '../entitlements/user-lock';
import { VENDOR_SCAN, VENDOR_SCAN_COSTS, VENDOR_SCAN_KINDS, type VendorScanKind } from './catalogue';

/** The first instant of the UTC month `months` after (or before, when negative) the month of `date`. */
export const addUtcMonths = (date: Date, months: number): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));

/** A grant made for `periodStart` is spendable until `periodStart` + carryMonths (exclusive). */
export const scanGrantExpiry = (periodStart: Date): Date => addUtcMonths(periodStart, VENDOR_SCAN.carryMonths);

/** `vendor_scan_grants.kind`: the month's plan grant, or credits of a refunded charge whose grant had expired. */
export const SCAN_GRANT_PLAN = 'plan';
export const SCAN_GRANT_REFUND = 'refund';
/** OC-36: credits an admin gave, whatever the vendor's plan. */
export const SCAN_GRANT_ADMIN = 'admin';
/** OC-36: `vendor_scan_spends.kind` of unspent admin credits taken back. Not a kind of work: `spend` refuses it. */
export const SCAN_TAKEBACK = 'admin_takeback';
/** Admin grants do not expire. The spend order (oldest expiry first) then uses the plan's monthly credits before them. */
export const SCAN_GRANT_NEVER = new Date(Date.UTC(9999, 11, 31));
/** The most one admin action may give (50 detailed models): a guard against a typing mistake, not a budget. */
export const SCAN_ADMIN_GRANT_MAX = 1000;

export interface ScanGrantPlan {
  periodStart: Date;
  amount: number;
  expiresAt: Date;
}

/**
 * Pure: the plan grants a vendor is missing at `now`. The window runs from the later of the plan's assignment month and the
 * oldest month whose grant can still be alive (`now` − (carryMonths − 1) months, i.e. two months back) to the current month.
 *
 * - A past month of the window with NO plan grant at all is backfilled with `monthly` (nobody read the balance that month).
 * - A past month that already has a plan grant is never topped up: raising the plan's `scanCreditsMonthly` (admin) or a
 *   switch only affects the current month.
 * - The current month is topped up to `monthly`: `monthly` − everything plan-granted this month, whatever plan granted it. This
 *   gives the mid-month upgrade a second grant for the difference (Satıcı Pro 200 → Business 700 adds 500); a downgrade grants
 *   nothing and takes nothing back; switching up again only tops up once.
 *
 * `planStartedAt` null (a vendor put on a plan without `switchVendorPlan`) counts from the current month only. A plan without
 * scan credits (vendor_application, vendor_free) grants nothing. `granted` counts plan grants only (refund grants excluded).
 */
export function missingScanGrants(input: {
  now: Date;
  planStartedAt: Date | null;
  monthly: number;
  /** Σ amount of PLAN grants per period start (key: `periodStart.getTime()`). */
  granted: ReadonlyMap<number, number>;
}): ScanGrantPlan[] {
  if (!(input.monthly > 0)) return [];
  const current = utcMonth(input.now);
  const oldestAlive = addUtcMonths(current, -(VENDOR_SCAN.carryMonths - 1));
  const started = input.planStartedAt ? utcMonth(input.planStartedAt) : current;
  const out: ScanGrantPlan[] = [];
  for (let m = started > oldestAlive ? started : oldestAlive; m <= current; m = addUtcMonths(m, 1)) {
    const already = input.granted.get(m.getTime()) ?? 0;
    const missing = m < current ? (already > 0 ? 0 : input.monthly) : input.monthly - already;
    if (missing > 0) out.push({ periodStart: m, amount: missing, expiresAt: scanGrantExpiry(m) });
  }
  return out;
}

export interface SpendableGrant {
  id: string;
  remaining: number;
  expiresAt: Date;
}

/** Pure: take `cost` from the grants that expire first (input in spend order); null when they cannot pay it. */
export function allocateScanCredits(grants: readonly SpendableGrant[], cost: number): { grantId: string; amount: number }[] | null {
  const out: { grantId: string; amount: number }[] = [];
  let left = cost;
  for (const grant of grants) {
    if (left <= 0) break;
    const take = Math.min(grant.remaining, left);
    if (take > 0) { out.push({ grantId: grant.id, amount: take }); left -= take; }
  }
  return left > 0 ? null : out;
}

/**
 * Top up the vendor's plan grants (see `missingScanGrants`). Only an APPROVED vendor is granted anything: a pending, rejected
 * or suspended vendor gets no new grants (grants it already has stay untouched). The caller holds the vendor row lock
 * (`withVendorLock`): without a unique on (vendor_id, period_start) the lock is what keeps two concurrent callers from
 * granting the same month twice. Also called by `EntitlementsService.switchVendorPlan` before it changes the plan, so the old
 * plan's months inside the window are granted at the old plan's rate before `plan_started_at` moves.
 */
export async function ensureVendorScanGrants(tx: Prisma.TransactionClient, vendorId: string, now: Date): Promise<number> {
  const missing = await readMissing(tx, vendorId, now);
  if (!missing.grants.length) return 0;
  await tx.vendorScanGrant.createMany({
    data: missing.grants.map((g) => ({
      vendorId, periodStart: g.periodStart, amount: g.amount, remaining: g.amount, expiresAt: g.expiresAt,
      planId: missing.planId, kind: SCAN_GRANT_PLAN, createdAt: now,
    })),
  });
  return missing.grants.length;
}

interface VendorScanState {
  planId: string;
  status: VendorStatus;
  monthly: number;
  grants: ScanGrantPlan[];
}

async function readMissing(db: Prisma.TransactionClient, vendorId: string, now: Date): Promise<VendorScanState> {
  const vendor = await db.vendorProfile.findUniqueOrThrow({
    where: { id: vendorId },
    select: { planId: true, planStartedAt: true, status: true, plan: { select: { scanCreditsMonthly: true } } },
  });
  const monthly = Math.max(0, vendor.plan.scanCreditsMonthly);
  const state = { planId: vendor.planId, status: vendor.status, monthly, grants: [] as ScanGrantPlan[] };
  if (vendor.status !== VendorStatus.APPROVED || monthly <= 0) return state;
  const rows = await db.vendorScanGrant.findMany({
    where: { vendorId, kind: SCAN_GRANT_PLAN, periodStart: { gte: addUtcMonths(now, -(VENDOR_SCAN.carryMonths - 1)) } },
    select: { periodStart: true, amount: true },
  });
  const granted = new Map<number, number>();
  for (const row of rows) granted.set(row.periodStart.getTime(), (granted.get(row.periodStart.getTime()) ?? 0) + row.amount);
  state.grants = missingScanGrants({ now, planStartedAt: vendor.planStartedAt, monthly, granted });
  return state;
}

/**
 * The vendor row lock every scan-credit write takes (also the lock `switchVendorPlan` holds). With the root client it opens its
 * own transaction; with a transaction client it locks inside the caller's transaction until commit. NO KEY UPDATE: serialises
 * the lockers without blocking inserts that reference the vendor (see `entitlements/user-lock.ts`).
 */
export async function withVendorLock<T>(
  prisma: PrismaService,
  vendorId: string,
  db: Prisma.TransactionClient,
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (db === prisma) return prisma.$transaction((tx) => withVendorLock(prisma, vendorId, tx, action));
  await db.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ${vendorId} FOR NO KEY UPDATE`;
  return action(db);
}

export class VendorScanCreditsExhaustedException extends ForbiddenException {
  constructor(needed: number, balance: number) {
    super({ code: 'VENDOR_SCAN_CREDITS_EXHAUSTED', needed, balance, message: 'Your scan credits are used up for now.' });
  }
}

export interface VendorScanAdminRequest {
  /** Whole credits, 1 to `SCAN_ADMIN_GRANT_MAX`. */
  amount: number;
  reason: string;
  actorId: string;
  /** Unique per action (the client makes one per opened form), so a double click counts once. */
  operationKey: string;
}

export interface VendorScanBalance {
  /** Σ remaining of the unexpired grants: what the vendor can spend now. */
  balance: number;
  /** The current plan's monthly grant (0 for plans without scan credits). */
  monthly: number;
  /** OC-36: the part of `balance` an admin gave; it does not expire. */
  granted: number;
  /** The earliest expiry among grants that still hold credits (exclusive instant), and how many credits expire then. Null when none expires. */
  nextExpiry: { at: Date; amount: number } | null;
}

export interface VendorScanSpendRequest {
  kind: VendorScanKind;
  /** Idempotency key, unique per vendor (e.g. `image3d:<jobId>`). See `spend` for what a repeated key answers. */
  operationKey: string;
}

/**
 * S6-5 (§4.7) — vendor scan credits: monthly grants of the vendor plan's `scanCreditsMonthly`, each spendable for three months
 * (unused credits accumulate up to 3 months), spent oldest-expiring first. Only APPROVED vendors are granted credits, can
 * spend them and see a balance.
 *
 * Charged ONLY for work our own infrastructure does (owner Q2): photo/image-based 3D generation (`product_scan`, 10 credits)
 * and image-to-3D (`image_to_3d`, 10 credits, provisional). Uploading a ready 3D file (`POST /vendor/assets`) is free and Tier 1
 * model requests keep `modelQuota`. Photo-model rounds are charged through
 * `ScanCreditsCharge` (photo-model/charge.ts, OC-36). Another endpoint calls
 * `spend(vendorId, { kind, operationKey })` before the job is queued (pass its transaction so the charge commits with the job
 * row) and `refund(vendorId, operationKey)` when the job fails without a result.
 *
 * Grants are written lazily (`ensureVendorScanGrants`) on the first balance read or spend of a month, so nothing needs a cron.
 * A downgrade takes nothing back: grants already made stay spendable until they expire.
 */
@Injectable()
export class VendorScanCreditsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Top up missing grants under the vendor lock; returns how many grant rows were written. */
  ensureGrants(vendorId: string, now = new Date(), db: Prisma.TransactionClient = this.prisma): Promise<number> {
    return withVendorLock(this.prisma, vendorId, db, (tx) => ensureVendorScanGrants(tx, vendorId, now));
  }

  /**
   * The balance after topping up missing grants (the lock is taken only when a grant is actually missing). Null for a vendor
   * that is not APPROVED: it has no usable scan credits (grants it already holds stay in the database untouched).
   */
  async balance(vendorId: string, now = new Date(), db: Prisma.TransactionClient = this.prisma): Promise<VendorScanBalance | null> {
    const state = await readMissing(db, vendorId, now);
    if (state.status !== VendorStatus.APPROVED) return null;
    if (state.grants.length) await this.ensureGrants(vendorId, now, db);
    const grants = await this.spendable(db, vendorId, now);
    const balance = grants.reduce((sum, g) => sum + g.remaining, 0);
    const granted = grants.filter((g) => g.kind === SCAN_GRANT_ADMIN).reduce((sum, g) => sum + g.remaining, 0);
    const first = grants.find((g) => g.kind !== SCAN_GRANT_ADMIN);
    const nextExpiry = first
      ? { at: first.expiresAt, amount: grants.filter((g) => g.expiresAt.getTime() === first.expiresAt.getTime()).reduce((s, g) => s + g.remaining, 0) }
      : null;
    return { balance, monthly: state.monthly, granted, nextExpiry };
  }

  /** The price of one kind of work (catalogue). */
  cost(kind: VendorScanKind): number {
    return VENDOR_SCAN_COSTS[kind];
  }

  /**
   * Charge one piece of work, under the vendor lock.
   *
   * Repeated `operationKey` contract:
   * - the same key with the same `kind`, still SPENT → `{ spend, charged: false }` (a retry is never charged twice);
   * - the same key already REFUNDED → 409 SCAN_OPERATION_REFUNDED (a refunded operation is final; use a new key);
   * - the same key with another `kind` → 409 SCAN_OPERATION_CONFLICT.
   *
   * Otherwise: a vendor that is not APPROVED → 403 VENDOR_NOT_APPROVED; missing grants are topped up, the cost is taken from
   * the grants that expire first, and the header plus one allocation row per grant are written. VENDOR_SCAN_CREDITS_EXHAUSTED
   * (403, `{ needed, balance }`) with nothing written when the unexpired grants cannot pay.
   */
  async spend(
    vendorId: string,
    request: VendorScanSpendRequest,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<{ spend: VendorScanSpend; charged: boolean }> {
    this.assertKey(request.operationKey);
    if (!(VENDOR_SCAN_KINDS as readonly string[]).includes(request.kind)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Unknown scan credit kind.' });
    }
    return withVendorLock(this.prisma, vendorId, db, async (tx) => {
      const existing = await tx.vendorScanSpend.findUnique({ where: { vendorId_operationKey: { vendorId, operationKey: request.operationKey } } });
      if (existing) {
        if (existing.status === CreditOperationStatus.REFUNDED) {
          throw new ConflictException({ code: 'SCAN_OPERATION_REFUNDED', message: 'This scan operation was refunded; start a new one.' });
        }
        if (existing.kind !== request.kind) {
          throw new ConflictException({ code: 'SCAN_OPERATION_CONFLICT', message: 'This operation key belongs to another kind of work.' });
        }
        return { spend: existing, charged: false };
      }
      const now = new Date();
      const state = await readMissing(tx, vendorId, now);
      if (state.status !== VendorStatus.APPROVED) {
        throw new ForbiddenException({ code: 'VENDOR_NOT_APPROVED', status: state.status, message: 'This vendor account cannot use scan credits.' });
      }
      await ensureVendorScanGrants(tx, vendorId, now);
      const cost = VENDOR_SCAN_COSTS[request.kind];
      const grants = await this.spendable(tx, vendorId, now);
      const allocation = allocateScanCredits(grants, cost);
      if (!allocation) throw new VendorScanCreditsExhaustedException(cost, grants.reduce((s, g) => s + g.remaining, 0));
      const spend = await tx.vendorScanSpend.create({
        data: { vendorId, operationKey: request.operationKey, kind: request.kind, amount: cost, status: CreditOperationStatus.SPENT, createdAt: now },
      });
      await this.take(tx, spend.id, allocation);
      return { spend, charged: true };
    });
  }

  /**
   * Undo one charge: SPENT → REFUNDED and every allocation goes back. Credits taken from a grant that is still alive return to
   * it; credits taken from a grant that has expired meanwhile (`expiresAt <= now`) become ONE new `refund` grant of the current
   * UTC month (expiring current month + 3 months, so they are usable again). Each allocation records where its credits went
   * (`refundedToGrantId`). Refund grants never count towards the month's plan amount. Idempotent: an unknown key or a spend
   * already refunded changes nothing (`refunded: false`).
   */
  async refund(vendorId: string, operationKey: string, db: Prisma.TransactionClient = this.prisma): Promise<{ refunded: boolean }> {
    this.assertKey(operationKey);
    return withVendorLock(this.prisma, vendorId, db, async (tx) => {
      const spend = await tx.vendorScanSpend.findUnique({ where: { vendorId_operationKey: { vendorId, operationKey } } });
      if (!spend || spend.status !== CreditOperationStatus.SPENT) return { refunded: false };
      const claimed = await tx.vendorScanSpend.updateMany({
        where: { id: spend.id, status: CreditOperationStatus.SPENT },
        data: { status: CreditOperationStatus.REFUNDED },
      });
      if (claimed.count !== 1) return { refunded: false };
      const now = new Date();
      const allocations = await tx.vendorScanSpendAllocation.findMany({ where: { spendId: spend.id }, include: { grant: { select: { expiresAt: true } } } });
      const expired = allocations.filter((a) => a.grant.expiresAt.getTime() <= now.getTime());
      const reissue = expired.reduce((sum, a) => sum + a.amount, 0);
      let refundGrantId: string | null = null;
      if (reissue > 0) {
        const periodStart = utcMonth(now);
        const grant = await tx.vendorScanGrant.create({
          data: { vendorId, periodStart, amount: reissue, remaining: reissue, expiresAt: scanGrantExpiry(periodStart), planId: null, kind: SCAN_GRANT_REFUND, createdAt: now },
        });
        refundGrantId = grant.id;
      }
      for (const a of allocations) {
        const toExpired = a.grant.expiresAt.getTime() <= now.getTime();
        if (!toExpired) await tx.vendorScanGrant.update({ where: { id: a.grantId }, data: { remaining: { increment: a.amount } } });
        await tx.vendorScanSpendAllocation.update({
          where: { spendId_grantId: { spendId: a.spendId, grantId: a.grantId } },
          data: { refundedToGrantId: toExpired ? refundGrantId : a.grantId },
        });
      }
      return { refunded: true };
    });
  }

  /**
   * OC-36: an admin gives credits, whatever the vendor's plan (`inTx` writes the audit record in the same transaction). The
   * vendor must be APPROVED: nobody else can spend. The same key with the same amount and reason answers the first grant
   * again (`granted: false`); with others it is refused.
   */
  async adminGrant(vendorId: string, request: VendorScanAdminRequest, inTx: (tx: Prisma.TransactionClient) => Promise<void>): Promise<{ granted: boolean }> {
    this.assertAdminRequest(request);
    return withVendorLock(this.prisma, vendorId, this.prisma, async (tx) => {
      const existing = await tx.vendorScanGrant.findUnique({ where: { vendorId_operationKey: { vendorId, operationKey: request.operationKey } } });
      if (existing) return this.sameAdminRequest(existing, request, { granted: false });
      const now = new Date();
      const vendor = await tx.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, select: { status: true } });
      if (vendor.status !== VendorStatus.APPROVED) {
        throw new ConflictException({ code: 'VENDOR_NOT_APPROVED', status: vendor.status, message: 'Only an approved vendor can be given credits.' });
      }
      await tx.vendorScanGrant.create({
        data: {
          vendorId, periodStart: utcMonth(now), amount: request.amount, remaining: request.amount, expiresAt: SCAN_GRANT_NEVER, planId: null, kind: SCAN_GRANT_ADMIN,
          actorId: request.actorId, note: request.reason, operationKey: request.operationKey, createdAt: now,
        },
      });
      await inTx(tx);
      return { granted: true };
    });
  }

  /**
   * OC-36: an admin takes unspent admin credits back, the newest grant first (the one a typing mistake made). Plan credits are
   * never touched. More than what is left of them: 409 SCAN_TAKEBACK_TOO_MUCH with nothing written, so a balance never goes below 0.
   */
  async adminTakeBack(vendorId: string, request: VendorScanAdminRequest, inTx: (tx: Prisma.TransactionClient) => Promise<void>): Promise<{ taken: boolean }> {
    this.assertAdminRequest(request);
    const operationKey = `takeback:${request.operationKey}`;
    return withVendorLock(this.prisma, vendorId, this.prisma, async (tx) => {
      const existing = await tx.vendorScanSpend.findUnique({ where: { vendorId_operationKey: { vendorId, operationKey } } });
      if (existing) return this.sameAdminRequest(existing, request, { taken: false });
      const now = new Date();
      const grants = (await this.spendable(tx, vendorId, now)).filter((g) => g.kind === SCAN_GRANT_ADMIN).reverse();
      const allocation = allocateScanCredits(grants, request.amount);
      if (!allocation) {
        throw new ConflictException({ code: 'SCAN_TAKEBACK_TOO_MUCH', available: grants.reduce((s, g) => s + g.remaining, 0), message: 'The vendor has fewer unspent granted credits than that.' });
      }
      const entry = await tx.vendorScanSpend.create({
        data: { vendorId, operationKey, kind: SCAN_TAKEBACK, amount: request.amount, status: CreditOperationStatus.SPENT, actorId: request.actorId, note: request.reason, createdAt: now },
      });
      await this.take(tx, entry.id, allocation);
      await inTx(tx);
      return { taken: true };
    });
  }

  private assertAdminRequest(request: VendorScanAdminRequest): void {
    this.assertKey(request.operationKey);
    if (!Number.isInteger(request.amount) || request.amount < 1 || request.amount > SCAN_ADMIN_GRANT_MAX || request.reason.trim() === '') {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: `The amount must be a whole number from 1 to ${SCAN_ADMIN_GRANT_MAX}, with a reason.` });
    }
  }

  private sameAdminRequest<T>(row: { amount: number; note: string | null; actorId: string | null }, request: VendorScanAdminRequest, answer: T): T {
    if (row.amount === request.amount && row.note === request.reason && row.actorId === request.actorId) return answer;
    throw new ConflictException({ code: 'SCAN_OPERATION_CONFLICT', message: 'This operation key belongs to another action.' });
  }

  private async take(tx: Prisma.TransactionClient, spendId: string, allocation: readonly { grantId: string; amount: number }[]): Promise<void> {
    await tx.vendorScanSpendAllocation.createMany({ data: allocation.map((a) => ({ spendId, grantId: a.grantId, amount: a.amount })) });
    for (const a of allocation) await tx.vendorScanGrant.update({ where: { id: a.grantId }, data: { remaining: { decrement: a.amount } } });
  }

  /** Unexpired grants that still hold credits, in spend order (oldest expiry first; admin grants never expire, so last). */
  private spendable(db: Prisma.TransactionClient, vendorId: string, now: Date): Promise<(SpendableGrant & { kind: string })[]> {
    return db.vendorScanGrant.findMany({
      where: { vendorId, expiresAt: { gt: now }, remaining: { gt: 0 } },
      orderBy: [{ expiresAt: 'asc' }, { periodStart: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, remaining: true, expiresAt: true, kind: true },
    });
  }

  private assertKey(operationKey: string): void {
    if (typeof operationKey !== 'string' || operationKey.length < 1 || operationKey.length > 200) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Invalid scan credit operation key.' });
    }
  }
}
