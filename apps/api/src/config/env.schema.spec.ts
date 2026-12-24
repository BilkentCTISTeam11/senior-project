import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seatingGeneratorEnabled, seatingGroupsEnabled } from '../ai/propose/seating-group';
import { targetedMoveEnabled } from '../ai/propose/targeted-move';
import { actionPlanMode } from '../ai/propose/plan-proposal';
import { toolRecoveryEnabled } from '../ai/propose/semantic-contract';
import { targetedExecutorMode } from '../ai/propose/targeted-executor';
import { AppConfigService, defaultSolverWorkers } from './app-config.service';
import { AI_BUDGET_MAX_USD, envSchema, strictModeFlag, unpricedCaptureModelSettings, photoModelListAllows, photoModelVendorIdsOf, validateEnv } from './env.schema';

const BASE = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};

describe('S8 commerce flag', () => {
  it('defaults off and accepts only the documented values', () => {
    expect(validateEnv(BASE).COMMERCE_ENABLED).toBe('off');
    expect(validateEnv({ ...BASE, COMMERCE_ENABLED: 'on' }).COMMERCE_ENABLED).toBe('on');
    expect(envSchema.safeParse({ ...BASE, COMMERCE_ENABLED: 'true' }).success).toBe(false);
  });

  it('rejects enabling commerce in production while S8 is in development', () => {
    const result = envSchema.safeParse({ ...BASE, NODE_ENV: 'production', COMMERCE_ENABLED: 'on' });
    expect(result.error?.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['COMMERCE_ENABLED'] })]));
  });

  it('disables delivery auto-confirmation by default and accepts only nonnegative integer hours', () => {
    expect(validateEnv(BASE).COMMERCE_AUTO_CONFIRM_HOURS).toBe(0);
    expect(validateEnv({ ...BASE, COMMERCE_AUTO_CONFIRM_HOURS: '336' }).COMMERCE_AUTO_CONFIRM_HOURS).toBe(336);
    expect(validateEnv(BASE).COMMERCE_SHIPMENT_TIMEOUT_HOURS).toBe(0);
    expect(validateEnv({ ...BASE, COMMERCE_SHIPMENT_TIMEOUT_HOURS: '72' }).COMMERCE_SHIPMENT_TIMEOUT_HOURS).toBe(72);
    for (const value of ['-1', '0.5', '1e2', 'on', '', true, '2147483648']) {
      expect(envSchema.safeParse({ ...BASE, COMMERCE_AUTO_CONFIRM_HOURS: value }).success).toBe(false);
      expect(envSchema.safeParse({ ...BASE, COMMERCE_SHIPMENT_TIMEOUT_HOURS: value }).success).toBe(false);
    }
  });

  it('validates the new-buyer window and cumulative kuruş limit as a pair', () => {
    expect(validateEnv(BASE)).toMatchObject({ COMMERCE_NEW_BUYER_AGE_HOURS: 0, COMMERCE_NEW_BUYER_LIMIT_MINOR: '0' });
    const enabled = { ...BASE, COMMERCE_NEW_BUYER_AGE_HOURS: '72', COMMERCE_NEW_BUYER_LIMIT_MINOR: '9223372036854775807' };
    expect(envSchema.safeParse(enabled).success).toBe(true);
    for (const value of ['', '00', '0', '-1', '900e3', '1.2', ' 1', true, '9223372036854775808']) {
      expect(envSchema.safeParse({ ...enabled, COMMERCE_NEW_BUYER_LIMIT_MINOR: value }).success).toBe(false);
    }
    expect(envSchema.safeParse({ ...enabled, COMMERCE_NEW_BUYER_AGE_HOURS: '0' }).success).toBe(false);
  });
});

describe('S8 iyzico sandbox', () => {
  const sandbox = {
    ...BASE, IYZICO_SANDBOX_ENABLED: 'on', IYZICO_SANDBOX_ACCOUNT_ID: 'fixture-account',
    IYZICO_SANDBOX_API_KEY: 'fixture-key', IYZICO_SANDBOX_SECRET_KEY: 'fixture-secret',
    IYZICO_SANDBOX_CALLBACK_ORIGIN: 'https://s8.example.test', IYZICO_SANDBOX_PAYLOAD_KEY: Buffer.alloc(32).toString('base64url'),
  };

  it('requires fresh authentication and a separate web host for sandbox enrollment', () => {
    expect(envSchema.safeParse(sandbox).error?.issues).toContainEqual(expect.objectContaining({ path: ['STEP_UP'] }));
    expect(envSchema.safeParse({ ...sandbox, STEP_UP: 'enforce' }).success).toBe(true);
    for (const web of ['https://renoda.app', 'https://partner.renoda.app.', 'http://s8.example.test']) {
      expect(envSchema.safeParse({ ...sandbox, STEP_UP: 'enforce', WEB_PUBLIC_URL: web }).error?.issues)
        .toContainEqual(expect.objectContaining({ path: ['WEB_PUBLIC_URL'] }));
    }
  });

  it('refuses checkout readiness while compensation and sandbox verification are pending', () => {
    expect(envSchema.safeParse({ ...sandbox, STEP_UP: 'enforce', IYZICO_SANDBOX_CHECKOUT_READY: 'on' }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ['IYZICO_SANDBOX_CHECKOUT_READY'] }));
  });

  it('defaults sandbox payout approval off and rejects ambiguous setting values', () => {
    expect(validateEnv(BASE).IYZICO_SANDBOX_PAYOUT_ENABLED).toBe('off');
    expect(envSchema.safeParse({ ...BASE, IYZICO_SANDBOX_PAYOUT_ENABLED: 'true' }).success).toBe(false);
    expect(validateEnv(BASE).IYZICO_SANDBOX_CLAIM_REFUNDS_ENABLED).toBe('off');
    expect(envSchema.safeParse({ ...BASE, IYZICO_SANDBOX_CLAIM_REFUNDS_ENABLED: 'true' }).success).toBe(false);
  });
});

describe('AI-29 flags survive env validation', () => {
  it('keeps AI_SEATING_GROUPS / AI_SEATING_GENERATOR so @nestjs/config copies them into process.env (a .env value reaches the readers)', () => {
    const env = validateEnv({ ...BASE, AI_SEATING_GROUPS: '1', AI_SEATING_GENERATOR: '0' });
    expect(env.AI_SEATING_GROUPS).toBe('1');
    expect(env.AI_SEATING_GENERATOR).toBe('0');
    // what the readers see once the validated config is assigned to process.env
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(true);
    expect(seatingGeneratorEnabled({ AI_SEATING_GENERATOR: env.AI_SEATING_GENERATOR })).toBe(false);
    expect(validateEnv({ ...BASE, AI_SEATING_GROUPS: 'on' }).AI_SEATING_GROUPS).toBe('on');
  });
  it('leaves them absent (flag off) when .env does not set them', () => {
    const env = validateEnv({ ...BASE });
    expect('AI_SEATING_GROUPS' in env).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(false);
  });
});

describe('AI-31 flags', () => {
  it('AI_DESIGN_RULES defaults to off and accepts off|shadow|active only', () => {
    expect(validateEnv({ ...BASE }).AI_DESIGN_RULES).toBe('off');
    for (const mode of ['off', 'shadow', 'active'] as const) expect(validateEnv({ ...BASE, AI_DESIGN_RULES: mode }).AI_DESIGN_RULES).toBe(mode);
    expect(() => validateEnv({ ...BASE, AI_DESIGN_RULES: 'on' })).toThrow();
    // An empty or differently cased value must not stop the API from booting (same tolerance as the runtime parser).
    expect(validateEnv({ ...BASE, AI_DESIGN_RULES: '' }).AI_DESIGN_RULES).toBe('off');
    expect(validateEnv({ ...BASE, AI_DESIGN_RULES: ' Shadow ' }).AI_DESIGN_RULES).toBe('shadow');
  });
  it('AI_DESIGN_RULES_OVERRIDES is an optional plain string that survives validation', () => {
    expect('AI_DESIGN_RULES_OVERRIDES' in validateEnv({ ...BASE })).toBe(false);
    expect(validateEnv({ ...BASE, AI_DESIGN_RULES_OVERRIDES: 'dining.servingPath:active' }).AI_DESIGN_RULES_OVERRIDES).toBe('dining.servingPath:active');
  });
});

