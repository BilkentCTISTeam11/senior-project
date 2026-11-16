import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from './app-config.service';
import { AI_BUDGET_MAX_USD, envSchema, unpricedCaptureModelSettings, validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://x@localhost/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};
const MODELS = ['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL'] as const;
const BUDGETS = ['AI_MONTHLY_BUDGET_USD', 'AI_CAPTURE_MONTHLY_BUDGET_USD', 'AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD'] as const;

describe('OC-04 capture settings', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { error.mockRestore(); });

  it('defaults: Haiku precheck, Opus build and judge, capture off (0), 5 USD per vendor; nothing logged', () => {
    expect(validateEnv(base)).toMatchObject({
      AI_MODEL: 'claude-haiku-5-5', AI_MONTHLY_BUDGET_USD: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 0, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 5,
    });
    expect(error).not.toHaveBeenCalled();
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
    }
  });
  it('lists every unpriced capture model setting by name in one line', () => {
    expect(unpricedCaptureModelSettings({ AI_CAPTURE_PRECHECK_MODEL: 'x', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'y' }))
      .toEqual(['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_JUDGE_MODEL']);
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
      AI_CAPTURE_MONTHLY_BUDGET_USD: 180, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 0.5,
    };
    const facade = new AppConfigService({ get: (name: string) => values[name] } as never);
    expect(facade.aiCapture).toEqual({
      precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 500_000n,
    });
    expect(facade.ai).toEqual({ model: 'claude-haiku-5-5', key: '', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120, draftDailyLimit: 20 });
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
