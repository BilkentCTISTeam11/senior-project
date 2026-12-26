import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { ApiError } from '../../api/client';
import { aiErrorView, classifyAiError, ERROR_CODES, PROPOSAL_FAILED_REASONS, QUOTA_ACTIONS } from './aiErrors';

const err = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'x', details });
const kind = (e: unknown, version = 5) => classifyAiError(e, version);

describe('classifyAiError', () => {
  it('unknown outcomes: network, unreadable body, 5xx, gateways, 429s, abort', () => {
    expect(kind(new TypeError('Failed to fetch'))).toMatchObject({ kind: 'unknown', code: 'NETWORK' });
    expect(kind(new SyntaxError('Unexpected token <'))).toMatchObject({ kind: 'unknown' });
    for (const [status, code] of [[500, 'AI_INTERNAL'], [502, 'ERROR'], [504, 'ERROR'], [524, 'ERROR'], [429, 'AI_BUSY'], [429, 'AI_RATE_LIMITED'], [429, 'RATE_LIMITED'], [408, 'AI_ABORTED']] as const) {
      expect(kind(err(status, code)).kind, `${status} ${code}`).toBe('unknown');
    }
  });

  it('definitive for display (retry with the same key): provider failures', () => {
    for (const [status, code] of [[502, 'AI_OUTPUT_FAILED'], [504, 'AI_TIMEOUT'], [503, 'AI_UNAVAILABLE'], [503, 'AI_NOT_CONFIGURED'], [503, 'AI_BUDGET_EXCEEDED']] as const) {
      expect(kind(err(status, code))).toMatchObject({ kind: 'display', action: 'retry' });
    }
    expect(kind(err(504, 'AI_PROPOSAL_FAILED', { reason: 'WALL_TIME' }))).toMatchObject({ kind: 'display', action: 'retry' });
  });

  it('definitive 4xx: the user must act', () => {
    expect(kind(err(400, 'VALIDATION_FAILED'))).toMatchObject({ kind: 'definitive', action: 'edit' });
    expect(kind(err(429, 'AI_DAILY_LIMIT', { limit: 10 }))).toMatchObject({ kind: 'definitive', action: 'none' });
    expect(kind(err(429, 'AI_USER_BUDGET_EXCEEDED'))).toMatchObject({ kind: 'definitive' });
    expect(kind(err(403, 'FEATURE_NOT_IN_PLAN'))).toMatchObject({ action: 'upsell' });
    expect(kind(err(403, 'CREDITS_EXHAUSTED', { needed: 2, total: 1 }))).toMatchObject({ kind: 'definitive', action: 'upsell', reason: 'ai_propose' });
    expect(kind(err(403, 'MODE_NOT_IN_PLAN'))).toMatchObject({ kind: 'definitive', action: 'upsell' });
    expect(kind(err(400, 'MODE_UNAVAILABLE'))).toMatchObject({ kind: 'definitive', action: 'edit' });
    expect(kind(err(403, 'QUOTA_EXCEEDED', { action: 'ai.propose' }))).toMatchObject({ action: 'upsell', reason: 'ai_propose' });
    expect(kind(err(403, 'QUOTA_EXCEEDED', { action: 'design.place' }))).toMatchObject({ action: 'plans', reason: 'design_place' });
    expect(kind(err(422, 'AI_REFUSAL'))).toMatchObject({ kind: 'definitive' });
    expect(kind(err(422, 'AI_PROPOSAL_FAILED', { reason: 'BUDGET_TOO_LOW', minimumTotal: 9000 }))).toMatchObject({ action: 'setBudget' });
    expect(kind(err(422, 'AI_PROPOSAL_FAILED', { reason: 'BASELINE_BLOCKED' }))).toMatchObject({ action: 'none' });
    // AI-12 F4: an off-topic brief is definitive and needs a new brief (not charged, so no retry with the same input).
    expect(kind(err(422, 'AI_PROPOSAL_FAILED', { reason: 'OFF_TOPIC' }))).toMatchObject({ kind: 'definitive', action: 'edit', reason: 'OFF_TOPIC' });
  });

  it('VERSION_CONFLICT: our own save renews, anything else reloads', () => {
    expect(kind(err(409, 'VERSION_CONFLICT', { currentVersion: 5 }), 5)).toMatchObject({ action: 'renew' });
    expect(kind(err(409, 'VERSION_CONFLICT', { currentVersion: 7 }), 5)).toMatchObject({ action: 'reload' });
  });
});

