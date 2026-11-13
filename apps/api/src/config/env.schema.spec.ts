import { describe, expect, it } from 'vitest';
import { AppConfigService } from './app-config.service';
import { envSchema, validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://x@localhost/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};

describe('OC-04 capture settings', () => {
  it('defaults: Haiku precheck, Opus build and judge, capture off (0), 5 USD per vendor', () => {
    const env = validateEnv(base);
    expect(env).toMatchObject({
      AI_MODEL: 'claude-haiku-5-5', AI_MONTHLY_BUDGET_USD: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 0, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 5,
    });
  });
  it.each(['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL'])('%s accepts only a priced model and refuses the start otherwise', (name) => {
    for (const model of ['claude-haiku-5-5', 'claude-opus-5-5']) expect(validateEnv({ ...base, [name]: model })[name as keyof typeof envSchema.shape]).toBe(model);
    for (const model of ['claude-opus-5-5 ', 'claude-sonnet-5-5', 'claude-haku-5-5', '']) {
      expect(() => validateEnv({ ...base, [name]: model })).toThrow(new RegExp(`Invalid environment configuration:\\n {2}${name}:`));
    }
  });
  it('AI_MODEL stays a free string (checked at call time only)', () => {
    expect(validateEnv({ ...base, AI_MODEL: 'anything-not-priced' }).AI_MODEL).toBe('anything-not-priced');
  });
  it.each(['AI_CAPTURE_MONTHLY_BUDGET_USD', 'AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD'] as const)('%s: a non-negative finite USD amount', (name) => {
    const shape = envSchema.shape[name];
    expect(shape.parse('0')).toBe(0);
    expect(shape.parse('180')).toBe(180);
    expect(shape.parse('0.5')).toBe(0.5);
    for (const bad of ['-0.01', 'abc', 'Infinity']) expect(() => shape.parse(bad)).toThrow();
    expect(() => validateEnv({ ...base, [name]: '-1' })).toThrow(name);
  });
  it('exposes the capture settings through their own getter in micro-USD and leaves `ai` as it was', () => {
    const values: Record<string, unknown> = {
      AI_MODEL: 'claude-haiku-5-5', ANTHROPIC_API_KEY: '', AI_BASE_URL: '', AI_MONTHLY_BUDGET_USD: 20, AI_LEASE_TTL_SECONDS: 120, AI_DRAFT_DAILY_LIMIT: 20,
      AI_CAPTURE_PRECHECK_MODEL: 'claude-haiku-5-5', AI_CAPTURE_BUILD_MODEL: 'claude-opus-5-5', AI_CAPTURE_JUDGE_MODEL: 'claude-opus-5-5',
      AI_CAPTURE_MONTHLY_BUDGET_USD: 180, AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: 0.5,
    };
    const facade = new AppConfigService({ get: (name: string) => values[name] } as never);
    expect(facade.aiCapture).toEqual({
      precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 500_000n,
    });
    expect(facade.ai).toEqual({ model: 'claude-haiku-5-5', key: '', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n, leaseTtlSeconds: 120, draftDailyLimit: 20 });
  });
});
