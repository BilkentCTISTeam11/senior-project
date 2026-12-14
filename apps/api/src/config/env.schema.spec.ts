import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from './app-config.service';
import { AI_BUDGET_MAX_USD, envSchema, unpricedCaptureModelSettings, validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://x@localhost/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};
const MODELS = ['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL', 'AI_CAPTURE_REFINE_MODEL'] as const;
const BUDGETS = ['AI_MONTHLY_BUDGET_USD', 'AI_CAPTURE_MONTHLY_BUDGET_USD', 'AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD', 'AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD', 'PHOTO_MODEL_PRODUCT_BUDGET_USD'] as const;

describe('OC-04 capture settings', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { error.mockRestore(); });

  it('defaults: Haiku precheck, Opus build, judge and refine, capture off (0), builds off (0), 50 USD per vendor (OC-11 slice 2a, rule 33 a; was 20); nothing logged', () => {
    expect(validateEnv(base)).toMatchObject({
      AI_MODEL: 'claude-haiku-5-5', AI_MONTHLY_BUDGET_USD: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 0, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 50, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: 0,
      CAPTURE_REFINE: 'off', CAPTURE_REFINE_TIERS: 'T1', CAPTURE_REFINE_MAX_STEPS: 3, CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES: 8,
      CAPTURE_REFINE_SCAN_CAP_USD: 1, CAPTURE_REFINE_VENDOR_DAILY: 10, CAPTURE_REFINE_MONTHLY_BUDGET_USD: 120,
    });
    expect(error).not.toHaveBeenCalled();
  });
  it('CAPTURE_REFINE_TIERS: T1 or T1,T3 (OC-11 slice 3), nothing else', () => {
    expect(envSchema.safeParse({ ...base, CAPTURE_REFINE_TIERS: 'T1,T3' }).success).toBe(true);
    for (const bad of ['T3', 'T1,T2', 'T1, T3']) expect(envSchema.safeParse({ ...base, CAPTURE_REFINE_TIERS: bad }).success).toBe(false);
    const config = new AppConfigService({ get: (key: string) => (key === 'CAPTURE_REFINE_TIERS' ? 'T1,T3' : undefined) } as never);
    expect(config.captureRefine.tiers).toEqual(['T1', 'T3']);
  });
  it.each(MODELS)('%s: trimmed, and empty or blank means the default', (name) => {
    const fallback = name === 'AI_CAPTURE_PRECHECK_MODEL' ? 'claude-haiku-5-5' : 'claude-opus-5-5';
    for (const value of ['', '   ', undefined]) expect(validateEnv({ ...base, [name]: value })[name]).toBe(fallback);
    expect(validateEnv({ ...base, [name]: '  claude-haiku-5-5 ' })[name]).toBe('claude-haiku-5-5');
    expect(error).not.toHaveBeenCalled();
  });
  it.each(MODELS)('%s: an unpriced or wrong-case model does not stop the start; one error line names the setting, not the value', (name) => {
    for (const bad of ['Claude-Opus-5-5', 'claude-sonnet-5-5', 'claude-haku-typo']) {
      error.mockClear();
      expect(validateEnv({ ...base, [name]: bad })[name]).toBe(bad);
      expect(error).toHaveBeenCalledOnce();
      const line = String(error.mock.calls[0]![0]);
      expect(line).toContain(name); expect(line).not.toContain(bad); expect(line.split('\n')).toHaveLength(1);
      // OC-12 M6: Sonnet is priced but not approved; the line says so and names the setting only.
      expect(line).toMatch(/^Not an approved priced model: /);
    }
  });
  it('lists every unpriced capture model setting by name in one line', () => {
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'x', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'y', AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-5' }))
      .toEqual(['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_JUDGE_MODEL']);
    // OC-12 (owner 2026-11-28): Sonnet 5.5 is priced but not approved, so a capture setting naming it is reported like an unpriced one.
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'claude-sonnet-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-haiku-5-5', AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-5' }))
      .toEqual(['AI_CAPTURE_PRECHECK_MODEL']);
    validateEnv({ ...base, AI_CAPTURE_PRECHECK_MODEL: 'x', AI_CAPTURE_JUDGE_MODEL: 'y' });
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0]![0])).toMatch(/AI_CAPTURE_PRECHECK_MODEL, AI_CAPTURE_JUDGE_MODEL/);
  });
  it('AI_MODEL stays a free string at start (checked at call time only)', () => {
    expect(validateEnv({ ...base, AI_MODEL: 'anything-not-priced' }).AI_MODEL).toBe('anything-not-priced');
  });
  it.each(BUDGETS)('%s: a finite USD amount from 0 to 100 000; an empty value is 0 (fail closed)', (name) => {
    const shape = envSchema.shape[name];
    expect(shape.parse('0')).toBe(0);
    expect(shape.parse('0.5')).toBe(0.5);
    expect(shape.parse(String(AI_BUDGET_MAX_USD))).toBe(100_000);
    expect(shape.parse('')).toBe(0);
    for (const bad of ['-0.01', 'abc', 'Infinity', '1e309', '100000.01', '1e9']) expect(() => shape.parse(bad)).toThrow();
    expect(() => validateEnv({ ...base, [name]: '1e9' })).toThrow(name);
  });
  it('an empty budget value at start: AI_MONTHLY_BUDGET_USD= blocks every call (0), AI_CAPTURE_MONTHLY_BUDGET_USD= turns capture off', () => {
    expect(validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '' })).toMatchObject({ AI_MONTHLY_BUDGET_USD: 0, AI_CAPTURE_MONTHLY_BUDGET_USD: 0 });
    expect(validateEnv({ ...base, AI_CAPTURE_MONTHLY_BUDGET_USD: '', AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: '' }))
      .toMatchObject({ AI_CAPTURE_MONTHLY_BUDGET_USD: 0, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 0 });
  });
  it('D2 (one hard total): refuses to start when the capture ceiling is above the whole-app ceiling, naming both settings', () => {
    expect(validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '200', AI_CAPTURE_MONTHLY_BUDGET_USD: '200' }).AI_CAPTURE_MONTHLY_BUDGET_USD).toBe(200);
    expect(validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '200', AI_CAPTURE_MONTHLY_BUDGET_USD: '180' }).AI_CAPTURE_MONTHLY_BUDGET_USD).toBe(180);
    for (const [app, capture] of [['200', '200.01'], ['20', '180'], ['', '1']]) {
      expect(() => validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: app, AI_CAPTURE_MONTHLY_BUDGET_USD: capture }))
        .toThrow(/AI_CAPTURE_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD/);
    }
  });
  it('exposes the capture settings through their own getter in micro-USD and leaves `ai` as it was', () => {
    const values: Record<string, unknown> = {
      AI_MODEL: 'claude-haiku-5-5', ANTHROPIC_API_KEY: '', AI_BASE_URL: '', AI_MONTHLY_BUDGET_USD: 200, AI_LEASE_TTL_SECONDS: 120, AI_DRAFT_DAILY_LIMIT: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 180, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 0.5, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: 160,
    };
    const facade = new AppConfigService({ get: (name: string) => values[name] } as never);
    expect(facade.aiCapture).toEqual({
      precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', refineModel: 'claude-opus-5-5',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 500_000n, buildMonthlyBudgetMicroUsd: 160_000_000n,
    });
    expect(facade.ai).toEqual({ model: 'claude-haiku-5-5', key: '', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120, draftDailyLimit: 20 });
  });
});

