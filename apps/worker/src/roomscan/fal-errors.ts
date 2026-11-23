/**
 * RS-05 (PR-4): fal failures that no retry can fix (balance, quota, access), and the latch that stops paid calls after one.
 *
 * What fal documents (checked 2026-11-23):
 *  - fal FAQ (https://fal.ai/docs/documentation/model-apis/faq.md): "When your credit balance drops below your account's lock threshold,
 *    your account is locked" and "API requests will be rejected"; adding credits unlocks it. No status code is given.
 *  - fal error reference (https://fal.ai/docs/documentation/model-apis/errors.md): request-level errors are a flat `{ detail: string,
 *    error_type }` (also in the `X-Fal-Error-Type` header); model-level errors are `{ detail: [{ loc, msg, type, url }] }`. It lists
 *    400/422/499/5xx only. 401/402/403/429 and billing are not documented there.
 *  - fal's JS SDK (@fal-ai/client, libs/client/src/response.ts, retry.ts): a non-2xx answer throws `ApiError { status, body }`; the SDK
 *    itself retries 429/502/503/504 (so 429 is treated here as a rate limit, not a billing failure).
 *  - The balance lock as seen by clients is HTTP 403 with `detail` "User is locked. Reason: Exhausted balance. …": this shape is from
 *    third-party code handling fal (e.g. GitHub smontlouis/bible-strong `apps/world/scripts/benchmark-sam3.mjs` checks
 *    `status === 403 && body.detail.includes('Exhausted balance')`), NOT from fal's docs. 402 is not documented by fal; it is treated as a
 *    payment failure because that is what the status means.
 * So the classifier is deliberately broad on the billing side: a 401/402/403 never succeeds on retry, whatever its text.
 * Reasons are a fixed enum; fal's body text never reaches a log, a metric or a room.
 */
export type FalBillingReason = 'FAL_PAYMENT' | 'FAL_QUOTA' | 'FAL_AUTH';
export const FAL_BILLING_REASONS: readonly FalBillingReason[] = ['FAL_PAYMENT', 'FAL_QUOTA', 'FAL_AUTH'];

export type FalFailure = { kind: 'billing'; reason: FalBillingReason } | { kind: 'other' };

/** What a fal generator throws on a non-2xx answer (same shape as the SDK's `ApiError`: `status` + parsed `body`). */
export class FalCallError extends Error {
  constructor(readonly status: number, readonly body: unknown, readonly errorType?: string) {
    super(`fal call failed: HTTP ${status}`);
    this.name = 'FalCallError';
  }
}

const PAYMENT = /exhausted balance|user is locked|account is locked|insufficient (?:balance|credit|credits|funds)|out of credits?|top ?up|payment required|billing/i;
const QUOTA = /quota|spend(?:ing)? limit|usage limit|budget|limit exceeded|monthly limit/i;

/** All human-readable text of an error body (fal's `detail` string or `[{msg}]`, `message`, `error`, `error_type`), for matching only. */
function bodyText(body: unknown, errorType?: string): string {
  const parts: string[] = [];
  const add = (v: unknown) => { if (typeof v === 'string') parts.push(v.slice(0, 500)); };
  add(errorType);
  if (typeof body === 'string') add(body);
  else if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    add(b.detail); add(b.message); add(b.error); add(b.error_type);
    if (Array.isArray(b.detail)) for (const d of b.detail.slice(0, 10)) if (d && typeof d === 'object') { add((d as Record<string, unknown>).msg); add((d as Record<string, unknown>).type); }
    if (b.error && typeof b.error === 'object') add((b.error as Record<string, unknown>).message);
  }
  return parts.join(' | ');
}

/** Status of a thrown value: our FalCallError, the SDK's ApiError, or anything with a numeric `status`. */
function statusOf(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const s = (err as { status?: unknown }).status;
  return typeof s === 'number' && Number.isInteger(s) ? s : null;
}

