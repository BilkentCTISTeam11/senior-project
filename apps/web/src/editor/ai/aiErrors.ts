import { isApiError } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { toErrorText } from '../../lib/errorText';

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * unknown  = the outcome is not known (network, timeout, 5xx, 429, ...): resend the SAME body and key on a schedule.
 * display  = definitive for display, nothing was charged: "Tekrar dene" still reuses the key and the resume entry stays.
 * definitive = a 4xx the user must act on; the resume entry is deleted.
 */
export type ErrorKind = 'unknown' | 'display' | 'definitive';

/** The one primary action of the error view. */
export type ErrorAction =
  | 'retry' // same key
  | 'edit' // back to the form; the changed body gets a new key
  | 'renew' // VERSION_CONFLICT after our own save: new key, current scene
  | 'reload' // the design changed elsewhere
  | 'upsell' // allowance / plan
  | 'plans' // item quota of the plan
  | 'setBudget' // BUDGET_TOO_LOW
  | 'none';

export interface AiErrorClass {
  kind: ErrorKind;
  /** The server code, `NETWORK` for a failure without a response, `UNREADABLE` for a 200 that could not be read. */
  code: string;
  status: number;
  action: ErrorAction;
  /** `AI_PROPOSAL_FAILED` reason / `QUOTA_EXCEEDED` action, when present. */
  reason?: string;
  details?: unknown;
}

/** Codes that are definitive for display although they come with a 5xx. */
const DISPLAY_CODES = new Set([
  'AI_OUTPUT_FAILED',
  'AI_TIMEOUT',
  'AI_UNAVAILABLE',
  'AI_NOT_CONFIGURED',
  'AI_BUDGET_EXCEEDED',
  'AI_PROPOSAL_INVALID',
]);

const NO_RETRY_429 = new Set(['AI_DAILY_LIMIT', 'AI_USER_BUDGET_EXCEEDED']);

const detailsOf = (details: unknown): Record<string, unknown> =>
  details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : {};

// AI-12 F4: OFF_TOPIC (the brief was not a room request; not charged) is fixed by writing a new brief.
const EDIT_REASONS = new Set(['PINNED_UNUSABLE', 'PINNED_OVER_BUDGET', 'TOO_MANY_ITEMS', 'NO_CANDIDATES', 'NOTHING_PLACED', 'OFF_TOPIC']);

export function classifyAiError(error: unknown, editorVersion: number): AiErrorClass {
  if (!isApiError(error)) return { kind: 'unknown', code: 'NETWORK', status: 0, action: 'retry' };
  const { statusCode: status, code } = error;
  const details = detailsOf(error.details);
  const base = { code, status, details: error.details };

  if (code === 'VERSION_CONFLICT') {
    const renew = details.currentVersion === editorVersion;
    return { ...base, kind: 'definitive', action: renew ? 'renew' : 'reload', reason: renew ? 'REFRESH' : undefined };
  }
  if (code === 'AI_PROPOSAL_FAILED') {
    const reason = typeof details.reason === 'string' ? details.reason : 'generic';
    if (reason === 'BUDGET_TOO_LOW') return { ...base, kind: 'definitive', action: 'setBudget', reason };
    if (reason === 'BASELINE_BLOCKED') return { ...base, kind: 'definitive', action: 'none', reason };
    if (EDIT_REASONS.has(reason)) return { ...base, kind: 'definitive', action: 'edit', reason };
    // TOO_LARGE / SAVE_RULES / RETRIES_EXHAUSTED / COST_CAP / WALL_TIME and unknown reasons: the 502/504 ones can be retried.
    return status >= 500
      ? { ...base, kind: 'display', action: 'retry', reason }
      : { ...base, kind: 'definitive', action: 'edit', reason };
  }
  if (code === 'QUOTA_EXCEEDED') {
    const action = typeof details.action === 'string' ? details.action : '';
    return {
      ...base,
      kind: 'definitive',
      action: action === 'design.place' ? 'plans' : 'upsell',
      reason: action === 'design.place' ? 'design_place' : 'ai_propose',
    };
  }
  if (code === 'FEATURE_NOT_IN_PLAN') return { ...base, kind: 'definitive', action: 'upsell' };
  // S6: the credit pool cannot pay, or the chosen mode is not in the plan: the plans CTA, nothing was charged.
  if (code === 'CREDITS_EXHAUSTED' || code === 'MODE_NOT_IN_PLAN') return { ...base, kind: 'definitive', action: 'upsell', reason: 'ai_propose' };
  if (DISPLAY_CODES.has(code)) return { ...base, kind: 'display', action: 'retry' };
  if (status === 429) {
    return NO_RETRY_429.has(code)
      ? { ...base, kind: 'definitive', action: 'none' }
      : { ...base, kind: 'unknown', action: 'retry' };
  }
  if (status >= 500 || status === 408 || code === 'AI_ABORTED') return { ...base, kind: 'unknown', action: 'retry' };
  if (code === 'AI_IDEMPOTENCY_CONFLICT') return { ...base, kind: 'definitive', action: 'edit' };
  if (code === 'SCENE_INVALID' || code === 'SCENE_ROOM_MISMATCH' || code.startsWith('SCENE_'))
    return { ...base, kind: 'definitive', action: 'reload' };
  if (code === 'NOT_FOUND' || status === 404) return { ...base, kind: 'definitive', action: 'none' };
  return { ...base, kind: 'definitive', action: 'edit' };
}