describe('AI-30 flags', () => {
  it('AI_TARGETED_MOVE survives env validation (same plain-string style as AI_SEATING_GROUPS), default ON (kill switch 0/false/off), independent of the seating flag', () => {
    expect('AI_TARGETED_MOVE' in validateEnv({ ...BASE })).toBe(false);
    // owner decision 2026-12-09: unset = ON; 0 / false / off is the kill switch
    expect(targetedMoveEnabled({ AI_TARGETED_MOVE: validateEnv({ ...BASE }).AI_TARGETED_MOVE })).toBe(true);
    for (const off of ['0', 'false', 'off', ' OFF ']) expect(targetedMoveEnabled({ AI_TARGETED_MOVE: off }), off).toBe(false);
    const env = validateEnv({ ...BASE, AI_TARGETED_MOVE: '1' });
    expect(env.AI_TARGETED_MOVE).toBe('1');
    expect(targetedMoveEnabled({ AI_TARGETED_MOVE: env.AI_TARGETED_MOVE })).toBe(true);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(false);
    expect(validateEnv({ ...BASE, AI_TARGETED_MOVE: 'on' }).AI_TARGETED_MOVE).toBe('on');
  });
  it('AI_CHAT_ENABLED defaults to false (chat ships off); an explicit true/1 turns it on', () => {
    expect(validateEnv({ ...BASE }).AI_CHAT_ENABLED).toBe(false);
    expect(validateEnv({ ...BASE, AI_CHAT_ENABLED: 'true' }).AI_CHAT_ENABLED).toBe(true);
    expect(validateEnv({ ...BASE, AI_CHAT_ENABLED: '1' }).AI_CHAT_ENABLED).toBe(true);
  });
});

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
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-6', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-6',
      AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-6',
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
    const fallback = name === 'AI_CAPTURE_PRECHECK_MODEL' ? 'claude-haiku-5-5' : 'claude-opus-5-6';
    for (const value of ['', '   ', undefined]) expect(validateEnv({ ...base, [name]: value })[name]).toBe(fallback);
    expect(validateEnv({ ...base, [name]: '  claude-haiku-5-5 ' })[name]).toBe('claude-haiku-5-5');
    expect(error).not.toHaveBeenCalled();
  });
  it.each(MODELS)('%s: an unpriced or wrong-case model does not stop the start; one error line names the setting, not the value', (name) => {
    // claude-sonnet-5-5 is priced since the AI chat merge, so an unpriced model name from another family stands in for it.
    for (const bad of ['Claude-Opus-5-5', 'claude-sonnet-4-0', 'claude-haku-typo']) {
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
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'x', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-6', AI_CAPTURE_JUDGE_MODEL: 'y', AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-6' }))
      .toEqual(['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_JUDGE_MODEL']);
    // OC-12 (owner 2026-11-28): Sonnet 5.5 is priced but not approved, so a capture setting naming it is reported like an unpriced one.
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'claude-sonnet-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-6', AI_CAPTURE_JUDGE_MODEL: 'claude-haiku-5-5', AI_CAPTURE_REFINE_MODEL: 'claude-opus-5-6' }))
      .toEqual(['AI_CAPTURE_PRECHECK_MODEL']);
    // OC-31: a setting left on 5.5 is named at start, and its calls fail.
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5', AI_CAPTURE_REFINE_MODEL: 'claude-sonnet-5-6' }))
      .toEqual(['AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL', 'AI_CAPTURE_REFINE_MODEL']);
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
  it('AI-30 AI_CHAT_MONTHLY_BUDGET_USD: unset or empty = no chat ceiling, 0 pauses chat, never above the whole-app ceiling', () => {
    for (const value of [undefined, '', '  ']) expect(validateEnv({ ...base, AI_CHAT_MONTHLY_BUDGET_USD: value }).AI_CHAT_MONTHLY_BUDGET_USD).toBeUndefined();
    expect(validateEnv({ ...base, AI_CHAT_MONTHLY_BUDGET_USD: '0' }).AI_CHAT_MONTHLY_BUDGET_USD).toBe(0);
    expect(validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '100', AI_CHAT_MONTHLY_BUDGET_USD: '100' }).AI_CHAT_MONTHLY_BUDGET_USD).toBe(100);
    for (const bad of ['-1', 'abc', 'Infinity', '100000.01']) expect(() => validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '100', AI_CHAT_MONTHLY_BUDGET_USD: bad })).toThrow('AI_CHAT_MONTHLY_BUDGET_USD');
    expect(() => validateEnv({ ...base, AI_MONTHLY_BUDGET_USD: '100', AI_CHAT_MONTHLY_BUDGET_USD: '100.01' }))
      .toThrow(/AI_CHAT_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD/);
  });
  it('exposes the capture settings through their own getter in micro-USD and leaves `ai` as it was', () => {
    const values: Record<string, unknown> = {
      AI_MODEL: 'claude-haiku-5-5', ANTHROPIC_API_KEY: '', AI_BASE_URL: '', AI_MONTHLY_BUDGET_USD: 200, AI_LEASE_TTL_SECONDS: 120, AI_DRAFT_DAILY_LIMIT: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-6', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-6',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 180, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 0.5, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: 160,
    };
    const facade = new AppConfigService({ get: (name: string) => values[name] } as never);
    expect(facade.aiCapture).toEqual({
      precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-6', judgeModel: 'claude-opus-5-6', refineModel: 'claude-opus-5-6',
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
      PHOTO_MODEL_ENABLED: false, PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: 10, AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: 0, AI_LEASE_TTL_SECONDS: 120,
    });
  });
  it('reads the switch and the caps; a malformed round count refuses the start', () => {
    expect(validateEnv({ ...base, PHOTO_MODEL_ENABLED: 'true', PHOTO_MODEL_MAX_ROUNDS: '3', PHOTO_MODEL_PRODUCT_BUDGET_USD: '4.5' }))
      .toMatchObject({ PHOTO_MODEL_ENABLED: true, PHOTO_MODEL_MAX_ROUNDS: 3, PHOTO_MODEL_PRODUCT_BUDGET_USD: 4.5 });
    // OC-36: an empty line is the default, only a written 0 is no daily ceiling.
    expect(validateEnv({ ...base, PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: '' })).toMatchObject({ PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: 10 });
    expect(validateEnv({ ...base, PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: '0' })).toMatchObject({ PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: 0 });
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
      .toEqual({ enabled: false, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, vendorDailyBudgetMicroUsd: 10_000_000n, allowedVendorIds: [], detailedEnabled: false, detailedVendorIds: [], formaSpecPath: null, testStackReasons: false, vendorMail: false, finishVersion: 'f1', complexLongCalls: false, costMode: 'standard', detailedPromptVersion: 'sc-4f', marksGate: false, detailedRoundsPerVendor: 0, libraryVersion: 'v1' });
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
  it('OC-27 step 1: the finish version is f1 and the COMPLEX long calls are off unless set; any other version refuses the start', () => {
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_FINISH_VERSION).toBe('f1');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_FINISH_VERSION: 'f2' }).PHOTO_MODEL_FINISH_VERSION).toBe('f2');
    // OC-27 §5.0i: f3 (f2 with the content guard) is a value; OC-30 step 1: so is f4 (f3 with the library); f5 is not.
    expect(envSchema.parse({ ...base, PHOTO_MODEL_FINISH_VERSION: 'f3' }).PHOTO_MODEL_FINISH_VERSION).toBe('f3');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_FINISH_VERSION: 'f4' }).PHOTO_MODEL_FINISH_VERSION).toBe('f4');
    expect(envSchema.safeParse({ ...base, PHOTO_MODEL_FINISH_VERSION: 'f5' }).success).toBe(false);
    expect(new AppConfigService({ get: (name: string) => ({ PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, PHOTO_MODEL_FINISH_VERSION: 'f4' } as Record<string, unknown>)[name] } as never).photoModel.finishVersion).toBe('f4');
    expect(new AppConfigService({ get: (name: string) => ({ PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, PHOTO_MODEL_FINISH_VERSION: 'f3' } as Record<string, unknown>)[name] } as never).photoModel.finishVersion).toBe('f3');
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_COMPLEX_LONG_CALLS).toBe(false);
    expect(envSchema.parse({ ...base, PHOTO_MODEL_COMPLEX_LONG_CALLS: 'true' }).PHOTO_MODEL_COMPLEX_LONG_CALLS).toBe(true);
    const on: Record<string, unknown> = { PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, PHOTO_MODEL_FINISH_VERSION: 'f2', PHOTO_MODEL_COMPLEX_LONG_CALLS: true };
    expect(new AppConfigService({ get: (name: string) => on[name] } as never).photoModel).toMatchObject({ finishVersion: 'f2', complexLongCalls: true, costMode: 'standard' });
    // OC-29 D and E: the cost mode is `standard` unless set to `lean`; any other value refuses the start.
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_COST_MODE).toBe('standard');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_COST_MODE: 'lean' }).PHOTO_MODEL_COST_MODE).toBe('lean');
    expect(envSchema.safeParse({ ...base, PHOTO_MODEL_COST_MODE: 'cheap' }).success).toBe(false);
    expect(new AppConfigService({ get: (name: string) => ({ ...on, PHOTO_MODEL_COST_MODE: 'lean' })[name] } as never).photoModel).toMatchObject({ costMode: 'lean' });
  });
  it('OC-27 §4.2a: new DETAILED runs enrol with sc-4f (OC-31) unless another version is set; an unknown one refuses the start', () => {
    expect(envSchema.parse({ ...base }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4f');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4a' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4a');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4b' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4b');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4c');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4d' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4d');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4e' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4e');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-4f');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5a' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-5a');
    expect(envSchema.parse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5b' }).PHOTO_MODEL_DETAILED_PROMPT_VERSION).toBe('sc-5b');
    for (const value of ['sc-2', 'sc-4', 'sc-4g', 'pm-4']) expect(envSchema.safeParse({ ...base, PHOTO_MODEL_DETAILED_PROMPT_VERSION: value }).success).toBe(false);
    const numbers: Record<string, unknown> = { PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6 };
    expect(new AppConfigService({ get: (name: string) => numbers[name] } as never).photoModel.detailedPromptVersion).toBe('sc-4f');
    expect(new AppConfigService({ get: (name: string) => ({ ...numbers, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4a' } as Record<string, unknown>)[name] } as never).photoModel.detailedPromptVersion).toBe('sc-4f');
    // OC-27 step 2: OC-31: a version that prunes is never what a new run gets.
    expect(new AppConfigService({ get: (name: string) => ({ ...numbers, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4b' } as Record<string, unknown>)[name] } as never).photoModel.detailedPromptVersion).toBe('sc-4f');
    // OC-27 §5.0c: sc-4c likewise.
    expect(new AppConfigService({ get: (name: string) => ({ ...numbers, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c' } as Record<string, unknown>)[name] } as never).photoModel.detailedPromptVersion).toBe('sc-4c');
    // OC-30 step 5: sc-5b likewise.
    expect(new AppConfigService({ get: (name: string) => ({ ...numbers, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5b' } as Record<string, unknown>)[name] } as never).photoModel.detailedPromptVersion).toBe('sc-5b');
    // OC-27 §5.0g: sc-4d likewise.
    expect(new AppConfigService({ get: (name: string) => ({ ...numbers, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4d' } as Record<string, unknown>)[name] } as never).photoModel.detailedPromptVersion).toBe('sc-4d');
  });
  it('part 7: the route is open for nobody by default; PHOTO_MODEL_VENDOR_IDS names the vendors, and a value that is not a list of ids refuses the start', () => {
    const [a, b] = ['0192f3a4-5b6c-7d8e-9f01-23456789abcd', '0192f3a4-5b6c-7d8e-9f01-23456789abce'];
    expect(validateEnv(base).PHOTO_MODEL_VENDOR_IDS).toBe('');
    const numbers: Record<string, unknown> = { PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6 };
    expect(new AppConfigService({ get: (name: string) => numbers[name] } as never).photoModel.allowedVendorIds).toEqual([]);
    const listed = validateEnv({ ...base, PHOTO_MODEL_VENDOR_IDS: ` ${a.toUpperCase()}, ${b},${a},, ` }).PHOTO_MODEL_VENDOR_IDS;
    expect(new AppConfigService({ get: (name: string) => (name === 'PHOTO_MODEL_VENDOR_IDS' ? listed : numbers[name]) } as never).photoModel.allowedVendorIds).toEqual([a, b]);
    for (const bad of ['*', `all,${a}`, `${a},all`, 'all,all', 'everyone', `${a};${b}`, 'my-vendor']) expect(() => validateEnv({ ...base, PHOTO_MODEL_VENDOR_IDS: bad })).toThrow('PHOTO_MODEL_VENDOR_IDS');
  });
  it('OC-36: the single word all opens a list to every vendor; an empty list opens it to nobody', () => {
    const list = photoModelVendorIdsOf(validateEnv({ ...base, PHOTO_MODEL_VENDOR_IDS: ' ALL ', PHOTO_MODEL_DETAILED_VENDOR_IDS: 'all' }).PHOTO_MODEL_VENDOR_IDS)!;
    expect(photoModelListAllows(list, '0192f3a4-5b6c-7d8e-9f01-23456789abcd')).toBe(true);
    expect(photoModelListAllows(photoModelVendorIdsOf('')!, '0192f3a4-5b6c-7d8e-9f01-23456789abcd')).toBe(false);
    expect(photoModelListAllows(['0192f3a4-5b6c-7d8e-9f01-23456789abcd'], 'all')).toBe(false);
  });
  it('OC-36: production takes sc-5g, only with f4; sc-5b and sc-5f stay refused', () => {
    const live = { ...base, NODE_ENV: 'production', PHOTO_MODEL_DETAILED_ENABLED: 'true' };
    const refusals = (extra: Record<string, string>): string => { try { validateEnv({ ...live, ...extra }); return ''; } catch (error) { return (error as Error).message; } };
    expect(refusals({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5g', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toContain('PHOTO_MODEL');
    expect(refusals({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5g', PHOTO_MODEL_FINISH_VERSION: 'f3' })).toContain('needs PHOTO_MODEL_FINISH_VERSION=f4');
    // OC-40: sc-5g with the photos' views named takes the same pairing.
    expect(refusals({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5h', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toContain('PHOTO_MODEL');
    expect(refusals({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5h', PHOTO_MODEL_FINISH_VERSION: 'f3' })).toContain('needs PHOTO_MODEL_FINISH_VERSION=f4');
    for (const version of ['sc-5b', 'sc-5f']) expect(refusals({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: version, PHOTO_MODEL_FINISH_VERSION: 'f4' })).toContain(`${version} is not released`);
  });
});

describe('AI solver pool settings', () => {
  it('AI_SOLVER_WORKERS: unset or empty keeps the CPU-based default (undefined here), 0 = inline, at most 16; AI_SOLVER_TIMEOUT_MS defaults to 15000', () => {
    expect(validateEnv(base).AI_SOLVER_WORKERS).toBeUndefined();
    expect(validateEnv(base).AI_SOLVER_TIMEOUT_MS).toBe(15_000);
    for (const value of ['', '  ']) expect(validateEnv({ ...base, AI_SOLVER_WORKERS: value }).AI_SOLVER_WORKERS).toBeUndefined();
    expect(validateEnv({ ...base, AI_SOLVER_WORKERS: '0' }).AI_SOLVER_WORKERS).toBe(0);
    expect(validateEnv({ ...base, AI_SOLVER_WORKERS: '3', AI_SOLVER_TIMEOUT_MS: '20000' })).toMatchObject({ AI_SOLVER_WORKERS: 3, AI_SOLVER_TIMEOUT_MS: 20_000 });
    for (const bad of ['-1', '17', '1.5', 'abc']) expect(() => validateEnv({ ...base, AI_SOLVER_WORKERS: bad })).toThrow('AI_SOLVER_WORKERS');
    for (const bad of ['0', '999', '200000', 'abc']) expect(() => validateEnv({ ...base, AI_SOLVER_TIMEOUT_MS: bad })).toThrow('AI_SOLVER_TIMEOUT_MS');
  });
  it('the façade defaults to max(1, min(2, CPUs - 1)) workers and passes an explicit value (0 included) through', () => {
    expect([1, 2, 3, 4, 8, 64].map((cpus) => defaultSolverWorkers(cpus))).toEqual([1, 1, 2, 2, 2, 2]);
    const facade = (values: Record<string, unknown>) => new AppConfigService({ get: (name: string) => values[name] } as never);
    expect(facade({ AI_SOLVER_TIMEOUT_MS: 15_000 }).aiSolver).toEqual({ workers: defaultSolverWorkers(), timeoutMs: 15_000 });
    expect(facade({ AI_SOLVER_WORKERS: 0, AI_SOLVER_TIMEOUT_MS: 9_000 }).aiSolver).toEqual({ workers: 0, timeoutMs: 9_000 });
    expect(facade({ AI_SOLVER_WORKERS: 3, AI_SOLVER_TIMEOUT_MS: 15_000 }).aiSolver.workers).toBe(3);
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

describe('AI-33 Phase 2 flag', () => {
  it('AI_RELATION_GRAPH defaults to off and accepts off|shadow only (active is reserved for Phase 3)', () => {
    expect(validateEnv({ ...BASE }).AI_RELATION_GRAPH).toBe('off');
    for (const mode of ['off', 'shadow'] as const) expect(validateEnv({ ...BASE, AI_RELATION_GRAPH: mode }).AI_RELATION_GRAPH).toBe(mode);
    expect(() => validateEnv({ ...BASE, AI_RELATION_GRAPH: 'active' })).toThrow();
    expect(validateEnv({ ...BASE, AI_RELATION_GRAPH: '' }).AI_RELATION_GRAPH).toBe('off');
    expect(validateEnv({ ...BASE, AI_RELATION_GRAPH: ' Shadow ' }).AI_RELATION_GRAPH).toBe('shadow');
  });
  it('Phase 3 decision 5: an invalid AI_RELATION_GRAPH fails startup with a clear message (never silently off)', () => {
    expect(() => validateEnv({ ...BASE, AI_RELATION_GRAPH: 'active' })).toThrow("AI_RELATION_GRAPH must be one of off|shadow (got 'active')");
    expect(() => validateEnv({ ...BASE, AI_RELATION_GRAPH: ' ON ' })).toThrow("AI_RELATION_GRAPH must be one of off|shadow (got 'on')");
    expect(() => validateEnv({ ...BASE, AI_RELATION_GRAPH: 'true' })).toThrow(/Invalid environment configuration:\n {2}AI_RELATION_GRAPH: AI_RELATION_GRAPH must be one of off\|shadow/);
  });
  it('strictModeFlag: the reusable strict flag (for AI_GLOBAL_LAYOUT_SCORE too): default, normalisation, message', () => {
    const flag = strictModeFlag('AI_GLOBAL_LAYOUT_SCORE', ['off', 'shadow'], 'off');
    expect(flag.parse(undefined)).toBe('off');
    expect(flag.parse('  ')).toBe('off');
    expect(flag.parse('SHADOW')).toBe('shadow');
    const bad = flag.safeParse('active');
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toBe("AI_GLOBAL_LAYOUT_SCORE must be one of off|shadow (got 'active')");
  });
  it('AI_GLOBAL_LAYOUT_SCORE (Phase 3): defaults to off, accepts off|shadow|experimental, rejects anything else with a clear message', () => {
    expect(validateEnv({ ...BASE }).AI_GLOBAL_LAYOUT_SCORE).toBe('off');
    for (const mode of ['off', 'shadow', 'experimental'] as const) expect(validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: mode }).AI_GLOBAL_LAYOUT_SCORE).toBe(mode);
    expect(validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: '' }).AI_GLOBAL_LAYOUT_SCORE).toBe('off');
    expect(validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: ' Experimental ' }).AI_GLOBAL_LAYOUT_SCORE).toBe('experimental');
    expect(() => validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: 'active' })).toThrow("AI_GLOBAL_LAYOUT_SCORE must be one of off|shadow|experimental (got 'active')");
    expect(() => validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: 'foo' })).toThrow("AI_GLOBAL_LAYOUT_SCORE must be one of off|shadow|experimental (got 'foo')");
    expect(() => validateEnv({ ...BASE, AI_GLOBAL_LAYOUT_SCORE: 'on' })).toThrow(/AI_GLOBAL_LAYOUT_SCORE: AI_GLOBAL_LAYOUT_SCORE must be one of/);
  });
  it('AI_GLOBAL_LAYOUT_SCORE=experimental is rejected at boot when NODE_ENV=production (O1); off and shadow are not', () => {
    const issuesOf = (raw: Record<string, unknown>) => (envSchema.safeParse(raw).error?.issues ?? []).filter((i) => i.path[0] === 'AI_GLOBAL_LAYOUT_SCORE');
    const prod = issuesOf({ ...BASE, NODE_ENV: 'production', AI_GLOBAL_LAYOUT_SCORE: 'experimental' });
    expect(prod).toHaveLength(1);
    expect(prod[0]!.message).toBe('AI_GLOBAL_LAYOUT_SCORE=experimental is dev/bench only and is not allowed when NODE_ENV=production (use off or shadow)');
    expect(() => validateEnv({ ...BASE, NODE_ENV: 'production', AI_GLOBAL_LAYOUT_SCORE: 'experimental' })).toThrow(/AI_GLOBAL_LAYOUT_SCORE: AI_GLOBAL_LAYOUT_SCORE=experimental is dev\/bench only/);
    for (const mode of ['off', 'shadow', ' SHADOW ', undefined]) expect(issuesOf({ ...BASE, NODE_ENV: 'production', AI_GLOBAL_LAYOUT_SCORE: mode })).toEqual([]);
    for (const env of ['development', 'test']) expect(validateEnv({ ...BASE, NODE_ENV: env, AI_GLOBAL_LAYOUT_SCORE: 'experimental' }).AI_GLOBAL_LAYOUT_SCORE).toBe('experimental');
  });
});

describe('AI_HIERARCHICAL_LAYOUT', () => {
  it.each([
    [undefined, 'off'], ['', 'off'], ['   ', 'off'], [' Off ', 'off'],
    [' Shadow ', 'shadow'], [' EXPERIMENTAL ', 'experimental'],
  ])('normalizes %j to %s independently of the global score mode', (raw, mode) => {
    const env = validateEnv({ ...BASE, AI_HIERARCHICAL_LAYOUT: raw });
    expect(env.AI_HIERARCHICAL_LAYOUT).toBe(mode);
    expect(env.AI_GLOBAL_LAYOUT_SCORE).toBe('off');
  });

  it('rejects invalid modes at startup and names the offending setting', () => {
    expect(() => validateEnv({ ...BASE, AI_HIERARCHICAL_LAYOUT: 'active' }))
      .toThrow("AI_HIERARCHICAL_LAYOUT must be one of off|shadow|experimental (got 'active')");
  });

  it('allows off and shadow in production and restricts experimental to development and test', () => {
    const production = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'k'.repeat(32) };
    for (const mode of ['off', 'shadow']) expect(validateEnv({ ...production, AI_HIERARCHICAL_LAYOUT: mode }).AI_HIERARCHICAL_LAYOUT).toBe(mode);
    expect(() => validateEnv({ ...production, AI_HIERARCHICAL_LAYOUT: ' Experimental ' }))
      .toThrow('AI_HIERARCHICAL_LAYOUT=experimental is dev/bench only');
    for (const env of ['development', 'test']) expect(validateEnv({ ...BASE, NODE_ENV: env, AI_HIERARCHICAL_LAYOUT: 'experimental' }).AI_HIERARCHICAL_LAYOUT).toBe('experimental');
  });
});

describe('AI_TARGETED_EXECUTOR', () => {
  it.each([
    [undefined, 'on'], ['', 'on'], ['   ', 'on'], [' Off ', 'off'], [' Shadow ', 'shadow'], [' ON ', 'on'],
  ])('normalizes %j to %s independently of the layout flags', (raw, mode) => {
    const env = validateEnv({ ...BASE, AI_TARGETED_EXECUTOR: raw });
    expect(env.AI_TARGETED_EXECUTOR).toBe(mode);
    expect(env.AI_HIERARCHICAL_LAYOUT).toBe('off');
    expect(env.AI_GLOBAL_LAYOUT_SCORE).toBe('off');
  });

  it('rejects invalid modes at startup and names the offending setting', () => {
    expect(() => validateEnv({ ...BASE, AI_TARGETED_EXECUTOR: 'experimental' }))
      .toThrow("AI_TARGETED_EXECUTOR must be one of off|shadow|on (got 'experimental')");
  });

  it('allows every mode in production (on is the production execution path and the DEFAULT; off is the kill switch)', () => {
    const production = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'k'.repeat(32) };
    for (const mode of ['off', 'shadow', 'on']) expect(validateEnv({ ...production, AI_TARGETED_EXECUTOR: mode }).AI_TARGETED_EXECUTOR).toBe(mode);
    expect(validateEnv(production).AI_TARGETED_EXECUTOR).toBe('on');
  });
});

describe('AI_ACTION_PLAN_EXECUTOR (S2.3)', () => {
  it.each([[undefined, 'on'], ['', 'on'], [' Off ', 'off'], [' Shadow ', 'shadow'], [' ON ', 'on']])('normalizes %j to %s', (raw, mode) => {
    expect(validateEnv({ ...BASE, AI_ACTION_PLAN_EXECUTOR: raw }).AI_ACTION_PLAN_EXECUTOR).toBe(mode);
  });

  it('rejects an invalid mode at startup and names the setting', () => {
    expect(() => validateEnv({ ...BASE, AI_ACTION_PLAN_EXECUTOR: 'active' })).toThrow("AI_ACTION_PLAN_EXECUTOR must be one of off|shadow|on (got 'active')");
  });

  it('allows every mode in production (owner decision 2026-12-09: on is the default there too; off is the kill switch)', () => {
    const production = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'k'.repeat(32) };
    for (const mode of ['off', 'shadow', 'on']) expect(validateEnv({ ...production, AI_ACTION_PLAN_EXECUTOR: mode }).AI_ACTION_PLAN_EXECUTOR).toBe(mode);
    expect(validateEnv({ ...production, AI_ACTION_PLAN_EXECUTOR: ' On ' }).AI_ACTION_PLAN_EXECUTOR).toBe('on');
    expect(validateEnv(production).AI_ACTION_PLAN_EXECUTOR).toBe('on');
    for (const env of ['development', 'test']) expect(validateEnv({ ...BASE, NODE_ENV: env, AI_ACTION_PLAN_EXECUTOR: 'on' }).AI_ACTION_PLAN_EXECUTOR).toBe('on');
  });
});

describe('AI_DESIGN_ALTERNATIVES_DEV (S4.5 Phase B, dev only)', () => {
  it('defaults to off, accepts on / off case-insensitively and names the setting on a bad value', () => {
    expect(validateEnv({ ...BASE }).AI_DESIGN_ALTERNATIVES_DEV).toBe('off');
    expect(validateEnv({ ...BASE, AI_DESIGN_ALTERNATIVES_DEV: ' ON ' }).AI_DESIGN_ALTERNATIVES_DEV).toBe('on');
    expect(validateEnv({ ...BASE, AI_DESIGN_ALTERNATIVES_DEV: '' }).AI_DESIGN_ALTERNATIVES_DEV).toBe('off');
    expect(() => validateEnv({ ...BASE, AI_DESIGN_ALTERNATIVES_DEV: 'shadow' })).toThrow("AI_DESIGN_ALTERNATIVES_DEV must be one of off|on (got 'shadow')");
  });

  it('is rejected at startup when NODE_ENV=production and on; off is allowed there; development and test allow on', () => {
    const production = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'k'.repeat(32) };
    expect(validateEnv({ ...production, AI_DESIGN_ALTERNATIVES_DEV: 'off' }).AI_DESIGN_ALTERNATIVES_DEV).toBe('off');
    expect(() => validateEnv({ ...production, AI_DESIGN_ALTERNATIVES_DEV: 'on' })).toThrow('AI_DESIGN_ALTERNATIVES_DEV=on is dev/test only');
    for (const env of ['development', 'test']) expect(validateEnv({ ...BASE, NODE_ENV: env, AI_DESIGN_ALTERNATIVES_DEV: 'on' }).AI_DESIGN_ALTERNATIVES_DEV).toBe('on');
  });
});

describe('owner decision 2026-12-09: the measured live-eval configuration is the production default', () => {
  const production = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'k'.repeat(32) };
  it('unset = on for AI_TARGETED_EXECUTOR, AI_ACTION_PLAN_EXECUTOR and AI_TOOL_RECOVERY (and AI_TARGETED_MOVE reads as on); the dev-only flags stay off', () => {
    const env = validateEnv({ ...BASE });
    expect([env.AI_TARGETED_EXECUTOR, env.AI_ACTION_PLAN_EXECUTOR, env.AI_TOOL_RECOVERY]).toEqual(['on', 'on', 'on']);
    expect([env.AI_SEMANTIC_CORRECTION, env.AI_PLAN_REPLAN, env.AI_DESIGN_ALTERNATIVES_DEV, env.AI_HIERARCHICAL_LAYOUT, env.AI_GLOBAL_LAYOUT_SCORE]).toEqual(['off', 'off', 'off', 'off', 'off']);
    expect(targetedMoveEnabled({})).toBe(true);
  });
  it('NODE_ENV=production with all four on passes validation (and so does the unset default)', () => {
    const on = validateEnv({ ...production, AI_TARGETED_MOVE: 'true', AI_TARGETED_EXECUTOR: 'on', AI_ACTION_PLAN_EXECUTOR: 'on', AI_TOOL_RECOVERY: 'on' });
    expect([on.AI_TARGETED_EXECUTOR, on.AI_ACTION_PLAN_EXECUTOR, on.AI_TOOL_RECOVERY]).toEqual(['on', 'on', 'on']);
    expect(() => validateEnv(production)).not.toThrow();
  });
  it('production still refuses the dev-only flags', () => {
    expect(() => validateEnv({ ...production, AI_SEMANTIC_CORRECTION: 'on' })).toThrow('AI_SEMANTIC_CORRECTION=on is dev/test only');
    expect(() => validateEnv({ ...production, AI_PLAN_REPLAN: 'on' })).toThrow('AI_PLAN_REPLAN=on is dev/test only');
    expect(() => validateEnv({ ...production, AI_DESIGN_ALTERNATIVES_DEV: 'on' })).toThrow('AI_DESIGN_ALTERNATIVES_DEV=on is dev/test only');
    expect(() => validateEnv({ ...production, AI_HIERARCHICAL_LAYOUT: 'experimental' })).toThrow('AI_HIERARCHICAL_LAYOUT=experimental is dev/bench only');
    expect(() => validateEnv({ ...production, AI_GLOBAL_LAYOUT_SCORE: 'experimental' })).toThrow('AI_GLOBAL_LAYOUT_SCORE=experimental is dev/bench only');
  });
  it('the readers: toolRecoveryEnabled is true in production when unset and false when off; the executor / plan modes honour off and shadow', () => {
    expect(toolRecoveryEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(toolRecoveryEnabled({ NODE_ENV: 'production', AI_TOOL_RECOVERY: 'on' })).toBe(true);
    expect(toolRecoveryEnabled({ NODE_ENV: 'production', AI_TOOL_RECOVERY: 'off' })).toBe(false);
    expect(targetedExecutorMode({})).toBe('on');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: ' Off ' })).toBe('off');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: 'shadow' })).toBe('shadow');
    expect(actionPlanMode({})).toBe('on');
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: 'off' })).toBe('off');
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: 'shadow' })).toBe('shadow');
  });
});

describe('OC-27 PHOTO_MODEL_TEST_STACK_REASONS (owner 2026-12-20: test stacks only)', () => {
  const prod = { ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) };
  it('is off by default; the API refuses to start with it on in production; outside production it may be on', () => {
    expect(validateEnv(base).PHOTO_MODEL_TEST_STACK_REASONS).toBe(false);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_TEST_STACK_REASONS: 'true' })).toThrow(/PHOTO_MODEL_TEST_STACK_REASONS/);
    expect(validateEnv({ ...prod, PHOTO_MODEL_TEST_STACK_REASONS: 'false' }).PHOTO_MODEL_TEST_STACK_REASONS).toBe(false);
    expect(validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_TEST_STACK_REASONS: 'true' }).PHOTO_MODEL_TEST_STACK_REASONS).toBe(true);
  });
});

describe('OC-27 PHOTO_MODEL_DETAILED_PROMPT_VERSION and the finish version it needs in production (review of step 1; OC-31)', () => {
  const prod = { ...base, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), PHOTO_MODEL_DETAILED_ENABLED: 'true' };
  it('OC-31: sc-3, sc-4a and sc-4b refuse the start while DETAILED is on, in every environment, and are ignored while it is off', () => {
    for (const version of ['sc-3', 'sc-4a', 'sc-4b']) {
      for (const env of [prod, { ...base, PHOTO_MODEL_DETAILED_ENABLED: 'true' }]) {
        expect(() => validateEnv({ ...env, PHOTO_MODEL_DETAILED_PROMPT_VERSION: version, PHOTO_MODEL_FINISH_VERSION: 'f3' })).toThrow(new RegExp(`PHOTO_MODEL_DETAILED_PROMPT_VERSION: ${version} cannot start new runs on Claude 5.6 .*sc-4c or later`));
      }
      expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_ENABLED: 'false', PHOTO_MODEL_DETAILED_PROMPT_VERSION: version })).not.toThrow();
    }
  });

  it('OC-31: the default sc-4f needs f3 in production only while DETAILED is on; an API without DETAILED starts with neither set', () => {
    expect(validateEnv({ ...prod, PHOTO_MODEL_DETAILED_ENABLED: 'false' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f1' });
    expect(() => validateEnv({ ...prod })).toThrow(/sc-4f needs PHOTO_MODEL_FINISH_VERSION=f3/);
    expect(validateEnv({ ...prod, PHOTO_MODEL_FINISH_VERSION: 'f3' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f' });
    expect(validateEnv({ ...base, PHOTO_MODEL_DETAILED_ENABLED: 'true' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f1' });
  });

  it('OC-27 §5.0c: sc-4c needs f2 in production; outside production the pair may be set', () => {
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c', PHOTO_MODEL_FINISH_VERSION: 'f1' })).toThrow(/PHOTO_MODEL_DETAILED_PROMPT_VERSION: sc-4c needs PHOTO_MODEL_FINISH_VERSION=f2/);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c' })).toThrow(/sc-4c needs PHOTO_MODEL_FINISH_VERSION=f2/);
    expect(validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c', PHOTO_MODEL_FINISH_VERSION: 'f2' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c', PHOTO_MODEL_FINISH_VERSION: 'f2' });
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4d' })).toThrow(/sc-4d needs PHOTO_MODEL_FINISH_VERSION=f2/);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4e' })).toThrow(/sc-4e needs PHOTO_MODEL_FINISH_VERSION=f2/);
    // OC-30 step 0: the marks gate is off and the vendor admission is off unless set (0..8).
    expect(validateEnv({ ...base, NODE_ENV: 'development' })).toMatchObject({ PHOTO_MODEL_MARKS_GATE: false, PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR: 0 });
    expect(validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_MARKS_GATE: 'true', PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR: '2' })).toMatchObject({ PHOTO_MODEL_MARKS_GATE: true, PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR: 2 });
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR: '9' })).toThrow();
    // OC-30 step 2: sc-4h needs f4 on every stack; OC-31: asked while DETAILED is on, as every pairing.
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4h', PHOTO_MODEL_FINISH_VERSION: 'f3' })).not.toThrow();
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_ENABLED: 'true', PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4h', PHOTO_MODEL_FINISH_VERSION: 'f3' })).toThrow(/sc-4h needs PHOTO_MODEL_FINISH_VERSION=f4/);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4h', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toThrow();
    // OC-27 §5.0i: f3 holds the rule as f2 does; sc-4f needs f3 itself.
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f2' })).toThrow(/sc-4f needs PHOTO_MODEL_FINISH_VERSION=f3/);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f3' })).not.toThrow();
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toThrow();
    expect(validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f', PHOTO_MODEL_FINISH_VERSION: 'f2' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4f' });
    // OC-30 step 5: sc-5b is not released: production refuses it with any finish version, a test stack takes it.
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5b', PHOTO_MODEL_FINISH_VERSION: 'f3' })).toThrow(/sc-5b is not released/);
    expect(validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5b', PHOTO_MODEL_FINISH_VERSION: 'f3' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5b' });
    // OC-30 step 4: sc-5a keeps sc-4f's pairing with f3.
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5a', PHOTO_MODEL_FINISH_VERSION: 'f2' })).toThrow(/sc-5a needs PHOTO_MODEL_FINISH_VERSION=f3/);
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5a', PHOTO_MODEL_FINISH_VERSION: 'f3' })).not.toThrow();
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-5a', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toThrow();
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4e', PHOTO_MODEL_FINISH_VERSION: 'f3' })).not.toThrow();
    // OC-30 step 1: f4 is f3 with the library, so it holds the rule too.
    expect(() => validateEnv({ ...prod, PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4e', PHOTO_MODEL_FINISH_VERSION: 'f4' })).not.toThrow();
    expect(validateEnv({ ...base, NODE_ENV: 'development', PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c', PHOTO_MODEL_FINISH_VERSION: 'f1' })).toMatchObject({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: 'sc-4c' });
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

describe('CV3-09a CUSTOM_STORAGE_ENABLED', () => {
  it('is off by default and for the string false, on for true or 1 when custom furniture is on', () => {
    expect(validateEnv(base).CUSTOM_STORAGE_ENABLED).toBe(false);
    expect(validateEnv({ ...base, CUSTOM_STORAGE_ENABLED: 'false' }).CUSTOM_STORAGE_ENABLED).toBe(false);
    expect(validateEnv({ ...base, CUSTOM_FURNITURE_ENABLED: 'true', CUSTOM_STORAGE_ENABLED: 'true' }).CUSTOM_STORAGE_ENABLED).toBe(true);
    expect(validateEnv({ ...base, CUSTOM_FURNITURE_ENABLED: '1', CUSTOM_STORAGE_ENABLED: '1' }).CUSTOM_STORAGE_ENABLED).toBe(true);
  });
  it('refuses storage on while custom furniture is off (review R20), and names the variable', () => {
    expect(() => validateEnv({ ...base, CUSTOM_STORAGE_ENABLED: 'true' })).toThrow(/CUSTOM_STORAGE_ENABLED: needs CUSTOM_FURNITURE_ENABLED=true/);
    expect(() => validateEnv({ ...base, CUSTOM_FURNITURE_ENABLED: 'false', CUSTOM_STORAGE_ENABLED: '1' })).toThrow(/CUSTOM_STORAGE_ENABLED/);
    expect(() => validateEnv({ ...base, CUSTOM_FURNITURE_ENABLED: 'true', CUSTOM_STORAGE_ENABLED: 'false' })).not.toThrow();
  });
});

describe('SQ-02a enrichment model', () => {
  it('defaults and trims a priced model independently of other model settings', () => {
    for (const value of [undefined, '', '   ']) expect(validateEnv({ ...base, AI_ENRICH_MODEL: value }).AI_ENRICH_MODEL).toBe('claude-haiku-5-5');
    const env = validateEnv({ ...base, AI_ENRICH_MODEL: '  claude-opus-5-5  ' });
    expect(env.AI_ENRICH_MODEL).toBe('claude-opus-5-5');
    const facade = new AppConfigService({ get: (name: keyof typeof env) => env[name] } as never);
    expect(facade.aiEnrich).toEqual({ model: 'claude-opus-5-5' });
    expect(env.AI_MODEL).toBe('claude-haiku-5-5');
  });
  it('refuses unpriced enrichment models at startup without echoing the value', () => {
    expect(() => validateEnv({ ...base, AI_ENRICH_MODEL: 'secret-unpriced-value' })).toThrow('AI_ENRICH_MODEL: must name a priced AI model');
    expect(() => validateEnv({ ...base, AI_ENRICH_MODEL: 'secret-unpriced-value' })).not.toThrow('secret-unpriced-value');
  });
});

describe('M1 phone admin settings', () => {
  it('are unset by default (no cap; the MD1 area set applies only on the phone surface)', () => {
    const env = validateEnv({ ...BASE });
    expect(env.APP_ADMIN_AREAS).toBeUndefined();
    expect(env.APP_ADMIN_SESSION_TTL).toBeUndefined();
    expect(validateEnv({ ...BASE, APP_ADMIN_AREAS: '', APP_ADMIN_SESSION_TTL: '' }).APP_ADMIN_SESSION_TTL).toBeUndefined();
  });
  it('accept a valid list and duration', () => {
    const env = validateEnv({ ...BASE, APP_ADMIN_AREAS: 'vendors,catalog', APP_ADMIN_SESSION_TTL: '12h' });
    expect(env.APP_ADMIN_AREAS).toBe('vendors,catalog');
    expect(env.APP_ADMIN_SESSION_TTL).toBe('12h');
  });
  it('stop the boot on an unknown area, an empty list or a malformed duration', () => {
    expect(() => validateEnv({ ...BASE, APP_ADMIN_AREAS: 'vendors,costs' })).toThrow(/APP_ADMIN_AREAS: unknown area\(s\): costs/);
    expect(() => validateEnv({ ...BASE, APP_ADMIN_AREAS: ' , ' })).toThrow(/APP_ADMIN_AREAS: names no area/);
    expect(() => validateEnv({ ...BASE, APP_ADMIN_SESSION_TTL: '12 hours' })).toThrow(/APP_ADMIN_SESSION_TTL/);
  });
});

describe('M2 sign-in code settings', () => {
  it('are off by default and need no key then', () => {
    const env = validateEnv({ ...BASE });
    expect(env.MFA_ADMIN).toBe('off');
    expect(env.MFA_VENDOR).toBe('off');
    expect(env.MFA_ENCRYPTION_KEY).toBeUndefined();
  });
  it('require MFA_ENCRYPTION_KEY (>= 32 characters) as soon as either flag is on, in every environment', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(() => validateEnv({ ...BASE, NODE_ENV, CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), MFA_ADMIN: 'required' })).toThrow(/MFA_ENCRYPTION_KEY: is required/);
      expect(() => validateEnv({ ...BASE, NODE_ENV, CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), MFA_VENDOR: 'optional' })).toThrow(/MFA_ENCRYPTION_KEY: is required/);
    }
    expect(() => validateEnv({ ...BASE, MFA_ADMIN: 'optional', MFA_ENCRYPTION_KEY: 'short' })).toThrow(/MFA_ENCRYPTION_KEY/);
    expect(validateEnv({ ...BASE, MFA_ADMIN: 'required', MFA_ENCRYPTION_KEY: 'm'.repeat(32) }).MFA_ADMIN).toBe('required');
  });
  it('refuse unknown values and a previous key equal to the current one', () => {
    expect(() => validateEnv({ ...BASE, MFA_ADMIN: 'on' })).toThrow(/MFA_ADMIN/);
    expect(() => validateEnv({ ...BASE, MFA_VENDOR: 'required' })).toThrow(/MFA_VENDOR/);
    expect(() => validateEnv({ ...BASE, MFA_ENCRYPTION_KEY: 'm'.repeat(32), MFA_ENCRYPTION_KEY_PREVIOUS: 'm'.repeat(32) })).toThrow(/MFA_ENCRYPTION_KEY_PREVIOUS/);
  });
});

describe('M3 sign-in records, new-device mail and login backoff', () => {
  it('are off by default', () => {
    const env = validateEnv({ ...BASE });
    expect(env.AUTH_EVENTS).toBe('off');
    expect(env.AUTH_NEW_DEVICE_MAIL).toBe('off');
    expect(env.LOGIN_BACKOFF).toBe('off');
  });
  it('accept on, refuse other values, and refuse the mail without the records', () => {
    expect(validateEnv({ ...BASE, AUTH_EVENTS: 'on', AUTH_NEW_DEVICE_MAIL: 'on', LOGIN_BACKOFF: 'on' }).AUTH_NEW_DEVICE_MAIL).toBe('on');
    expect(() => validateEnv({ ...BASE, AUTH_EVENTS: 'true' })).toThrow(/AUTH_EVENTS/);
    expect(() => validateEnv({ ...BASE, AUTH_NEW_DEVICE_MAIL: 'on' })).toThrow(/AUTH_NEW_DEVICE_MAIL: needs AUTH_EVENTS=on/);
  });
});

describe('GENEL-12 session limit', () => {
  it('is ten unless set (blank counts as unset); 0 switches it off; anything else than a whole number is refused', () => {
    expect(validateEnv({ ...BASE }).AUTH_MAX_SESSIONS).toBe(10);
    expect(validateEnv({ ...BASE, AUTH_MAX_SESSIONS: '' }).AUTH_MAX_SESSIONS).toBe(10);
    expect(validateEnv({ ...BASE, AUTH_MAX_SESSIONS: '3' }).AUTH_MAX_SESSIONS).toBe(3);
    expect(validateEnv({ ...BASE, AUTH_MAX_SESSIONS: '0' }).AUTH_MAX_SESSIONS).toBe(0);
    for (const bad of ['-1', '2.5', 'ten', '1000']) expect(() => validateEnv({ ...BASE, AUTH_MAX_SESSIONS: bad }), bad).toThrow(/AUTH_MAX_SESSIONS/);
  });
});

describe('M4 step-up', () => {
  it('is off by default and accepts log and enforce only', () => {
    expect(validateEnv({ ...BASE }).STEP_UP).toBe('off');
    expect(validateEnv({ ...BASE, STEP_UP: 'log' }).STEP_UP).toBe('log');
    expect(validateEnv({ ...BASE, STEP_UP: 'enforce' }).STEP_UP).toBe('enforce');
    expect(() => validateEnv({ ...BASE, STEP_UP: 'on' })).toThrow(/STEP_UP/);
  });
});

describe('subdomains P3a surface rule', () => {
  const facade = (raw: Record<string, unknown>) => {
    const env = validateEnv({ ...BASE, ...raw });
    return new AppConfigService({ get: (name: keyof typeof env) => env[name] } as never);
  };
  it('is off by default with admins allowed on the phone; an empty APP_SURFACE_ADMIN counts as unset', () => {
    expect(facade({}).surfaceRule).toEqual({ mode: 'off', appAdmin: true });
    expect(facade({ APP_SURFACE_ADMIN: '' }).surfaceRule).toEqual({ mode: 'off', appAdmin: true });
    expect(facade({ APP_SURFACE_ADMIN: 'true' }).surfaceRule.appAdmin).toBe(true);
    expect(facade({ APP_SURFACE_ADMIN: 'false', SURFACE_ENFORCEMENT: 'enforce' }).surfaceRule).toEqual({ mode: 'enforce', appAdmin: false });
    expect(facade({ SURFACE_ENFORCEMENT: 'log' }).surfaceRule.mode).toBe('log');
  });
  it('stops the boot on an unknown value', () => {
    expect(() => validateEnv({ ...BASE, SURFACE_ENFORCEMENT: 'on' })).toThrow(/SURFACE_ENFORCEMENT/);
    expect(() => validateEnv({ ...BASE, APP_SURFACE_ADMIN: 'no' })).toThrow(/APP_SURFACE_ADMIN/);
  });
});

describe('subdomains P3b asset CORS origins and surface origins', () => {
  const facade = (raw: Record<string, unknown>) => {
    const env = validateEnv({ ...BASE, ...raw });
    return new AppConfigService({ get: (name: keyof typeof env) => env[name] } as never);
  };
  it('ASSET_CORS_ORIGINS unset or empty = CORS_ORIGINS (the bucket rule written today)', () => {
    for (const raw of [{}, { ASSET_CORS_ORIGINS: '' }, { ASSET_CORS_ORIGINS: '  ' }]) {
      const config = facade({ CORS_ORIGINS: 'https://renoda.app, https://m.renoda.app', ...raw });
      expect(config.assetCorsOrigins).toEqual(['https://renoda.app', 'https://m.renoda.app']);
      expect(config.assetCorsOrigins).toEqual(config.corsOrigins);
    }
  });
  it('ASSET_CORS_ORIGINS set = its own list; the API list is unchanged', () => {
    const config = facade({
      CORS_ORIGINS: 'https://renoda.app,https://m.renoda.app',
      ASSET_CORS_ORIGINS: 'https://renoda.app,https://m.renoda.app, https://partner.renoda.app,,https://admin.renoda.app',
    });
    expect(config.assetCorsOrigins).toEqual(['https://renoda.app', 'https://m.renoda.app', 'https://partner.renoda.app', 'https://admin.renoda.app']);
    expect(config.corsOrigins).toEqual(['https://renoda.app', 'https://m.renoda.app']);
  });
  it('surface origins follow the P2 public URLs (unset = WEB_PUBLIC_URL)', () => {
    expect(facade({ WEB_PUBLIC_URL: 'https://renoda.app', CORS_ORIGINS: 'https://m.renoda.app' }).surfaceOrigins).toEqual({
      web: 'https://renoda.app',
      partner: 'https://renoda.app',
      admin: 'https://renoda.app',
      cors: ['https://m.renoda.app'],
    });
    const set = facade({ WEB_PUBLIC_URL: 'https://renoda.app', PARTNER_PUBLIC_URL: 'https://partner.renoda.app', ADMIN_PUBLIC_URL: 'https://admin.renoda.app' });
    expect(set.surfaceOrigins).toMatchObject({ partner: 'https://partner.renoda.app', admin: 'https://admin.renoda.app' });
  });
});

describe('subdomains P2 mail link bases', () => {
  const facade = (raw: Record<string, unknown>) => {
    const env = validateEnv({ ...BASE, ...raw });
    return new AppConfigService({ get: (name: keyof typeof env) => env[name] } as never);
  };
  it('are unset by default and an empty value counts as unset: every audience gets WEB_PUBLIC_URL unchanged', () => {
    for (const raw of [{}, { PARTNER_PUBLIC_URL: '', ADMIN_PUBLIC_URL: ' ' }]) {
      const env = validateEnv({ ...BASE, WEB_PUBLIC_URL: 'https://renoda.app/', ...raw });
      expect(env.PARTNER_PUBLIC_URL).toBeUndefined();
      expect(env.ADMIN_PUBLIC_URL).toBeUndefined();
      const config = facade({ WEB_PUBLIC_URL: 'https://renoda.app/', ...raw });
      // byte-for-byte today's base, a trailing slash included
      for (const audience of ['web', 'partner', 'admin'] as const) expect(config.publicUrlFor(audience)).toBe('https://renoda.app/');
    }
  });
  it('accept an http(s) origin, drop a trailing slash, and give each audience its own base', () => {
    const raw = { WEB_PUBLIC_URL: 'https://renoda.app', PARTNER_PUBLIC_URL: 'https://partner.renoda.app/', ADMIN_PUBLIC_URL: 'https://admin.renoda.app' };
    expect(validateEnv({ ...BASE, ...raw }).PARTNER_PUBLIC_URL).toBe('https://partner.renoda.app');
    const config = facade(raw);
    expect(config.publicUrlFor('web')).toBe('https://renoda.app');
    expect(config.publicUrlFor('partner')).toBe('https://partner.renoda.app');
    expect(config.publicUrlFor('admin')).toBe('https://admin.renoda.app');
    expect(validateEnv({ ...BASE, ADMIN_PUBLIC_URL: 'http://localhost:5174' }).ADMIN_PUBLIC_URL).toBe('http://localhost:5174');
  });
  it('stop the boot on a malformed value, a path, a query or another scheme', () => {
    for (const key of ['PARTNER_PUBLIC_URL', 'ADMIN_PUBLIC_URL']) {
      for (const bad of ['partner.renoda.app', 'https://partner.renoda.app/vendor', 'https://partner.renoda.app/?x=1', 'ftp://partner.renoda.app', 'javascript:alert(1)']) {
        expect(() => validateEnv({ ...BASE, [key]: bad }), `${key}=${bad}`).toThrow(new RegExp(key));
      }
    }
  });
  it('require https in production', () => {
    const prod = { ...BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) };
    expect(() => validateEnv({ ...prod, PARTNER_PUBLIC_URL: 'http://partner.renoda.app' })).toThrow(/PARTNER_PUBLIC_URL: must use https in production/);
    expect(() => validateEnv({ ...prod, ADMIN_PUBLIC_URL: 'http://admin.renoda.app' })).toThrow(/ADMIN_PUBLIC_URL: must use https in production/);
  });
});