describe('OC-08 08b-2 band limits', () => {
  it('is empty by default (no band), and keeps a well-formed pair', () => {
    expect(validateEnv(base).CAPTURE_JUDGE_BAND_LIMITS).toBe('');
    expect(validateEnv({ ...base, CAPTURE_JUDGE_BAND_LIMITS: '' }).CAPTURE_JUDGE_BAND_LIMITS).toBe('');
    expect(validateEnv({ ...base, CAPTURE_JUDGE_BAND_LIMITS: '45,70' }).CAPTURE_JUDGE_BAND_LIMITS).toBe('45,70');
  });
  it('refuses the start on a malformed value, naming the setting', () => {
    for (const bad of ['70,45', '45', '45;70', '0,70', '45,101', 'low,high', '45,70,90']) {
      expect(() => validateEnv({ ...base, CAPTURE_JUDGE_BAND_LIMITS: bad })).toThrow('CAPTURE_JUDGE_BAND_LIMITS');
    }
  });
});

describe('OC-08c pre-check switch', () => {
  it('is off by default and reads the usual booleans', () => {
    expect(validateEnv(base).CAPTURE_PRECHECK_ENABLED).toBe(false);
    expect(validateEnv({ ...base, CAPTURE_PRECHECK_ENABLED: 'true' }).CAPTURE_PRECHECK_ENABLED).toBe(true);
    expect(validateEnv({ ...base, CAPTURE_PRECHECK_ENABLED: 'false' }).CAPTURE_PRECHECK_ENABLED).toBe(false);
  });
});