export function classifyFalFailure(err: unknown): FalFailure {
  const status = statusOf(err);
  if (status === null) return { kind: 'other' };
  const e = err as { body?: unknown; errorType?: string };
  const text = bodyText(e.body, e.errorType);
  if (status === 402) return { kind: 'billing', reason: QUOTA.test(text) && !PAYMENT.test(text) ? 'FAL_QUOTA' : 'FAL_PAYMENT' };
  if (status === 401) return { kind: 'billing', reason: 'FAL_AUTH' };
  if (status === 403) return { kind: 'billing', reason: PAYMENT.test(text) ? 'FAL_PAYMENT' : QUOTA.test(text) ? 'FAL_QUOTA' : 'FAL_AUTH' };
  // A plain 429 is a rate limit (fal queues over-concurrency requests; the SDK retries 429): not billing. A 429 that says quota or
  // balance is.
  if (status === 429) return PAYMENT.test(text) ? { kind: 'billing', reason: 'FAL_PAYMENT' } : QUOTA.test(text) ? { kind: 'billing', reason: 'FAL_QUOTA' } : { kind: 'other' };
  return { kind: 'other' };
}

/** A permission to make one paid call; `probe` marks the single call allowed through an open breaker after its cooldown. */
export interface BreakerTicket {
  probe: boolean;
}

/**
 * Process-wide latch for paid fal calls, shared by every room session of a worker. After a billing failure it stays OPEN for
 * `cooldownMs` (no paid call at all); then it lets exactly ONE probe call through (half-open). Only the probe's own result moves it:
 *  - success (fal answered 2xx, even with an unusable model) closes it;
 *  - another billing failure re-opens it for a new cooldown;
 *  - an inconclusive probe (5xx, network) also starts a new cooldown, so a flaky fal never turns into one probe after another.
 * Results of calls that started while it was closed and finish after a trip are ignored (they cannot close it or free the probe).
 * A probe that never settles expires after `cooldownMs` (a hung call cannot block paid calls forever).
 * So a locked account costs at most one call per cooldown, never a loop. Each session also latches itself (room-session.ts).
 */
export class FalBillingBreaker {
  private openedAt: number | null = null;
  private probeAt: number | null = null;
  reason: FalBillingReason | null = null;
  trips = 0;

  constructor(readonly cooldownMs = 30 * 60_000, private readonly now: () => number = Date.now) {}

  /** May a paid call start now? Returns its ticket, or null. */
  allow(): BreakerTicket | null {
    if (this.openedAt === null) return { probe: false };
    const t = this.now();
    if (this.probeAt !== null && t - this.probeAt < this.cooldownMs) return null;
    if (t - this.openedAt < this.cooldownMs) return null;
    this.probeAt = t;
    return { probe: true };
  }

  get open(): boolean {
    return this.openedAt !== null;
  }

  /** fal answered (2xx). Closes the breaker only for the probe; a closed-era call finishing late changes nothing. */
  success(ticket: BreakerTicket) {
    if (!ticket.probe || this.probeAt === null) return;
    this.openedAt = null;
    this.probeAt = null;
    this.reason = null;
  }

  /** A call failed without a billing reason. For the probe: inconclusive, so a new cooldown starts. */
  settled(ticket: BreakerTicket) {
    if (!ticket.probe || this.probeAt === null) return;
    this.openedAt = this.now();
    this.probeAt = null;
  }

  /** A billing failure (any call): opens, or re-opens for a new cooldown. Returns true when it was closed before. */
  trip(reason: FalBillingReason): boolean {
    const wasClosed = this.openedAt === null;
    this.openedAt = this.now();
    this.probeAt = null;
    this.reason = reason;
    this.trips++;
    return wasClosed;
  }
}

/** The alert log line: one per session latch. Counts and the reason only. */
export function falBillingAlertEvent(reason: FalBillingReason, breakerTrips: number): Record<string, unknown> {
  return { event: 'roomscan.fal_billing_alert', mode: 'alert', reason, breakerTrips };
}
