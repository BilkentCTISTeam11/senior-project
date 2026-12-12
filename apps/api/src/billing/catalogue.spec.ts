import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planDefinitions, type PlanDefinitionSeed } from '../bootstrap/plans';
import {
  ADDON,
  AI_MODES,
  CREDIT_COSTS,
  CREDIT_JOBS,
  DEFAULT_AI_MODE,
  JOB_MODES,
  PAYMENTS_ENABLED_DEFAULT,
  USER_PLANS,
  VENDOR_PLANS,
  VENDOR_SCAN,
} from './catalogue';

describe('credit catalogue (owner table, S6 §3)', () => {
  it('costs every job per mode exactly as the owner table', () => {
    expect(AI_MODES).toEqual(['fast', 'auto', 'balanced', 'strong']);
    expect(CREDIT_JOBS).toEqual(['room_design', 'product_suggestion', 'chat_message', 'realistic_image']);
    const row = (job: (typeof CREDIT_JOBS)[number]) => AI_MODES.map((m) => CREDIT_COSTS[job][m]);
    expect(row('room_design')).toEqual([1, 2, 4, 14]);
    expect(row('product_suggestion')).toEqual([1, 1, 2, 5]);
    expect(row('chat_message')).toEqual([1, 1, 2, 3]);
    expect(row('realistic_image')).toEqual([4, 4, 4, 7]);
  });

  it('defaults to Otomatik; the free plan offers Hızlı and Otomatik, paid plans every mode', () => {
    expect(DEFAULT_AI_MODE).toBe('auto');
    expect(USER_PLANS.free.modes).toEqual(['fast', 'auto']);
    expect(USER_PLANS.free.modes).toContain(DEFAULT_AI_MODE);
    for (const tier of ['plus', 'pro', 'studio'] as const) expect(USER_PLANS[tier].modes).toEqual(AI_MODES);
  });

  it('job modes are what can run today', () => {
    expect(JOB_MODES).toEqual({
      room_design: ['auto'],
      product_suggestion: ['auto'],
      chat_message: ['fast', 'auto', 'balanced', 'strong'],
      realistic_image: [],
    });
  });

  it('plan numbers, add-ons and vendor scan rules', () => {
    const pick = (t: keyof typeof USER_PLANS) => {
      const p = USER_PLANS[t];
      return [p.monthlyTry, p.annualTry, p.monthlyUsdCents, p.annualUsdCents, p.monthlyCredits, p.rooms, p.placementsPerRoom, p.placementsTotal];
    };
    expect(pick('free')).toEqual([null, null, null, null, 20, 3, 10, 30]);
    expect(pick('plus')).toEqual([499, 4990, 999, 9900, 200, 20, 50, 1000]);
    expect(pick('pro')).toEqual([999, 9990, 1999, 19900, 400, 60, 100, 6000]);
    expect(pick('studio')).toEqual([2499, 24990, 4900, 49000, 1500, 200, 200, 40000]);
    // Owner Q4: annual TL = 10 × monthly TL.
    for (const t of ['plus', 'pro', 'studio'] as const) expect(USER_PLANS[t].annualTry).toBe(USER_PLANS[t].monthlyTry! * 10);
    // Hidden cost guard: 30 % of the monthly USD price, rounded to a cent.
    for (const t of ['plus', 'pro', 'studio'] as const)
      expect(USER_PLANS[t].aiMonthlyCostCapCents).toBe(Math.round(USER_PLANS[t].monthlyUsdCents! * 0.3));
    expect(ADDON).toEqual({ blockCredits: 100, blockPriceUsdCents: 600, blockPriceTry: 309, webUsageCapUsdCents: 2000 });
    expect(VENDOR_SCAN).toEqual({ creditsPerProductScan: 10, carryMonths: 3 });
    expect([VENDOR_PLANS.pro.monthlyUsdCents, VENDOR_PLANS.pro.annualUsdCents, VENDOR_PLANS.pro.listings, VENDOR_PLANS.pro.scanCreditsMonthly]).toEqual([4900, 49000, 200, 200]);
    expect([VENDOR_PLANS.business.monthlyUsdCents, VENDOR_PLANS.business.annualUsdCents, VENDOR_PLANS.business.listings, VENDOR_PLANS.business.scanCreditsMonthly]).toEqual([14900, 149000, 1000, 700]);
    expect(PAYMENTS_ENABLED_DEFAULT).toBe(false);
  });
});

