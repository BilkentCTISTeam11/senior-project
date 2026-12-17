import { describe, expect, it } from 'vitest';
import { CONSENT_GONE_CODE as SWEEP_CODE, CONSENT_GONE_REJECTION as SWEEP_REJECTION } from './accept.sweep';
import { CONSENT_GONE_CODE, CONSENT_GONE_REJECTION, turnedDownCauseOf } from './turned-down';

/** The worker's `issueReason` (apps/worker/src/reason.ts), as it writes it. */
const workerReason = (issues: { code: string; message: string; params?: Record<string, number | string> }[]): string =>
  JSON.stringify({ issues: issues.map((i) => ({ code: i.code, params: i.params ?? {} })), text: issues.map((i) => i.message).join(' ') });

const rejected = (over: Partial<Parameters<typeof turnedDownCauseOf>[0]> = {}) => ({
  status: 'REJECTED', reviewedAt: null, reviewedById: null, rejectionReason: null, ...over,
});

describe('turnedDownCauseOf (rule 23 (a))', () => {
  it('an admin\'s rejection (reviewed_at and reviewed_by_id set) is TEAM, whatever the note says', () => {
    const reviewed = { reviewedAt: new Date('2026-11-15T10:00:00Z'), reviewedById: 'admin-1' };
    expect(turnedDownCauseOf(rejected({ ...reviewed, rejectionReason: 'Bacaklar eksik.' }))).toBe('TEAM');
    // A note that looks like the sweep's or the worker's is still the team's.
    expect(turnedDownCauseOf(rejected({ ...reviewed, rejectionReason: CONSENT_GONE_REJECTION }))).toBe('TEAM');
    expect(turnedDownCauseOf(rejected({ ...reviewed, rejectionReason: workerReason([{ code: 'TOO_MANY_TRIANGLES', message: 'x' }]) }))).toBe('TEAM');
    // The reviewer's account deleted (reviewed_by_id set null): the review date still says it.
    expect(turnedDownCauseOf(rejected({ reviewedAt: reviewed.reviewedAt, rejectionReason: 'x' }))).toBe('TEAM');
  });

  it('the accept sweep\'s system rejection (no reviewed_at, its exact reason) is CONSENT_GONE', () => {
    expect(turnedDownCauseOf(rejected({ rejectionReason: CONSENT_GONE_REJECTION }))).toBe('CONSENT_GONE');
    // The sweep still exports the same constants it writes.
    expect(SWEEP_REJECTION).toBe(CONSENT_GONE_REJECTION);
    expect(SWEEP_CODE).toBe(CONSENT_GONE_CODE);
    expect(CONSENT_GONE_REJECTION).toContain(`(${CONSENT_GONE_CODE})`);
  });

  it('the worker\'s automatic file checks (no reviewed_at, its issue JSON) are CHECKS, a validation issue and a conversion error alike', () => {
    expect(turnedDownCauseOf(rejected({ rejectionReason: workerReason([{ code: 'TOO_MANY_TRIANGLES', message: 'Too many.', params: { triangles: 5 } }]) }))).toBe('CHECKS');
    expect(turnedDownCauseOf(rejected({ rejectionReason: workerReason([{ code: 'GLB_INVALID', message: 'Not a GLB.' }, { code: 'SCALE_MISMATCH', message: 'Size.' }]) }))).toBe('CHECKS');
  });

  it('anything else is null (the neutral MODEL_TURNED_DOWN): no reason, free text without a review, JSON that is not the worker\'s', () => {
    expect(turnedDownCauseOf(rejected())).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: 'Some text.' }))).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: '{"issues":[]}' }))).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: '{"issues":[{"params":{}}]}' }))).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: '{"text":"x"}' }))).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: '{not json' }))).toBeNull();
    expect(turnedDownCauseOf(rejected({ rejectionReason: `${CONSENT_GONE_REJECTION} ` }))).toBeNull();
  });

  it('an asset that is not REJECTED has no cause, whatever its row says', () => {
    for (const status of ['PENDING', 'ADMIN_REVIEW', 'VALIDATED', 'FAILED']) {
      expect(turnedDownCauseOf(rejected({ status, reviewedAt: new Date(), reviewedById: 'admin-1', rejectionReason: CONSENT_GONE_REJECTION })), status).toBeNull();
    }
  });
});