describe('OC-08d leave-check switch', () => {
  it('is off by default and reads the usual booleans', () => {
    expect(validateEnv(base).CAPTURE_LEAVE_CHECK_ENABLED).toBe(false);
    expect(validateEnv({ ...base, CAPTURE_LEAVE_CHECK_ENABLED: 'true' }).CAPTURE_LEAVE_CHECK_ENABLED).toBe(true);
    expect(validateEnv({ ...base, CAPTURE_LEAVE_CHECK_ENABLED: 'false' }).CAPTURE_LEAVE_CHECK_ENABLED).toBe(false);
  });
});

describe('OC-12 S7a product-depth-capture route switch', () => {
  it('is off by default and reads the usual booleans', () => {
    expect(validateEnv(base).PRODUCT_DEPTH_CAPTURE_API_ENABLED).toBe(false);
    expect(validateEnv({ ...base, PRODUCT_DEPTH_CAPTURE_API_ENABLED: 'true' }).PRODUCT_DEPTH_CAPTURE_API_ENABLED).toBe(true);
    expect(validateEnv({ ...base, PRODUCT_DEPTH_CAPTURE_API_ENABLED: 'false' }).PRODUCT_DEPTH_CAPTURE_API_ENABLED).toBe(false);
  });
});

describe('OC-19 phone scan switch', () => {
  it('is off by default (production included) and reads the usual booleans', () => {
    expect(validateEnv(base).OBJECT_CAPTURE_SCAN_ENABLED).toBe(false);
    expect(validateEnv({ ...base, OBJECT_CAPTURE_SCAN_ENABLED: 'true' }).OBJECT_CAPTURE_SCAN_ENABLED).toBe(true);
    expect(validateEnv({ ...base, OBJECT_CAPTURE_SCAN_ENABLED: '1' }).OBJECT_CAPTURE_SCAN_ENABLED).toBe(true);
    expect(validateEnv({ ...base, OBJECT_CAPTURE_SCAN_ENABLED: 'false' }).OBJECT_CAPTURE_SCAN_ENABLED).toBe(false);
  });
});

