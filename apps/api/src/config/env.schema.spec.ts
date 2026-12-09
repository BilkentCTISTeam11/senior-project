import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seatingGeneratorEnabled, seatingGroupsEnabled } from '../ai/propose/seating-group';
import { targetedMoveEnabled } from '../ai/propose/targeted-move';
import { actionPlanMode } from '../ai/propose/plan-proposal';
import { toolRecoveryEnabled } from '../ai/propose/semantic-contract';
import { targetedExecutorMode } from '../ai/propose/targeted-executor';
import { AppConfigService, defaultSolverWorkers } from './app-config.service';
import { AI_BUDGET_MAX_USD, envSchema, strictModeFlag, unpricedCaptureModelSettings, validateEnv } from './env.schema';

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
    // claude-sonnet-5-5 is priced since the AI chat merge, so an unpriced model name from another family stands in for it.
    for (const bad of ['Claude-Opus-5-5', 'claude-sonnet-4-0', 'claude-haku-typo']) {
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
