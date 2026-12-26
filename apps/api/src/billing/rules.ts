/**
 * S6 §4.6 — billing rules without payments.
 *
 * Pure functions, integer arithmetic only: every money value is an integer number of minor units (cents or
 * kuruş) or of 1/10,000 currency units (`E4`). No floats are used on a money path; every intermediate value
 * is guarded with `Number.isSafeInteger`. Prices and credit amounts are always parameters — this module does
 * not read the plan catalogue.
 */

import type { Prisma } from '../generated/prisma/client';

export type BillingPeriod = 'MONTHLY' | 'ANNUAL';

/** Lets the credit service map a rule failure: bad input / overflow are bugs (500), the others are user-facing. */
export type BillingRuleErrorCode = 'INVALID_INPUT' | 'OVERFLOW' | 'OVER_CAP' | 'PAYMENTS_DISABLED';

export class BillingRuleError extends Error {
  constructor(readonly code: BillingRuleErrorCode, message: string) {
    super(message);
    this.name = 'BillingRuleError';
  }
}

function nonNegativeInt(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new BillingRuleError('INVALID_INPUT', `${name} must be a non-negative safe integer`);
  return value;
}

function positiveInt(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new BillingRuleError('INVALID_INPUT', `${name} must be a positive safe integer`);
  return value;
}

function safeProduct(name: string, a: number, b: number): number {
  const product = a * b;
  if (!Number.isSafeInteger(product)) throw new BillingRuleError('OVERFLOW', `${name} overflows the safe integer range`);
  return product;
}

/** Exact floor division and remainder for non-negative safe integers (`%` is exact on safe integers). */
function divMod(numerator: number, denominator: number): [number, number] {
  const r = numerator % denominator;
  return [(numerator - r) / denominator, r];
}

/** round_half_up(numerator / denominator) for non-negative integers. */
function divRoundHalfUp(numerator: number, denominator: number): number {
  const [q, r] = divMod(numerator, denominator);
  return 2 * r >= denominator ? q + 1 : q;
}

/** ceil(numerator / denominator) for non-negative integers. */
function divCeil(numerator: number, denominator: number): number {
  const [q, r] = divMod(numerator, denominator);
  return r > 0 ? q + 1 : q;
}

/**
 * Plan price per credit in 1/10,000 of the currency unit (E4), for display and audit only: refund amounts are never
 * computed from this rounded figure.
 * Monthly: round_half_up(priceMinor × 100 / credits). Annual: round_half_up(priceMinor × 100 / (12 × credits)).
 * Plus 999¢/200 → 500 (the 0.04995 tie rounds up), Pro 1999¢/400 → 500, Studio 4900¢/1500 → 327.
 */
export function perCreditPriceE4(input: { priceMinor: number; monthlyCredits: number; period: BillingPeriod }): number {
  const priceMinor = nonNegativeInt('priceMinor', input.priceMinor);
  const credits = positiveInt('monthlyCredits', input.monthlyCredits);
  if (input.period !== 'MONTHLY' && input.period !== 'ANNUAL') throw new BillingRuleError('INVALID_INPUT', 'period must be MONTHLY or ANNUAL');
  const numerator = safeProduct('priceMinor × 100', priceMinor, 100);
  const denominator = input.period === 'ANNUAL' ? safeProduct('12 × credits', 12, credits) : credits;
  return divRoundHalfUp(numerator, denominator);
}

export interface RefundInput {
  priceMinor: number;
  monthlyCredits: number;
  period: BillingPeriod;
  unusedPlanCredits: number;
  /** Prepaid full future months of an annual term (0..11); must be 0 for a monthly plan. */
  remainingMonths?: number;
}

/**
 * Refund on cancellation, in minor units, rounded once and never above the price paid:
 * monthly round_half_up(price × unused / credits); annual round_half_up(price × (months × credits + unused) / (12 × credits)).
 * Only unused PLAN-bucket credits count (at most one month's pool); add-on, promo and used credits are never refunded.
 * A plan without credits refunds its remaining months only. Pro 1999¢, 150 of 400 used → 1999 × 250 / 400 → 1,249¢.
 */
export function cancellationRefundMinor(input: RefundInput): number {
  const price = nonNegativeInt('priceMinor', input.priceMinor);
  const credits = nonNegativeInt('monthlyCredits', input.monthlyCredits);
  const unused = nonNegativeInt('unusedPlanCredits', input.unusedPlanCredits);
  const months = nonNegativeInt('remainingMonths', input.remainingMonths ?? 0);
  if (input.period !== 'MONTHLY' && input.period !== 'ANNUAL') throw new BillingRuleError('INVALID_INPUT', 'period must be MONTHLY or ANNUAL');
  if (months > (input.period === 'ANNUAL' ? 11 : 0)) throw new BillingRuleError('INVALID_INPUT', 'remainingMonths is out of range for the period');
  // Without a credit pool a month is one indivisible unit and there is no current-month part.
  const perMonth = Math.max(1, credits);
  const units = months * perMonth + Math.min(unused, credits);
  const termUnits = (input.period === 'ANNUAL' ? 12 : 1) * perMonth;
  return Math.min(price, divRoundHalfUp(safeProduct('priceMinor × unused units', price, units), termUnits));
}

