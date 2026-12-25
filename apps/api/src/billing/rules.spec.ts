import { describe, expect, it } from 'vitest';
import { matchesWhere } from '../entitlements/__fixtures__/where';
import { USER_PLANS, VENDOR_PLANS } from './catalogue';
import {
  annualTermEnd, BillingRuleError, assertPaymentsDisabled, cancellationRefundMinor, currentSubscriptionWhere,
  overageChargeMinor, paymentsEnabled, remainingAnnualMonths, SUBSCRIPTION_GRACE_DAYS, subscriptionIsCurrent,
  perCreditPriceE4, planCreditsAfterSwitch, refundQuoteOnly, spendSplit, type SubscriptionTerm, webUsageOverage,
} from './rules';

describe('annual cancellation quote', () => {
  it('counts only full UTC months and includes a month ending exactly at expiry', () => {
    const cancelled = new Date('2026-06-15T12:30:00Z');
    expect(remainingAnnualMonths(cancelled, new Date('2026-10-15T12:30:00Z'))).toBe(3);
    expect(remainingAnnualMonths(cancelled, new Date('2026-10-01T00:00:00Z'))).toBe(3);
    expect(remainingAnnualMonths(cancelled, new Date('2026-09-30T23:59:59.999Z'))).toBe(2);
    expect(remainingAnnualMonths(cancelled, new Date('2026-07-01T00:00:00Z'))).toBe(0);
    expect(remainingAnnualMonths(cancelled, new Date('2028-01-01T00:00:00Z'))).toBe(11);
  });

  it('clamps a missing leap-day expiry to the last day of February at the UTC start time', () => {
    expect(annualTermEnd(new Date('2028-02-29T16:15:00Z')).toISOString()).toBe('2029-02-28T16:15:00.000Z');
  });

  it('adds the prepaid months and the current credits, rounding the sum once', () => {
    const pro = { priceMinor: 19900, monthlyCredits: 400, period: 'ANNUAL' } as const;
    // 19900 × (4 × 400 + 400) / 4800 = 8291.67; rounding the two parts separately on a rounded unit price gave 8293.
    expect(cancellationRefundMinor({ ...pro, remainingMonths: 4, unusedPlanCredits: 400 })).toBe(8292);
    expect(cancellationRefundMinor({ ...pro, remainingMonths: 11, unusedPlanCredits: 400 })).toBe(19900);
    expect(cancellationRefundMinor({ ...pro, remainingMonths: 3, unusedPlanCredits: 0 })).toBe(4975);
  });
});

