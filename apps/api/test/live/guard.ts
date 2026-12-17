import { config as loadEnv } from 'dotenv';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { describe } from 'vitest';
import { AppConfigService } from '../../src/config/app-config.service';
import { validateEnv } from '../../src/config/env.schema';

/**
 * The shared guard of every opt-in live AI test (AI-04, AI-05). Import it FIRST in a `*.live.ts` file.
 *
 *  - throws at import when `CI` is set: a live test can never run in CI, whatever else is configured;
 *  - `describeLive` is `describe.skipIf(RUN_AI_LIVE !== '1')`;
 *  - the key comes ONLY from `config.ai` (repo-root `.env` through the same loader as `test/helpers/app.ts`), and only when
 *    the base URL is the real `https://api.anthropic.com`; it is never logged, and callers assert individual scalars only
 *    (a failing `toMatchObject(config.ai)` diff would print the key);
 *  - `recordLiveSpend` is the per-run USD stop: every call's cost is added to a shared total and the run aborts above
 *    `AI_LIVE_MAX_USD` (default 0.10).
 */
if (process.env.CI) throw new Error('AI live tests never run in CI (CI is set).');

export const LIVE_ENABLED = process.env.RUN_AI_LIVE === '1';
export const describeLive = describe.skipIf(!LIVE_ENABLED);

export type LiveAiConfig = AppConfigService['ai'];

let cached: AppConfigService | undefined;
/** Loads the dev `.env` exactly like the e2e helper and returns the typed config. Throws without revealing any value. */
export function liveConfig(): AppConfigService {
  if (cached) return cached;
  loadEnv({ path: [resolve(__dirname, '../../.env'), resolve(__dirname, '../../../../.env')], quiet: true });
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'error';
  // The in-memory ledger of a live run enforces this ceiling in the client, next to the per-run AI_LIVE_MAX_USD stop.
  process.env.AI_MONTHLY_BUDGET_USD = '0.25';
  // OC-04 04b: the capture ceilings (all capture features; one vendor) sit inside it; capture is off while either is 0.
  process.env.AI_CAPTURE_MONTHLY_BUDGET_USD = '0.25';
  process.env.AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD = '0.25';
  // OC-10a part 5: the build features' own ceiling, inside the capture ceiling; they are off while it is 0.
  process.env.AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD = '0.25';
  cached = new AppConfigService(new ConfigService(validateEnv(process.env)));
  return cached;
}

/** Returns the AI config after asserting that a key exists and that it can only reach the real provider. */
export function liveAi(): LiveAiConfig {
  const ai = liveConfig().ai;
  if (!ai.key.trim()) throw new Error('live AI test: no ANTHROPIC_API_KEY in the environment');
  if (ai.baseUrl !== 'https://api.anthropic.com') throw new Error('live AI test: AI_BASE_URL must be the real provider');
  return ai;
}

export const liveMaxUsd = (): number => {
  const raw = Number(process.env.AI_LIVE_MAX_USD ?? '0.10');
  return Number.isFinite(raw) && raw >= 0 ? raw : 0.1;
};

/** Adds one call's cost (micro-USD) to the run total; throws once the total exceeds `AI_LIVE_MAX_USD`. */
export function recordLiveSpend(costMicroUsd: bigint | number | null | undefined): number {
  const file = process.env.AI_LIVE_SPEND_FILE;
  if (!file) throw new Error('live AI test: run through vitest.ai-live.config.ts (global setup missing)');
  const total = Number(readFileSync(file, 'utf8') || '0') + Number(costMicroUsd ?? 0);
  writeFileSync(file, String(total));
  if (total / 1_000_000 > liveMaxUsd()) throw new Error(`live AI test: spend stop reached (limit ${liveMaxUsd()} USD)`);
  return total;
}

/**
 * Plain-text table on stdout. Written directly because a reporter may swallow `console.*` of a passing test; callers pass
 * only numbers and fixed labels (never a key, prompt, brief or model output).
 */
export function printTable(title: string, rows: Record<string, string | number | bigint | boolean | null | undefined>[]): void {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]!);
  const cell = (v: unknown) => (v === null || v === undefined ? '-' : String(v));
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (values: string[]) => `| ${values.map((v, i) => v.padEnd(widths[i]!)).join(' | ')} |`;
  process.stdout.write(`\n${title}\n${line(cols)}\n${line(widths.map((w) => '-'.repeat(w)))}\n${rows.map((r) => line(cols.map((c) => cell(r[c])))).join('\n')}\n`);
}