/**
 * Refund quote while `PAYMENTS_ENABLED` is off: the figure is computed for display and audit only.
 * No money moves — there is no checkout, refund or payout path to call. `moneyMoves` is always `false`.
 */
export function refundQuoteOnly(input: RefundInput): {
  perCreditE4: number; unusedPlanCredits: number; refundMinor: number; moneyMoves: false;
} {
  return {
    perCreditE4: input.monthlyCredits > 0 ? perCreditPriceE4(input) : 0,
    unusedPlanCredits: input.unusedPlanCredits,
    refundMinor: cancellationRefundMinor(input),
    moneyMoves: false,
  };
}

/** Annual terms without an explicit expiry end on the UTC anniversary. Clamp February 29 to February 28. */
export function annualTermEnd(startedAt: Date): Date {
  const end = new Date(startedAt);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  if (end.getUTCMonth() !== startedAt.getUTCMonth()) end.setUTCDate(0);
  return end;
}

/** Unpaid days a subscription stays valid after its term ends. 0: no free extension until the owner decides otherwise. */
export const SUBSCRIPTION_GRACE_DAYS = 0;

export interface SubscriptionTerm {
  status: string;
  startedAt: Date;
  expiresAt: Date | null;
  plan: { period: string };
}

/** The instant a term ends; null = open ended. An annual row without a recorded expiry ends on its anniversary. */
export function subscriptionTermEnd(sub: Omit<SubscriptionTerm, 'status'>): Date | null {
  return sub.expiresAt ?? (sub.plan.period === 'ANNUAL' ? annualTermEnd(sub.startedAt) : null);
}

/** A term is valid while its end is after this instant. */
export const subscriptionCutoff = (now: Date): Date => new Date(now.getTime() - SUBSCRIPTION_GRACE_DAYS * 86_400_000);

/**
 * THE rule for "does this subscription grant its plan at `now`": ACTIVE and now < term end + grace (the end instant itself is
 * expired). Queries use `currentSubscriptionWhere`, raw SQL repeats it (admin/admin-plans.controller.ts): keep them equal.
 */
export function subscriptionIsCurrent(sub: SubscriptionTerm, now: Date): boolean {
  const end = subscriptionTermEnd(sub);
  return sub.status === 'ACTIVE' && (end === null || end.getTime() > subscriptionCutoff(now).getTime());
}

/** `annualTermEnd(startedAt) > at` as a filter on `startedAt`, including the February 29 clamp. */
function annualStartedWithin(at: Date): Prisma.UserSubscriptionWhereInput {
  const year = at.getUTCFullYear() - 1;
  const month = at.getUTCMonth();
  const day = at.getUTCDate();
  const oneYearBefore = new Date(at);
  oneYearBefore.setUTCFullYear(year);
  // `at` is February 29: every start on February 28 a year earlier has ended.
  if (oneYearBefore.getUTCMonth() !== month) return { startedAt: { gte: new Date(Date.UTC(year, 2, 1)) } };
  const after: Prisma.UserSubscriptionWhereInput = { startedAt: { gt: oneYearBefore } };
  // `at` is February 28 and a year earlier had a 29th: those starts end today, at their own time of day.
  const leapDay = new Date(oneYearBefore);
  leapDay.setUTCDate(29);
  if (month !== 1 || day !== 28 || leapDay.getUTCMonth() !== 1) return after;
  return { ...after, NOT: { startedAt: { gte: new Date(Date.UTC(year, 1, 29)), lte: leapDay } } };
}

/** `subscriptionIsCurrent` as a Prisma filter. */
export function currentSubscriptionWhere(now: Date): Prisma.UserSubscriptionWhereInput {
  const at = subscriptionCutoff(now);
  return {
    status: 'ACTIVE',
    OR: [
      { expiresAt: { gt: at } },
      { expiresAt: null, plan: { period: { not: 'ANNUAL' } } },
      { expiresAt: null, plan: { period: 'ANNUAL' }, ...annualStartedWithin(at) },
    ],
  };
}

/** Full future UTC credit months, excluding the current month and any final partial month. */
export function remainingAnnualMonths(now: Date, expiresAt: Date): number {
  const distance = (expiresAt.getUTCFullYear() - now.getUTCFullYear()) * 12 + expiresAt.getUTCMonth() - now.getUTCMonth();
  return Math.max(0, Math.min(11, distance - 1));
}

/**
 * PLAN-bucket credits after an upgrade or downgrade mid-period: max(0, newMonthlyCredits − planCreditsUsedThisPeriod).
 * A switch never refills the period and unused credits never roll over.
 */
