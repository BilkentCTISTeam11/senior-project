import { describe, expect, it } from 'vitest';
import {
  annualRefundMinor, annualTermEnd, BillingRuleError, assertPaymentsDisabled, cancellationRefundMinor,
  overageChargeMinor, paymentsEnabled, remainingAnnualMonths,
  perCreditPriceE4, planCreditsAfterSwitch, refundQuoteOnly, spendSplit, webUsageOverage,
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

  it('adds the once-rounded prepaid months and caps the result at the annual price', () => {
    expect(annualRefundMinor({ priceMinor: 19900, remainingMonths: 4, currentMonthMinor: 1660 })).toBe(8293);
    expect(annualRefundMinor({ priceMinor: 19900, remainingMonths: 11, currentMonthMinor: 1660 })).toBe(19900);
    expect(annualRefundMinor({ priceMinor: 19900, remainingMonths: 3, currentMonthMinor: 0 })).toBe(4975);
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
  it('refunds the model example: Pro, 150 of 400 used → 250 × 500 / 100 = 1,250¢', () => {
    const perCreditE4 = perCreditPriceE4({ priceMinor: 1999, monthlyCredits: 400, period: 'MONTHLY' });
    expect(cancellationRefundMinor({ perCreditE4, unusedPlanCredits: 400 - 150 })).toBe(1250);
  });

  it('refunds in TL with half-up: Pro 999 TL, 250 unused → 250 × 24,975 / 100 = 62,437.5 → 62,438 kuruş', () => {
    const perCreditE4 = perCreditPriceE4({ priceMinor: 99900, monthlyCredits: 400, period: 'MONTHLY' });
    expect(cancellationRefundMinor({ perCreditE4, unusedPlanCredits: 250 })).toBe(62438);
  });

  it('refunds nothing when all plan credits are used', () => {
    expect(cancellationRefundMinor({ perCreditE4: 500, unusedPlanCredits: 0 })).toBe(0);
  });

  it('rejects negative and non-integer inputs', () => {
    expect(() => cancellationRefundMinor({ perCreditE4: 500, unusedPlanCredits: -1 })).toThrow(BillingRuleError);
    expect(() => cancellationRefundMinor({ perCreditE4: 500, unusedPlanCredits: 2.5 })).toThrow(BillingRuleError);
    expect(() => cancellationRefundMinor({ perCreditE4: -500, unusedPlanCredits: 10 })).toThrow(BillingRuleError);
    expect(() => cancellationRefundMinor({ perCreditE4: Number.NaN, unusedPlanCredits: 10 })).toThrow(BillingRuleError);
  });

  it('quotes the refund only: no money moves while payments are off', () => {
    expect(refundQuoteOnly({ perCreditE4: 500, unusedPlanCredits: 250 }))
      .toEqual({ perCreditE4: 500, unusedPlanCredits: 250, refundMinor: 1250, moneyMoves: false });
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