/** Splits one SQL tuple body on commas outside single quotes. */
function sqlFields(tuple: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of tuple) {
    if (ch === "'") quoted = !quoted;
    if (ch === ',' && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.map((f) => f.replace(/^'|'$/g, ''));
}

function valuesBlock(sql: string, name: string): string[][] {
  const block = new RegExp(`-- ${name}:begin\\n([\\s\\S]*?)-- ${name}:end`).exec(sql)![1]!;
  return [...block.matchAll(/^\((.*)\)[,;]?$/gm)].map((m) => sqlFields(m[1]!));
}

const str = (v: unknown) => (v === undefined || v === null ? 'NULL' : Array.isArray(v) ? `{${v.join(',')}}` : String(v));

describe('S6 data migration equals the plan catalogue', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261208121000_s6_plans_credits/migration.sql'),
    'utf8',
  );
  const byCode = new Map(planDefinitions().map((p) => [p.code, p]));

  it('END_USER rows', () => {
    const rows = valuesBlock(sql, 's6_user_plans');
    const keys: (keyof PlanDefinitionSeed)[] = [
      'code', 'name', 'period', 'price', 'priceUsdCents', 'monthlyCredits', 'modes', 'roomQuota', 'buildingQuota',
      'designQuota', 'placementQuota', 'placementTotalQuota', 'aiAllowance', 'aiDailyAttempts', 'aiMonthlyCostCapCents',
      'chatTiers', 'chatMonthlyCredits', 'chatDailyMessages', 'isDefault', 'sortOrder',
    ];
    const userCodes = planDefinitions().filter((p) => p.audience === 'END_USER').map((p) => p.code);
    expect(rows.map((r) => r[0])).toEqual(userCodes);
    for (const r of rows) {
      const p = byCode.get(r[0]!)!;
      expect(r).toEqual(keys.map((k) => str(p[k])));
      expect([p.captureEnabled, p.aiEnabled, p.chatEnabled]).toEqual([true, true, true]);
    }
  });

  it('paid VENDOR rows', () => {
    const rows = valuesBlock(sql, 's6_vendor_plans');
    const update = readFileSync(
      join(__dirname, '../../prisma/migrations/20261209120000_s6_vendor_try_prices/migration.sql'),
      'utf8',
    );
    const prices = valuesBlock(update, 'vendor_try');
    expect(prices).toEqual([
      ['vendor_pro_monthly', '2499'], ['vendor_pro_annual', '24990'],
      ['vendor_business_monthly', '7599'], ['vendor_business_annual', '75990'],
    ]);
    const keys: (keyof PlanDefinitionSeed)[] = [
      'code', 'name', 'period', 'price', 'priceUsdCents', 'listingQuota', 'scanCreditsMonthly', 'modelQuota',
      'aiAllowance', 'visualSearchQuota', 'sortOrder',
    ];
    expect(rows.map((r) => r[0])).toEqual([
      'vendor_pro_monthly', 'vendor_pro_annual', 'vendor_business_monthly', 'vendor_business_annual',
    ]);
    for (const r of rows) {
      const p = byCode.get(r[0]!)!;
      const [code, , , originalPrice] = r;
      expect(originalPrice).toBe('0');
      expect(prices.find(([key]) => key === code)?.[1]).toBe(str(p.price));
      expect(r.filter((_, i) => i !== keys.indexOf('price')))
        .toEqual(keys.filter((k) => k !== 'price').map((k) => str(p[k])));
      expect([p.aiEnabled, p.isDefault, p.isPublic ?? true]).toEqual([true, false, true]);
    }
  });

  it('CHECK constraints list the catalogue jobs and modes', () => {
    const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
    expect(sql).toContain(`CHECK ("job" IN (${list(CREDIT_JOBS)}))`);
    expect(sql).toContain(`CHECK ("mode" IN (${list(AI_MODES)}))`);
  });
});

describe('PRO-V1-1 pro_tools data migration equals the plan catalogue', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261212120000_pro_v1_1_professional_profile/migration.sql'),
    'utf8',
  );

  it('flags exactly the END_USER plans whose catalogue tier has Pro tools', () => {
    const block = /-- pro_tools_codes:begin\n([\s\S]*?)-- pro_tools_codes:end/.exec(sql)![1]!;
    const codes = [...block.matchAll(/'(user_[a-z_]+)'/g)].map((m) => m[1]).sort();
    const expected = planDefinitions()
      .filter((p) => p.audience === 'END_USER' && p.proTools)
      .map((p) => p.code)
      .sort();
    expect(codes).toEqual(expected);
    expect(expected).toEqual(['user_pro_annual', 'user_pro_monthly', 'user_studio_annual', 'user_studio_monthly']);
  });

  it('Pro tools are a plan feature only: free and Plus have none, vendor plans never set it', () => {
    expect(USER_PLANS.free.proTools).toBe(false);
    expect(USER_PLANS.plus.proTools).toBe(false);
    expect(planDefinitions().filter((p) => p.audience === 'VENDOR').every((p) => !p.proTools)).toBe(true);
  });
});