export function planCreditsAfterSwitch(input: { newMonthlyCredits: number; planCreditsUsedThisPeriod: number }): number {
  const credits = nonNegativeInt('newMonthlyCredits', input.newMonthlyCredits);
  const used = nonNegativeInt('planCreditsUsedThisPeriod', input.planCreditsUsedThisPeriod);
  return Math.max(0, credits - used);
}

export type SpendSplit = { plan: number; promo: number; addon: number };

/**
 * Split a cost across buckets in the fixed order PLAN → PROMO → ADDON.
 * Returns `null` (nothing is taken) when the buckets together hold less than the cost.
 */
export function spendSplit(input: { cost: number; plan: number; promo: number; addon: number }): SpendSplit | null {
  let remaining = nonNegativeInt('cost', input.cost);
  const plan = nonNegativeInt('plan', input.plan);
  const promo = nonNegativeInt('promo', input.promo);
  const addon = nonNegativeInt('addon', input.addon);
  const total = plan + promo + addon;
  if (!Number.isSafeInteger(total)) throw new BillingRuleError('OVERFLOW', 'bucket total overflows the safe integer range');
  if (total < remaining) return null;
  const fromPlan = Math.min(plan, remaining);
  remaining -= fromPlan;
  const fromPromo = Math.min(promo, remaining);
  remaining -= fromPromo;
  return { plan: fromPlan, promo: fromPromo, addon: remaining };
}

export type WebUsageOptions = { capMinor?: number; blockPriceMinor?: number; blockCredits?: number };

const DEFAULT_CAP_MINOR = 2000;
const DEFAULT_BLOCK_PRICE_MINOR = 600;
const DEFAULT_BLOCK_CREDITS = 100;

/**
 * Web usage billing limits: whole blocks of `blockCredits` at `blockPriceMinor` up to the user's cap.
 * Default cap $20, $6 per 100 credits → at most 3 blocks / 300 credits. Unreachable while payments are off.
 */
export function webUsageOverage(options: WebUsageOptions = {}): { maxBlocks: number; maxCredits: number } {
  const capMinor = nonNegativeInt('capMinor', options.capMinor ?? DEFAULT_CAP_MINOR);
  const blockPriceMinor = positiveInt('blockPriceMinor', options.blockPriceMinor ?? DEFAULT_BLOCK_PRICE_MINOR);
  const blockCredits = positiveInt('blockCredits', options.blockCredits ?? DEFAULT_BLOCK_CREDITS);
  const [maxBlocks] = divMod(capMinor, blockPriceMinor);
  return { maxBlocks, maxCredits: safeProduct('maxBlocks × blockCredits', maxBlocks, blockCredits) };
}

/**
 * Overage charge in minor units for the month: ceil(creditsBeyondPlan / blockCredits) × blockPriceMinor, where
 * `creditsBeyondPlan` is the **cumulative** credits used past the plan this month (not one call's cost).
 * Throws `OVER_CAP` when the blocks needed exceed the user's cap — usage past the cap is refused, not billed.
 * Use `webUsageOverage().maxCredits` to ask how much overage is still allowed.
 */
export function overageChargeMinor(input: { creditsBeyondPlan: number } & WebUsageOptions): number {
  const credits = nonNegativeInt('creditsBeyondPlan', input.creditsBeyondPlan);
  const { maxBlocks } = webUsageOverage(input);
  const blockPriceMinor = input.blockPriceMinor ?? DEFAULT_BLOCK_PRICE_MINOR;
  const blocks = divCeil(credits, input.blockCredits ?? DEFAULT_BLOCK_CREDITS);
  if (blocks > maxBlocks) throw new BillingRuleError('OVER_CAP', `overage of ${blocks} blocks exceeds the cap of ${maxBlocks} blocks`);
  return safeProduct('blocks × blockPriceMinor', blocks, blockPriceMinor);
}

/**
 * `PAYMENTS_ENABLED` flag: only the exact string 'true' enables payments; anything else (or unset) is off.
 * Config validation (env schema) rejects values other than 'true' / 'false' so a typo cannot hide.
 */
export function paymentsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PAYMENTS_ENABLED === 'true';
}

/**
 * Guard for any path that would move money (purchase, add-on, refund). No checkout exists yet, so these paths
 * must stay unreachable in **every** environment (stricter than "refused in production": there is no checkout to
 * test either): throws whenever `PAYMENTS_ENABLED` is 'true'. Relax this when a checkout lands. Refunds are quoted
 * with `refundQuoteOnly`.
 */
export function assertPaymentsDisabled(env: Record<string, string | undefined> = process.env): void {
  if (paymentsEnabled(env)) throw new BillingRuleError('PAYMENTS_DISABLED', 'PAYMENTS_ENABLED=true is refused: no checkout exists yet');
}