describe('OC-10a part 5: the photo model settings', () => {
  it('everything is off by default: the switch false, the build ceiling 0; the caps are 6 rounds and 6 USD per product', () => {
    expect(validateEnv(base)).toMatchObject({
      PHOTO_MODEL_ENABLED: false, PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: 0, AI_LEASE_TTL_SECONDS: 120,
    });
  });
  it('reads the switch and the caps; a malformed round count refuses the start', () => {
    expect(validateEnv({ ...base, PHOTO_MODEL_ENABLED: 'true', PHOTO_MODEL_MAX_ROUNDS: '3', PHOTO_MODEL_PRODUCT_BUDGET_USD: '4.5' }))
      .toMatchObject({ PHOTO_MODEL_ENABLED: true, PHOTO_MODEL_MAX_ROUNDS: 3, PHOTO_MODEL_PRODUCT_BUDGET_USD: 4.5 });
    for (const bad of ['-1', '1.5', 'six', '101']) expect(() => validateEnv({ ...base, PHOTO_MODEL_MAX_ROUNDS: bad })).toThrow('PHOTO_MODEL_MAX_ROUNDS');
  });
  it('the build ceiling is inside the capture ceiling: the start is refused when it is above it, naming both settings', () => {
    const budgets = { AI_MONTHLY_BUDGET_USD: '200', AI_CAPTURE_MONTHLY_BUDGET_USD: '200' };
    expect(validateEnv({ ...base, ...budgets, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: '160' }).AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD).toBe(160);
    expect(validateEnv({ ...base, ...budgets, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: '200' }).AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD).toBe(200);
    for (const [capture, build] of [['200', '200.01'], ['', '1'], ['10', '160']]) {
      expect(() => validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '200', AI_CAPTURE_MONTHLY_BUDGET_USD: capture, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: build }))
        .toThrow(/AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: must not exceed AI_CAPTURE_MONTHLY_BUDGET_USD/);
    }
  });
  it('review 4: a hand-built config without the build ceiling reads it as 0 (builds off) instead of throwing', () => {
    const values: Record<string, unknown> = {
      AI_CAPTURE_PRECHECK_MODEL: 'p', AI_CAPTURE_BUILD_MODEL: 'b', AI_CAPTURE_JUDGE_MODEL: 'j', AI_CAPTURE_MONTHLY_BUDGET_USD: 10, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 5,
    };
    expect(new AppConfigService({ get: (name: string) => values[name] } as never).aiCapture)
      .toMatchObject({ monthlyBudgetMicroUsd: 10_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n, buildMonthlyBudgetMicroUsd: 0n });
  });
  it('exposes them through `photoModel`, the budget in micro-USD', () => {
    const values: Record<string, unknown> = { PHOTO_MODEL_ENABLED: false, PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6 };
    // OC-17: DETAILED is off and open to nobody unless both of its settings say otherwise.
    expect(new AppConfigService({ get: (name: string) => values[name] } as never).photoModel)
      .toEqual({ enabled: false, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, allowedVendorIds: [], detailedEnabled: false, detailedVendorIds: [], formaSpecPath: null });
    const id = '0198a7c2-1111-7222-8333-444455556666';
    const detailed = { ...values, PHOTO_MODEL_DETAILED_ENABLED: true, PHOTO_MODEL_DETAILED_VENDOR_IDS: ` ${id.toUpperCase()} , ${id}` };
    expect(new AppConfigService({ get: (name: string) => (detailed as Record<string, unknown>)[name] } as never).photoModel).toMatchObject({ detailedEnabled: true, detailedVendorIds: [id] });
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_DETAILED_ENABLED).toBe(false);
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_DETAILED_VENDOR_IDS).toBe('');
    expect(envSchema.safeParse({ ...base, PHOTO_MODEL_DETAILED_VENDOR_IDS: 'not-an-id' }).success).toBe(false);
    // OC-17 part A2: the forma reference's path: absolute, and unset when empty (compose passes an empty string).
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_FORMA_SPEC_PATH).toBeUndefined();
    expect(envSchema.parse({ ...base, PHOTO_MODEL_FORMA_SPEC_PATH: '' }).PHOTO_MODEL_FORMA_SPEC_PATH).toBeUndefined();
    expect(envSchema.parse({ ...base, PHOTO_MODEL_FORMA_SPEC_PATH: '/opt/forma/spec-0.4.6.txt' }).PHOTO_MODEL_FORMA_SPEC_PATH).toBe('/opt/forma/spec-0.4.6.txt');
    expect(envSchema.safeParse({ ...base, PHOTO_MODEL_FORMA_SPEC_PATH: 'relative/spec.txt' }).success).toBe(false);
    expect(new AppConfigService({ get: (name: string) => ({ ...values, PHOTO_MODEL_FORMA_SPEC_PATH: '/opt/forma/spec.txt' } as Record<string, unknown>)[name] } as never).photoModel.formaSpecPath).toBe('/opt/forma/spec.txt');
  });
  it('part 7: the route is open for nobody by default; PHOTO_MODEL_VENDOR_IDS names the vendors, and a value that is not a list of ids refuses the start', () => {
    const [a, b] = ['0192f3a4-5b6c-7d8e-9f01-23456789abcd', '0192f3a4-5b6c-7d8e-9f01-23456789abce'];
    expect(validateEnv(base).PHOTO_MODEL_VENDOR_IDS).toBe('');
    const numbers: Record<string, unknown> = { PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6 };
    expect(new AppConfigService({ get: (name: string) => numbers[name] } as never).photoModel.allowedVendorIds).toEqual([]);
    const listed = validateEnv({ ...base, PHOTO_MODEL_VENDOR_IDS: ` ${a.toUpperCase()}, ${b},${a},, ` }).PHOTO_MODEL_VENDOR_IDS;
    expect(new AppConfigService({ get: (name: string) => (name === 'PHOTO_MODEL_VENDOR_IDS' ? listed : numbers[name]) } as never).photoModel.allowedVendorIds).toEqual([a, b]);
    for (const bad of ['*', 'all', `${a};${b}`, 'my-vendor']) expect(() => validateEnv({ ...base, PHOTO_MODEL_VENDOR_IDS: bad })).toThrow('PHOTO_MODEL_VENDOR_IDS');
  });
});

describe('M9-4 ROOM_MATCH_ENABLED', () => {
  it('is off by default and for the string false, on for true or 1', () => {
    expect(validateEnv(base).ROOM_MATCH_ENABLED).toBe(false);
    expect(validateEnv({ ...base, ROOM_MATCH_ENABLED: 'false' }).ROOM_MATCH_ENABLED).toBe(false);
    expect(validateEnv({ ...base, ROOM_MATCH_ENABLED: 'true' }).ROOM_MATCH_ENABLED).toBe(true);
    expect(validateEnv({ ...base, ROOM_MATCH_ENABLED: '1' }).ROOM_MATCH_ENABLED).toBe(true);
  });
});