/** Every code the table in AI-06 section 7 has a sentence for (the i18n test walks this list in both languages). */
export const ERROR_CODES = [
  'NETWORK',
  'UNREADABLE',
  'VALIDATION_FAILED',
  'NOTHING_TO_PLACE',
  'SCENE_INVALID',
  'SCENE_ROOM_MISMATCH',
  'AI_PROPOSAL_INVALID',
  'PAYLOAD_TOO_LARGE',
  'IMAGE_CONSENT_REQUIRED',
  'IMAGES_NOT_ALLOWED',
  'IMAGE_INVALID',
  'IMAGE_TOO_LARGE',
  'FEATURE_NOT_IN_PLAN',
  'CREDITS_EXHAUSTED',
  'MODE_NOT_IN_PLAN',
  'MODE_UNAVAILABLE',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'VERSION_CONFLICT_REFRESH',
  'AI_IDEMPOTENCY_CONFLICT',
  'AI_BUSY',
  'AI_DAILY_LIMIT',
  'AI_USER_BUDGET_EXCEEDED',
  'AI_RATE_LIMITED',
  'RATE_LIMITED',
  'AI_ABORTED',
  'AI_REFUSAL',
  'AI_INPUT_TOO_LARGE',
  'AI_OUTPUT_FAILED',
  'AI_TIMEOUT',
  'AI_UNAVAILABLE',
  'AI_NOT_CONFIGURED',
  'AI_BUDGET_EXCEEDED',
  'AI_INTERNAL',
] as const;

export const PROPOSAL_FAILED_REASONS = [
  'BASELINE_BLOCKED',
  'PINNED_UNUSABLE',
  'PINNED_OVER_BUDGET',
  'TOO_MANY_ITEMS',
  'BUDGET_TOO_LOW',
  'NO_CANDIDATES',
  'NOTHING_PLACED',
  'TOO_LARGE',
  'SAVE_RULES',
  'RETRIES_EXHAUSTED',
  'COST_CAP',
  'WALL_TIME',
  'OFF_TOPIC',
  'generic',
] as const;

export const QUOTA_ACTIONS = ['ai_propose', 'design_place'] as const;

export interface AiErrorView extends AiErrorClass {
  text: string;
  /** For BUDGET_TOO_LOW: the minimum total the server asked for. */
  minimumTotal?: number;
}

const firstProduct = (details: unknown): { name: string; reason: string } => {
  const list = detailsOf(details).products;
  const first = Array.isArray(list) ? (list[0] as Record<string, unknown> | undefined) : undefined;
  return {
    name: String(first?.name ?? first?.productId ?? ''),
    reason: String(first?.reason ?? first?.code ?? ''),
  };
};

/** The error in the interface language (a code with details resolves through `editor.ai.proposalFailed.*` / `editor.ai.quota.*`). */
export function aiErrorView(t: T, error: unknown, klass: AiErrorClass, limit?: number | null): AiErrorView {
  const details = detailsOf(klass.details);
  const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
  if (klass.code === 'AI_PROPOSAL_FAILED') {
    const reason = klass.reason ?? 'generic';
    const minimumTotal = num(details.minimumTotal);
    const product = firstProduct(klass.details);
    const text =
      t(`editor.ai.proposalFailed.${reason}`, {
        defaultValue: '',
        min: minimumTotal !== undefined ? formatPrice(minimumTotal) : '',
        pinnedTotal: num(details.pinnedTotal) !== undefined ? formatPrice(num(details.pinnedTotal)!) : '',
        name: product.name,
        reason: product.reason,
      }) || t('editor.ai.proposalFailed.generic');
    return { ...klass, text, ...(minimumTotal !== undefined ? { minimumTotal } : {}) };
  }
  if (klass.code === 'QUOTA_EXCEEDED') {
    return {
      ...klass,
      text: t(`editor.ai.quota.${klass.reason ?? 'ai_propose'}`, { limit: limit ?? '', defaultValue: '' }) || toErrorText(t, error, 'editor.ai'),
    };
  }
  if (klass.code === 'VERSION_CONFLICT') {
    return { ...klass, text: t(`editor.ai.errors.${klass.reason === 'REFRESH' ? 'VERSION_CONFLICT_REFRESH' : 'VERSION_CONFLICT'}`) };
  }
  if (klass.code === 'NETWORK' || klass.code === 'UNREADABLE') {
    return { ...klass, text: t(`editor.ai.errors.${klass.code}`) };
  }
  if (klass.code.startsWith('SCENE_')) return { ...klass, text: t('editor.ai.errors.SCENE_INVALID') };
  if (klass.status >= 500 && klass.code === 'ERROR') return { ...klass, text: t('editor.ai.errors.NETWORK') };
  return {
    ...klass,
    text: toErrorText(t, error, 'editor.ai'),
  };
}