describe('perCreditPriceE4 (S6 §4.6)', () => {
  it.each([
    ['Plus', 999, 200, 500],
    ['Pro', 1999, 400, 500],
    ['Studio', 4900, 1500, 327],
  ])('monthly %s %i¢ / %i credits → %i E4', (_name, priceMinor, monthlyCredits, expected) => {
    expect(perCreditPriceE4({ priceMinor, monthlyCredits, period: 'MONTHLY' })).toBe(expected);
  });

  it.each([
    ['Plus', 9900, 200, 413],
    ['Pro', 19900, 400, 415],
    ['Studio', 49000, 1500, 272],
  ])('annual %s %i¢ / (12 × %i) credits → %i E4', (_name, priceMinor, monthlyCredits, expected) => {
    expect(perCreditPriceE4({ priceMinor, monthlyCredits, period: 'ANNUAL' })).toBe(expected);
  });

  it('rounds the exact Plus tie 499.5 E4 ($0.04995) half up to 500', () => {
    // 999 × 100 / 200 = 499.5 exactly. A dollars-based float path (9.99 / 200 = 0.04995) could land just below and round down.
    expect(perCreditPriceE4({ priceMinor: 999, monthlyCredits: 200, period: 'MONTHLY' })).toBe(500);
    expect(perCreditPriceE4({ priceMinor: 997, monthlyCredits: 200, period: 'MONTHLY' })).toBe(499); // 498.5 → 499
    expect(perCreditPriceE4({ priceMinor: 998, monthlyCredits: 200, period: 'MONTHLY' })).toBe(499); // 499.0
  });

  it('works in TL: Pro 999 TL = 99,900 kuruş / 400 → 24,975 E4 (2.4975 TL per credit)', () => {
    expect(perCreditPriceE4({ priceMinor: 99900, monthlyCredits: 400, period: 'MONTHLY' })).toBe(24975);
  });

  it('a free or comped row (price 0) costs 0 per credit', () => {
    expect(perCreditPriceE4({ priceMinor: 0, monthlyCredits: 20, period: 'MONTHLY' })).toBe(0);
  });

  it('rejects invalid inputs', () => {
    expect(() => perCreditPriceE4({ priceMinor: -1, monthlyCredits: 200, period: 'MONTHLY' })).toThrow(BillingRuleError);
    expect(() => perCreditPriceE4({ priceMinor: 9.99, monthlyCredits: 200, period: 'MONTHLY' })).toThrow(BillingRuleError);
    expect(() => perCreditPriceE4({ priceMinor: 999, monthlyCredits: 0, period: 'MONTHLY' })).toThrow(BillingRuleError);
    expect(() => perCreditPriceE4({ priceMinor: 999, monthlyCredits: 1.5, period: 'MONTHLY' })).toThrow(BillingRuleError);
    expect(() => perCreditPriceE4({ priceMinor: 999, monthlyCredits: 200, period: 'WEEKLY' as never })).toThrow(BillingRuleError);
    expect(() => perCreditPriceE4({ priceMinor: Number.MAX_SAFE_INTEGER, monthlyCredits: 1, period: 'MONTHLY' })).toThrow(BillingRuleError);
  });
});