describe('M9-4 P1d calibration flags', () => {
  it('default off with empty lists', () => {
    const env = validateEnv(base);
    expect(env.ROOM_MATCH_CALIBRATION_ENABLED).toBe(false);
    expect(env.ROOM_MATCH_CALIBRATION_ADMIN_IDS).toBeUndefined();
    expect(env.ROOM_MATCH_CALIBRATION_USER_IDS).toBeUndefined();
  });
  it('reads the flag and trims the lists', () => {
    const env = validateEnv({ ...base, ROOM_MATCH_CALIBRATION_ENABLED: '1', ROOM_MATCH_CALIBRATION_ADMIN_IDS: ' a ', ROOM_MATCH_CALIBRATION_USER_IDS: '' });
    expect(env.ROOM_MATCH_CALIBRATION_ENABLED).toBe(true);
    expect(env.ROOM_MATCH_CALIBRATION_ADMIN_IDS).toBe('a');
    expect(env.ROOM_MATCH_CALIBRATION_USER_IDS).toBeUndefined();
  });
});

describe('OC-12 "Onaya gönder" test switch (owner 2026-11-26: test stack only; CLO NO-GO for real vendors)', () => {
  const prod = { ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) };
  it('is off by default with an empty allow-list', () => {
    const env = validateEnv(base);
    expect(env.PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED).toBe(false);
    expect(env.PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS).toBe('');
  });
  it('the API refuses to start with it on in production; outside production it may be on', () => {
    expect(() => validateEnv({ ...prod, PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED: 'true' })).toThrow(/PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED/);
    expect(validateEnv({ ...prod, PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED: 'false' }).PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED).toBe(false);
    expect(validateEnv({ ...base, NODE_ENV: 'development', PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED: 'true' }).PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED).toBe(true);
  });
  it('the allow-list takes user UUIDs only', () => {
    expect(() => validateEnv({ ...base, PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS: 'someone@example.test' })).toThrow(/PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS/);
    expect(validateEnv({ ...base, PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS: '7A1E5C3A-2B4F-4E6A-8C9D-0A1B2C3D4E5F' }).PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS).toBe('7A1E5C3A-2B4F-4E6A-8C9D-0A1B2C3D4E5F');
  });
});

describe('OC-12 §20.3 capture AI test switch (test stack only; CLO NO-GO for real vendors)', () => {
  const prod = { ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) };
  it('is off by default and needs no ledger while off', () => {
    const env = validateEnv(base);
    expect(env.PRODUCT_CAPTURE_AI_TEST_ENABLED).toBe(false);
    expect(env.OC12_LEDGER).toBeUndefined();
  });
  it('the API refuses to start with it on in production, even with a ledger', () => {
    expect(() => validateEnv({ ...prod, PRODUCT_CAPTURE_AI_TEST_ENABLED: 'true', OC12_LEDGER: '/srv/oc12/ledger.json' })).toThrow(/PRODUCT_CAPTURE_AI_TEST_ENABLED/);
    expect(validateEnv({ ...prod, PRODUCT_CAPTURE_AI_TEST_ENABLED: 'false' }).PRODUCT_CAPTURE_AI_TEST_ENABLED).toBe(false);
  });
  it('outside production it may be on, with the one experiment ledger only', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', PRODUCT_CAPTURE_AI_TEST_ENABLED: 'true' })).toThrow(/OC12_LEDGER/);
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', PRODUCT_CAPTURE_AI_TEST_ENABLED: 'true', OC12_LEDGER: '  ' })).toThrow(/OC12_LEDGER/);
    const env = validateEnv({ ...base, NODE_ENV: 'development', PRODUCT_CAPTURE_AI_TEST_ENABLED: 'true', OC12_LEDGER: '/srv/oc12/ledger.json' });
    expect(env.PRODUCT_CAPTURE_AI_TEST_ENABLED).toBe(true);
    expect(env.OC12_LEDGER).toBe('/srv/oc12/ledger.json');
  });
});

describe('OC-12 review 5: OC12_LEDGER is the one absolute ledger.json', () => {
  it('refuses a relative path or another file name; takes an absolute ledger.json', () => {
    expect(() => validateEnv({ ...base, OC12_LEDGER: 'oc12-experiments-out/ledger.json' })).toThrow(/OC12_LEDGER/);
    expect(() => validateEnv({ ...base, OC12_LEDGER: '/repo/oc12-experiments-out/other.json' })).toThrow(/OC12_LEDGER/);
    expect(validateEnv({ ...base, OC12_LEDGER: '/repo/oc12-experiments-out/ledger.json' }).OC12_LEDGER).toBe('/repo/oc12-experiments-out/ledger.json');
  });
});