describe('error copy', () => {
  type Locale = { editor: { ai: Record<string, Record<string, string>> } };
  const locales = { tr: tr as unknown as Locale, en: en as unknown as Locale };
  const dict = (root: Locale) => root.editor.ai;

  it('every code of the table has a tr and an en sentence', () => {
    for (const root of [locales.tr, locales.en]) {
      for (const code of ERROR_CODES) expect(dict(root).errors![code], code).toBeTruthy();
      for (const reason of PROPOSAL_FAILED_REASONS) expect(dict(root).proposalFailed![reason], reason).toBeTruthy();
      for (const action of QUOTA_ACTIONS) expect(dict(root).quota![action], action).toBeTruthy();
    }
  });

  it('AI_PROPOSAL_FAILED reasons resolve through proposalFailed.*, with a generic fallback', () => {
    const t = (key: string, options?: Record<string, unknown>) => {
      const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tr as unknown);
      return typeof value === 'string' ? value.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options?.[name] ?? '')) : (options?.defaultValue as string | undefined) ?? key;
    };
    const budget = err(422, 'AI_PROPOSAL_FAILED', { reason: 'BUDGET_TOO_LOW', minimumTotal: 12000 });
    const view = aiErrorView(t, budget, classifyAiError(budget, 1));
    expect(view.text).toContain('En az');
    expect(view.minimumTotal).toBe(12000);
    const odd = err(422, 'AI_PROPOSAL_FAILED', { reason: 'SOMETHING_NEW' });
    expect(aiErrorView(t, odd, classifyAiError(odd, 1)).text).toBe(dict(locales.tr).proposalFailed!.generic);
    const quota = err(403, 'QUOTA_EXCEEDED', { action: 'ai.propose' });
    expect(aiErrorView(t, quota, classifyAiError(quota, 1)).text).toBe(dict(locales.tr).quota!.ai_propose);
  });

  it.each([['tr', tr], ['en', en]] as const)('%s: a crashed solver and a timed-out proposal read differently', (_lang, locale) => {
    const t = (key: string) => String(key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale as unknown) ?? '');
    const text = (error: unknown) => aiErrorView(t, error, classifyAiError(error, 1)).text;
    const root = locale as unknown as Locale;
    expect(text(err(503, 'AI_UNAVAILABLE'))).toBe(dict(root).errors!.AI_UNAVAILABLE);
    expect(text(err(504, 'AI_PROPOSAL_FAILED', { reason: 'WALL_TIME' }))).toBe(dict(root).proposalFailed!.WALL_TIME);
    expect(dict(root).errors!.AI_UNAVAILABLE).not.toBe(dict(root).proposalFailed!.WALL_TIME);
  });
});

describe('editor.ai locale files', () => {
  const flatten = (node: unknown, prefix = ''): Record<string, string> =>
    typeof node === 'string'
      ? { [prefix]: node }
      : Object.entries(node as object).reduce((acc, [key, value]) => ({ ...acc, ...flatten(value, prefix ? `${prefix}.${key}` : key) }), {});
  const trFlat = flatten((tr as unknown as { editor: { ai: unknown } }).editor.ai);
  const enFlat = flatten((en as unknown as { editor: { ai: unknown } }).editor.ai);
  const vars = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

  it('tr and en have identical key sets', () => {
    expect(Object.keys(enFlat).sort()).toEqual(Object.keys(trFlat).sort());
  });

  it('every {{var}} set is equal between tr and en', () => {
    for (const key of Object.keys(trFlat)) expect(vars(enFlat[key]!), key).toEqual(vars(trFlat[key]!));
  });

  it('no en value is a copy of its tr value (numbers and variables aside)', () => {
    const same = Object.keys(trFlat).filter((key) => {
      const text = trFlat[key]!.replace(/\{\{\w+\}\}/g, '').replace(/[^\p{L}]/gu, '');
      return text.length > 0 && trFlat[key] === enFlat[key];
    });
    expect(same).toEqual([]);
  });
});