describe('cancellationRefundMinor (S6 §4.6)', () => {
  const pro = { priceMinor: 1999, monthlyCredits: 400, period: 'MONTHLY' } as const;

  it('refunds the model example from the price itself: Pro, 150 of 400 used → 1999 × 250 / 400 → 1,249¢', () => {
    expect(cancellationRefundMinor({ ...pro, unusedPlanCredits: 250 })).toBe(1249);
  });

  it('rounds half up once: Pro 999 TL, 250 unused → 62,437.5 → 62,438 kuruş', () => {
    expect(cancellationRefundMinor({ priceMinor: 99900, monthlyCredits: 400, period: 'MONTHLY', unusedPlanCredits: 250 })).toBe(62438);
  });

  it('refunds nothing when all plan credits are used, and never more than one month of credits', () => {
    expect(cancellationRefundMinor({ ...pro, unusedPlanCredits: 0 })).toBe(0);
    expect(cancellationRefundMinor({ ...pro, unusedPlanCredits: 401 })).toBe(1999);
  });

  it('rejects negative, non-integer and out-of-range inputs', () => {
    for (const bad of [
      { unusedPlanCredits: -1 }, { unusedPlanCredits: 2.5 }, { priceMinor: -500 }, { priceMinor: Number.NaN },
      { remainingMonths: 1 }, { period: 'ANNUAL' as const, remainingMonths: 12 }, { priceMinor: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(() => cancellationRefundMinor({ ...pro, unusedPlanCredits: 10, ...bad })).toThrow(BillingRuleError);
    }
  });

  it('quotes the refund only: no money moves while payments are off', () => {
    expect(refundQuoteOnly({ ...pro, unusedPlanCredits: 250 }))
      .toEqual({ perCreditE4: 500, unusedPlanCredits: 250, refundMinor: 1249, moneyMoves: false });
  });

  // Every paid plan of the catalogue, every unused count and month count: exact against BigInt, never above the price.
  const paid = [...Object.entries(USER_PLANS), ...Object.entries(VENDOR_PLANS).map(([tier, spec]) => [`vendor_${tier}`, spec] as const)]
    .flatMap(([tier, spec]) => {
      const monthlyCredits = 'monthlyCredits' in spec ? spec.monthlyCredits : 0;
      return ([['MONTHLY', spec.monthlyUsdCents], ['ANNUAL', spec.annualUsdCents]] as const).flatMap(([period, priceMinor]) =>
        priceMinor ? [{ code: `${tier} ${period}`, period, priceMinor, monthlyCredits }] : []);
    });

  it.each(paid)('$code: full refund is exactly the price, partial refunds are exact and never above it', (row) => {
    const annual = row.period === 'ANNUAL';
    const maxMonths = annual ? 11 : 0;
    const price = BigInt(row.priceMinor);
    const perMonth = BigInt(Math.max(1, row.monthlyCredits));
    const term = BigInt(annual ? 12 : 1) * perMonth;
    for (let months = 0; months <= maxMonths; months += 1) {
      let previous = 0;
      for (let unused = 0; unused <= row.monthlyCredits; unused += 1) {
        const refund = cancellationRefundMinor({ ...row, unusedPlanCredits: unused, remainingMonths: months });
        const units = BigInt(months) * perMonth + BigInt(unused);
        expect(refund).toBe(Number((2n * price * units + term) / (2n * term)));
        expect(refund).toBeLessThanOrEqual(row.priceMinor);
        expect(refund).toBeGreaterThanOrEqual(previous);
        previous = refund;
      }
    }
    if (row.monthlyCredits > 0) {
      expect(cancellationRefundMinor({ ...row, unusedPlanCredits: row.monthlyCredits, remainingMonths: maxMonths })).toBe(row.priceMinor);
    }
  });

  it('covers both periods of every paid tier', () => {
    expect(paid.map((p) => p.code)).toEqual(expect.arrayContaining(
      ['plus MONTHLY', 'plus ANNUAL', 'pro MONTHLY', 'pro ANNUAL', 'studio MONTHLY', 'studio ANNUAL', 'vendor_pro ANNUAL']));
  });
});

describe('subscription term (which ACTIVE rows still grant their plan)', () => {
  const sub = (over: Partial<SubscriptionTerm> = {}): SubscriptionTerm => ({
    status: 'ACTIVE', startedAt: new Date('2026-01-15T00:00:00Z'), expiresAt: null, plan: { period: 'MONTHLY' }, ...over,
  });
  /** The pure rule, after checking the Prisma filter answers the same. */
  const current = (row: SubscriptionTerm, now: string | Date): boolean => {
    const at = new Date(now);
    const pure = subscriptionIsCurrent(row, at);
    expect(matchesWhere(row, currentSubscriptionWhere(at)), `where ≠ rule at ${at.toISOString()} for ${JSON.stringify(row)}`).toBe(pure);
    return pure;
  };

  it('gives no unpaid grace until the owner decides otherwise', () => {
    expect(SUBSCRIPTION_GRACE_DAYS).toBe(0);
  });

  it('is current before the end instant and expired from it on, compared as UTC instants', () => {
    // Midnight of 1 January in Istanbul is still 31 December in UTC.
    const row = sub({ expiresAt: new Date('2027-01-01T00:00:00+03:00') });
    expect(current(row, '2026-12-31T20:59:59.999Z')).toBe(true);
    expect(current(row, '2026-12-31T21:00:00.000Z')).toBe(false);
    expect(current(row, '2027-01-01T00:00:00+03:00')).toBe(false);
    expect(current(row, '2026-12-31T21:00:00.001Z')).toBe(false);
    // 1 January in Istanbul, but before a UTC end later that day.
    expect(current(sub({ expiresAt: new Date('2026-12-31T23:00:00Z') }), '2027-01-01T01:59:00+03:00')).toBe(true);
  });

  it('needs ACTIVE, and keeps a monthly or period-less row without an expiry open ended', () => {
    for (const status of ['CANCELLED', 'EXPIRED']) expect(current(sub({ status }), '2026-02-01T00:00:00Z')).toBe(false);
    for (const period of ['MONTHLY', 'NONE']) expect(current(sub({ plan: { period } }), '2040-01-01T00:00:00Z')).toBe(true);
  });

  it('ends an annual row without an expiry on its anniversary; a recorded expiry wins', () => {
    const row = sub({ plan: { period: 'ANNUAL' }, startedAt: new Date('2026-03-15T12:00:00Z') });
    expect(current(row, '2027-03-15T11:59:59.999Z')).toBe(true);
    expect(current(row, '2027-03-15T12:00:00Z')).toBe(false);
    expect(current({ ...row, expiresAt: new Date('2027-06-01T00:00:00Z') }, '2027-05-31T23:59:59Z')).toBe(true);
    expect(current({ ...row, expiresAt: new Date('2026-04-01T00:00:00Z') }, '2026-04-01T00:00:00Z')).toBe(false);
  });

  it('filters exactly like the rule around 29 February', () => {
    const instants: Date[] = [];
    for (const year of [2027, 2028, 2029]) {
      for (let at = Date.UTC(year, 1, 27); at <= Date.UTC(year, 2, 2); at += 6 * 3_600_000) instants.push(new Date(at - 1), new Date(at), new Date(at + 1));
    }
    for (const startedAt of instants) {
      for (const now of instants) current(sub({ startedAt, plan: { period: 'ANNUAL' } }), now);
    }
  });
});

describe('planCreditsAfterSwitch (S6 §4.6)', () => {
  it('upgrade grants the new monthly credits minus PLAN credits already used, never a refill', () => {
    expect(planCreditsAfterSwitch({ newMonthlyCredits: 400, planCreditsUsedThisPeriod: 150 })).toBe(250);
  });

  it('downgrade below what was used leaves zero, never negative', () => {
    expect(planCreditsAfterSwitch({ newMonthlyCredits: 20, planCreditsUsedThisPeriod: 150 })).toBe(0);
  });

  it('does not roll unused credits over: the result never exceeds the new monthly credits', () => {
    expect(planCreditsAfterSwitch({ newMonthlyCredits: 200, planCreditsUsedThisPeriod: 0 })).toBe(200);
  });

  it('rejects invalid inputs', () => {
    expect(() => planCreditsAfterSwitch({ newMonthlyCredits: -1, planCreditsUsedThisPeriod: 0 })).toThrow(BillingRuleError);
    expect(() => planCreditsAfterSwitch({ newMonthlyCredits: 200, planCreditsUsedThisPeriod: 0.5 })).toThrow(BillingRuleError);
  });
});

describe('spendSplit (S6 §4.6)', () => {
  it('takes from PLAN first', () => {
    expect(spendSplit({ cost: 4, plan: 10, promo: 5, addon: 5 })).toEqual({ plan: 4, promo: 0, addon: 0 });
  });

  it('spills PLAN → PROMO → ADDON in order', () => {
    expect(spendSplit({ cost: 14, plan: 3, promo: 5, addon: 100 })).toEqual({ plan: 3, promo: 5, addon: 6 });
    expect(spendSplit({ cost: 7, plan: 0, promo: 5, addon: 2 })).toEqual({ plan: 0, promo: 5, addon: 2 });
  });

  it('returns null when the buckets together hold less than the cost', () => {
    expect(spendSplit({ cost: 14, plan: 3, promo: 5, addon: 5 })).toBeNull();
  });

  it('allows a zero cost', () => {
    expect(spendSplit({ cost: 0, plan: 0, promo: 0, addon: 0 })).toEqual({ plan: 0, promo: 0, addon: 0 });
  });

  it('rejects invalid inputs', () => {
    expect(() => spendSplit({ cost: -1, plan: 1, promo: 0, addon: 0 })).toThrow(BillingRuleError);
    expect(() => spendSplit({ cost: 1, plan: 1.5, promo: 0, addon: 0 })).toThrow(BillingRuleError);
    expect(() => spendSplit({ cost: 1, plan: 0, promo: -2, addon: 5 })).toThrow(BillingRuleError);
  });
});

describe('web usage overage (S6 §4.6)', () => {
  it('defaults to a $20 cap → 3 blocks / 300 credits', () => {
    expect(webUsageOverage()).toEqual({ maxBlocks: 3, maxCredits: 300 });
  });

  it('follows a custom cap', () => {
    expect(webUsageOverage({ capMinor: 6000 })).toEqual({ maxBlocks: 10, maxCredits: 1000 });
    expect(webUsageOverage({ capMinor: 0 })).toEqual({ maxBlocks: 0, maxCredits: 0 });
  });

  it('bills whole blocks of 100 credits at $6', () => {
    expect(overageChargeMinor({ creditsBeyondPlan: 0 })).toBe(0);
    expect(overageChargeMinor({ creditsBeyondPlan: 1 })).toBe(600);
    expect(overageChargeMinor({ creditsBeyondPlan: 100 })).toBe(600);
    expect(overageChargeMinor({ creditsBeyondPlan: 101 })).toBe(1200);
    expect(overageChargeMinor({ creditsBeyondPlan: 300 })).toBe(1800);
  });

  it('refuses usage beyond the cap', () => {
    expect(() => overageChargeMinor({ creditsBeyondPlan: 301 })).toThrow(BillingRuleError);
    expect(() => overageChargeMinor({ creditsBeyondPlan: 1, capMinor: 0 })).toThrow(BillingRuleError);
    expect(() => overageChargeMinor({ creditsBeyondPlan: 300, capMinor: 1799 })).toThrow(expect.objectContaining({ code: 'OVER_CAP' }));
  });

  it('cap boundaries: an exact multiple allows the last block, one cent less does not', () => {
    expect(webUsageOverage({ capMinor: 1800 })).toEqual({ maxBlocks: 3, maxCredits: 300 });
    expect(webUsageOverage({ capMinor: 1799 })).toEqual({ maxBlocks: 2, maxCredits: 200 });
  });

  it('rejects invalid inputs', () => {
    expect(() => overageChargeMinor({ creditsBeyondPlan: -1 })).toThrow(BillingRuleError);
    expect(() => overageChargeMinor({ creditsBeyondPlan: 1.5 })).toThrow(BillingRuleError);
    expect(() => webUsageOverage({ blockPriceMinor: 0 })).toThrow(BillingRuleError);
    expect(() => webUsageOverage({ blockCredits: -100 })).toThrow(BillingRuleError);
    expect(() => webUsageOverage({ capMinor: -1 })).toThrow(BillingRuleError);
  });
});

describe('PAYMENTS_ENABLED flag (S6 §4.6)', () => {
  it('is off by default and only the exact string "true" enables it', () => {
    expect(paymentsEnabled({})).toBe(false);
    expect(paymentsEnabled({ PAYMENTS_ENABLED: 'false' })).toBe(false);
    expect(paymentsEnabled({ PAYMENTS_ENABLED: '1' })).toBe(false);
    expect(paymentsEnabled({ PAYMENTS_ENABLED: 'TRUE' })).toBe(false);
    expect(paymentsEnabled({ PAYMENTS_ENABLED: 'true' })).toBe(true);
  });

  it('assertPaymentsDisabled passes while off and refuses when enabled', () => {
    expect(() => assertPaymentsDisabled({})).not.toThrow();
    expect(() => assertPaymentsDisabled({ PAYMENTS_ENABLED: 'true' })).toThrow(expect.objectContaining({ code: 'PAYMENTS_DISABLED' }));
  });
});
