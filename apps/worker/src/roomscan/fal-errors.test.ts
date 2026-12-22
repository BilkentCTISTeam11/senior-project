import { describe, expect, it } from 'vitest';
import { classifyFalFailure, FalBillingBreaker, falBillingAlertEvent, FalCallError } from './fal-errors';

/** RS-05 (PR-4): fal failure classes. Shapes: fal docs (request-level `{detail, error_type}`, model-level `{detail: [{msg, type}]}`),
 * the SDK's `ApiError {status, body}`, and the balance lock as seen in third-party client code (see fal-errors.ts). */
const apiError = (status: number, body: unknown) => Object.assign(new Error(`HTTP ${status}`), { name: 'ApiError', status, body });

describe('RS-05 classifyFalFailure', () => {
  it('balance lock / payment: 403 "Exhausted balance", 402, a 429 that talks about credits', () => {
    expect(classifyFalFailure(new FalCallError(403, { detail: 'User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing.' })))
      .toEqual({ kind: 'billing', reason: 'FAL_PAYMENT' });
    expect(classifyFalFailure(apiError(403, { detail: 'User is locked. Reason: Exhausted balance.' }))).toEqual({ kind: 'billing', reason: 'FAL_PAYMENT' });
    expect(classifyFalFailure(apiError(402, undefined))).toEqual({ kind: 'billing', reason: 'FAL_PAYMENT' });
    expect(classifyFalFailure(apiError(429, { detail: 'Insufficient credits' }))).toEqual({ kind: 'billing', reason: 'FAL_PAYMENT' });
  });

  it('quota: spend/usage limits', () => {
    expect(classifyFalFailure(apiError(403, { detail: 'Monthly spending limit exceeded' }))).toEqual({ kind: 'billing', reason: 'FAL_QUOTA' });
    expect(classifyFalFailure(apiError(402, { message: 'quota exhausted' }))).toEqual({ kind: 'billing', reason: 'FAL_QUOTA' });
    expect(classifyFalFailure(apiError(429, { detail: [{ msg: 'usage limit reached', type: 'quota_exceeded' }] }))).toEqual({ kind: 'billing', reason: 'FAL_QUOTA' });
  });

  it('access: 401 and any other 403 never succeed on retry', () => {
    expect(classifyFalFailure(apiError(401, { detail: 'Invalid key' }))).toEqual({ kind: 'billing', reason: 'FAL_AUTH' });
    expect(classifyFalFailure(apiError(403, { detail: 'Forbidden' }))).toEqual({ kind: 'billing', reason: 'FAL_AUTH' });
    expect(classifyFalFailure(new FalCallError(403, 'not json'))).toEqual({ kind: 'billing', reason: 'FAL_AUTH' });
  });

  it('not billing: a plain 429 (the SDK retries it), 422 input errors, 5xx, network errors, non-errors', () => {
    expect(classifyFalFailure(apiError(429, { detail: 'Too many requests' }))).toEqual({ kind: 'other' });
    expect(classifyFalFailure(apiError(422, { detail: [{ loc: ['body', 'image_url'], msg: 'content flagged', type: 'content_policy_violation' }] }))).toEqual({ kind: 'other' });
    expect(classifyFalFailure(apiError(500, { detail: 'internal', error_type: 'internal_server_error' }))).toEqual({ kind: 'other' });
    expect(classifyFalFailure(apiError(504, { detail: 'timeout', error_type: 'generation_timeout' }))).toEqual({ kind: 'other' });
    expect(classifyFalFailure(new TypeError('fetch failed'))).toEqual({ kind: 'other' });
    expect(classifyFalFailure(null)).toEqual({ kind: 'other' });
    expect(classifyFalFailure({ status: '403' })).toEqual({ kind: 'other' });
  });

  it('the alert event carries the enum and a count only', () => {
    expect(falBillingAlertEvent('FAL_PAYMENT', 2)).toEqual({ event: 'roomscan.fal_billing_alert', mode: 'alert', reason: 'FAL_PAYMENT', breakerTrips: 2 });
  });
});

describe('RS-05 FalBillingBreaker', () => {
  it('closed until a trip; open for the cooldown; then exactly one probe; success closes, a failed probe re-opens', () => {
    let now = 0;
    const b = new FalBillingBreaker(1000, () => now);
    expect(b.allow()).toEqual({ probe: false });
    expect(b.trip('FAL_PAYMENT')).toBe(true);
    expect(b.allow()).toBeNull();
    now = 999;
    expect(b.allow()).toBeNull();
    now = 1000;
    const probe = b.allow();
    expect(probe).toEqual({ probe: true });
    expect(b.allow()).toBeNull(); // the probe is held
    expect(b.trip('FAL_PAYMENT')).toBe(false); // the probe failed again: still open, new cooldown
    now = 1500;
    expect(b.allow()).toBeNull();
    now = 2000;
    const p2 = b.allow()!;
    b.success(p2);
    expect(b.open).toBe(false);
    expect(b.reason).toBeNull();
    expect(b.trips).toBe(2);
  });

  it('an inconclusive probe (5xx) starts a new cooldown instead of a stream of probes', () => {
    let now = 0;
    const b = new FalBillingBreaker(1000, () => now);
    b.trip('FAL_QUOTA');
    now = 1000;
    b.settled(b.allow()!);
    expect(b.open).toBe(true);
    expect(b.allow()).toBeNull();
    now = 1999;
    expect(b.allow()).toBeNull();
    now = 2000;
    expect(b.allow()).toEqual({ probe: true });
  });

  it('a call that started while closed and finishes after a trip cannot close the breaker or free the probe', () => {
    let now = 0;
    const b = new FalBillingBreaker(1000, () => now);
    const early = b.allow()!;
    b.trip('FAL_PAYMENT');
    b.success(early);
    expect(b.open).toBe(true);
    now = 1000;
    expect(b.allow()).toEqual({ probe: true });
    b.settled(early);
    expect(b.allow()).toBeNull(); // the real probe is still held
  });

  it('a probe that never settles expires after the cooldown', () => {
    let now = 0;
    const b = new FalBillingBreaker(1000, () => now);
    b.trip('FAL_AUTH');
    now = 1000;
    expect(b.allow()).toEqual({ probe: true });
    now = 1999;
    expect(b.allow()).toBeNull();
    now = 2000;
    expect(b.allow()).toEqual({ probe: true });
  });
});
