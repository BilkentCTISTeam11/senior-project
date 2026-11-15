import { describe, expect, it } from 'vitest';
import { adminAiReview, adviceOf, flawsOf, vendorAiReview, vendorBandOf, type VendorReviewFacts } from './judge-projection';
import type { JudgementRow } from './judge-store';

/** OC-08 08b-1: the one mapper and its two projections. */
const at = (minute: number) => new Date(Date.UTC(2026, 10, 14, 12, minute));
function row(over: Partial<JudgementRow> = {}): JudgementRow {
  return {
    id: 'j1', assetId: 'a1', trigger: 'AUTO', status: 'DONE', skipReason: null, failureCode: null, promptVersion: 'judge-v1', attempts: 1,
    nextAttemptAt: null, score: 34, layout: 40, detail: 30, materials: 28,
    flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }, { code: 'NOT_A_CODE', view: 'back', severity: 'major' }],
    advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }, { code: 'RESHOOT_MORE_LIGHT', params: {}, score: 34, noteTr: 'leak' }, { code: 'INVENTED', params: {} }],
    noteTr: 'Arka açık. Kişi görünüyor.', model: 'claude-opus-5-5', createdAt: at(0), finishedAt: at(1), ...over,
  };
}

const facts = (over: Partial<VendorReviewFacts> = {}): VendorReviewFacts => ({ status: 'ADMIN_REVIEW', reviewedById: null, childStatuses: [], expected: false, ...over });
const inReview = facts();

/** Every key anywhere in a JSON value. */
function keys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keys(item, into));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { into.add(key); keys(item, into); }
  return into;
}

describe('vendor projection', () => {
  it('is null when no judgement is expected', () => {
    expect(vendorAiReview([], inReview)).toBeNull();
    expect(vendorAiReview([row({ status: 'SKIPPED', skipReason: 'SUPERSEDED', score: null })], inReview)).toBeNull();
    expect(vendorAiReview([row({ status: 'FAILED', failureCode: 'AI_REFUSAL', score: null })], inReview)).toBeNull();
  });
  it('is PENDING as soon as one is expected, even when an older one is done', () => {
    expect(vendorAiReview([row({ status: 'PENDING', score: null, createdAt: at(5) }), row()], inReview)).toStrictEqual({ status: 'PENDING' });
  });
  it('from the newest DONE row: status and advice codes with their params, and nothing else', () => {
    const older = row({ id: 'j0', advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }], createdAt: at(0) });
    const newer = row({ id: 'j2', createdAt: at(10) });
    const review = vendorAiReview([older, newer], inReview);
    expect(review).toStrictEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }, { code: 'RESHOOT_MORE_LIGHT', params: {} }] });
    const json = JSON.stringify(review);
    expect([...keys(JSON.parse(json))].sort()).toEqual(['advice', 'code', 'params', 'part', 'status']);
    for (const secret of ['score', 'layout', 'detail', 'materials', 'flaws', 'HOLE', 'noteTr', 'Kişi', 'skipReason', 'failureCode', 'model', 'leak', '34']) {
      expect(json).not.toContain(secret);
    }
  });
  it('the vendor JSON of a skipped or failed row has no reason in it', () => {
    const rows = [row({ status: 'FAILED', failureCode: 'AI_PROVIDER_AUTH', createdAt: at(9) }), row({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE', createdAt: at(8) }), row()];
    const json = JSON.stringify(vendorAiReview(rows, inReview));
    expect(json).not.toMatch(/AI_PROVIDER_AUTH|EVIDENCE_GONE|failure|skip/);
  });
  it('m11: PENDING when no row exists yet but a judgement is expected; not when rows exist and none waits', () => {
    expect(vendorAiReview([], facts({ expected: true }))).toStrictEqual({ status: 'PENDING' });
    expect(vendorAiReview([row({ status: 'FAILED', failureCode: 'AI_REFUSAL', score: null })], facts({ expected: true }))).toBeNull();
    expect(vendorAiReview([row()], facts({ expected: true }))).toMatchObject({ status: 'DONE' });
  });
  it('m3, m11: nothing once an admin decided the asset or its lineage, even while a PENDING row lingers', () => {
    const pending = row({ status: 'PENDING', score: null });
    expect(vendorAiReview([pending], facts({ status: 'REJECTED', reviewedById: 'admin-1' }))).toBeNull();
    expect(vendorAiReview([pending, row()], facts({ childStatuses: ['VALIDATED'] }))).toBeNull();
    expect(vendorAiReview([], facts({ childStatuses: ['VALIDATED'], expected: true }))).toBeNull();
    // A worker rejection is not an admin decision; a child that failed decides nothing.
    expect(vendorAiReview([pending], facts({ status: 'REJECTED' }))).toStrictEqual({ status: 'PENDING' });
    expect(vendorAiReview([row()], facts({ childStatuses: ['FAILED', 'REJECTED'] }))).toMatchObject({ status: 'DONE' });
  });
  it('is nothing once the asset is approved', () => {
    expect(vendorAiReview([row()], facts({ status: 'VALIDATED' }))).toBeNull();
    expect(vendorAiReview([row({ status: 'PENDING', score: null })], facts({ status: 'VALIDATED' }))).toBeNull();
  });
});

describe('08b-2: the vendor\'s three-step band', () => {
  const LIMITS = { reshootBelow: 45, goodFrom: 70 };
  it('is absent while no limits are set: the vendor sees the advice only', () => {
    const advice = [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }, { code: 'RESHOOT_MORE_LIGHT', params: {} }];
    for (const review of [vendorAiReview([row()], inReview), vendorAiReview([row()], inReview, null)]) {
      // Strict: a `band: undefined` would pass toEqual.
      expect(review).toStrictEqual({ status: 'DONE', advice });
      expect(review).not.toHaveProperty('band');
    }
    expect(vendorBandOf([row()], inReview, null)).toBeNull();
    expect(adminAiReview([row()], 'ON')?.result?.band).toBeNull();
  });
  it('with limits, DONE carries one of three steps and still no number', () => {
    expect(vendorAiReview([row({ score: 34 })], inReview, LIMITS)).toMatchObject({ status: 'DONE', band: 'RESHOOT' });
    expect(vendorAiReview([row({ score: 45 })], inReview, LIMITS)).toMatchObject({ band: 'NEEDS_WORK' });
    expect(vendorAiReview([row({ score: 69 })], inReview, LIMITS)).toMatchObject({ band: 'NEEDS_WORK' });
    expect(vendorAiReview([row({ score: 70 })], inReview, LIMITS)).toMatchObject({ band: 'GOOD' });
    const review = vendorAiReview([row({ score: 34 })], inReview, LIMITS);
    const json = JSON.stringify(review);
    expect([...keys(JSON.parse(json))].sort()).toEqual(['advice', 'band', 'code', 'params', 'part', 'status']);
    for (const secret of ['score', 'layout', 'detail', 'materials', 'flaws', 'HOLE', 'noteTr', 'Kişi', 'model', '34', '45', '70', 'reshootBelow', 'goodFrom']) expect(json).not.toContain(secret);
  });
  it('comes from the newest DONE row, and never appears beside PENDING, nothing or a decided asset', () => {
    const older = row({ id: 'j0', score: 90, createdAt: at(0) });
    expect(vendorAiReview([older, row({ id: 'j2', score: 20, createdAt: at(10) })], inReview, LIMITS)).toMatchObject({ band: 'RESHOOT' });
    expect(vendorAiReview([older, row({ id: 'j3', status: 'PENDING', score: null, createdAt: at(11) })], inReview, LIMITS)).toStrictEqual({ status: 'PENDING' });
    expect(vendorAiReview([older], facts({ status: 'VALIDATED' }), LIMITS)).toBeNull();
    expect(vendorAiReview([row({ status: 'FAILED', failureCode: 'AI_REFUSAL', score: null })], inReview, LIMITS)).toBeNull();
  });
  it('a DONE row without a score gets no band', () => {
    const review = vendorAiReview([row({ score: null })], inReview, LIMITS);
    expect(review).toMatchObject({ status: 'DONE' });
    expect(review).not.toHaveProperty('band');
  });
  it('the admin sees the band the vendor is shown', () => {
    const band = vendorBandOf([row({ score: 34 })], inReview, LIMITS);
    expect(band).toBe('RESHOOT');
    expect(adminAiReview([row({ score: 34 })], 'ON', band)?.result).toMatchObject({ score: 34, band: 'RESHOOT' });
    expect(vendorBandOf([row({ score: 88 })], inReview, LIMITS)).toBe('GOOD');
  });
  it('and none where the vendor sees none: a newer row waits, or an admin decided the lineage', () => {
    const done = row({ id: 'j1', score: 34 });
    const pending = row({ id: 'j2', status: 'PENDING', trigger: 'ADMIN', score: null, createdAt: at(10) });
    // An older DONE under a newer PENDING: the vendor sees PENDING, so the admin's result has a score and no band.
    expect(vendorAiReview([done, pending], inReview, LIMITS)).toStrictEqual({ status: 'PENDING' });
    expect(vendorBandOf([done, pending], inReview, LIMITS)).toBeNull();
    expect(adminAiReview([done, pending], 'ON', vendorBandOf([done, pending], inReview, LIMITS))?.result).toMatchObject({ judgementId: 'j1', score: 34, band: null });
    // Approved, rejected by an admin, or decided through an approved repair child: the vendor sees nothing.
    for (const decided of [facts({ status: 'VALIDATED' }), facts({ status: 'REJECTED', reviewedById: 'admin-1' }), facts({ childStatuses: ['VALIDATED'] })]) {
      expect(vendorAiReview([done], decided, LIMITS)).toBeNull();
      expect(vendorBandOf([done], decided, LIMITS)).toBeNull();
    }
    // No DONE row, or one without a score.
    expect(vendorBandOf([], inReview, LIMITS)).toBeNull();
    expect(vendorBandOf([row({ score: null })], inReview, LIMITS)).toBeNull();
  });
});

describe('admin projection', () => {
  it('the newest row\'s state with the newest DONE answer: scores, flaws, advice, note', () => {
    const review = adminAiReview([row({ id: 'j1' }), row({ id: 'j2', status: 'PENDING', trigger: 'ADMIN', score: null, attempts: 1, failureCode: 'AI_TIMEOUT', createdAt: at(10) })], 'ON');
    expect(review).toMatchObject({
      judgementId: 'j2', status: 'PENDING', trigger: 'ADMIN', failureCode: 'AI_TIMEOUT', waiting: null,
      result: { judgementId: 'j1', score: 34, layout: 40, detail: 30, materials: 28, noteTr: 'Arka açık. Kişi görünüyor.', flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }] },
    });
    expect(review?.result?.advice).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }, { code: 'RESHOOT_MORE_LIGHT', params: {} }]);
  });
  it('names skip and failure reasons', () => {
    expect(adminAiReview([row({ status: 'SKIPPED', skipReason: 'SUPERSEDED', score: null })], 'ON')).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPERSEDED', result: null });
    expect(adminAiReview([row({ status: 'FAILED', failureCode: 'AI_REFUSAL', score: null })], 'ON')).toMatchObject({ status: 'FAILED', failureCode: 'AI_REFUSAL', result: null });
  });
  it('says "waiting: budget" for a PENDING row held by a ceiling, and "off" while the judge cannot work', () => {
    const pending = row({ status: 'PENDING', score: null });
    expect(adminAiReview([{ ...pending, failureCode: 'AI_BUDGET_EXCEEDED' }], 'ON')?.waiting).toBe('BUDGET');
    expect(adminAiReview([{ ...pending, failureCode: 'VENDOR_BUDGET' }], 'ON')?.waiting).toBe('BUDGET');
    expect(adminAiReview([pending], 'BUDGET_ZERO')?.waiting).toBe('BUDGET');
    expect(adminAiReview([pending], 'DISABLED')?.waiting).toBe('OFF');
    expect(adminAiReview([pending], 'ON')?.waiting).toBeNull();
    expect(adminAiReview([row()], 'DISABLED')?.waiting).toBeNull();
  });
  it('is null without rows', () => {
    expect(adminAiReview([], 'ON')).toBeNull();
  });
});

describe('stored codes are rebuilt from the lists', () => {
  it('drops unknown codes, views, severities and parts', () => {
    expect(adviceOf([{ code: 'ADD_CLOSEUP', params: { part: 'WHEEL' } }, 'x', null, { code: 'ADD_CLOSEUP', params: { part: 'LEG', extra: 1 } }]))
      .toEqual([{ code: 'ADD_CLOSEUP', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'LEG' } }]);
    expect(flawsOf([{ code: 'HOLE', view: 'inside', severity: 'major' }, { code: 'HOLE', view: 'top', severity: 'huge' }, { code: 'HOLE', view: 'top', severity: 'minor' }]))
      .toEqual([{ code: 'HOLE', view: 'top', severity: 'minor' }]);
    expect(adviceOf({ not: 'an array' })).toEqual([]);
  });
});

describe('OC-11 A: the hold in the vendor projection', () => {
  const held = facts({ hold: { reason: 'LOW_SCORE' } });
  it('carries the reason code beside the advice, never a score or a flaw', () => {
    const review = vendorAiReview([row()], held);
    expect(review).toStrictEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }, { code: 'RESHOOT_MORE_LIGHT', params: {} }], hold: { reason: 'LOW_SCORE' } });
    expect([...keys(review)].sort()).toEqual(['advice', 'code', 'hold', 'params', 'part', 'reason', 'status']);
  });
  it('a row waiting behind a held judgement does not hide the hold; a lineage decided or out of review shows none', () => {
    expect(vendorAiReview([row({ status: 'PENDING', score: null, createdAt: at(5) }), row()], held)).toMatchObject({ status: 'DONE', hold: { reason: 'LOW_SCORE' } });
    expect(vendorAiReview([row()], facts({ status: 'VALIDATED', hold: { reason: 'LOW_SCORE' } }))).toBeNull();
    expect(vendorAiReview([row()], facts({ status: 'REJECTED', hold: { reason: 'LOW_SCORE' } }))).not.toHaveProperty('hold');
    // Without a DONE row there is nothing to tell (a hold is always written from one).
    expect(vendorAiReview([row({ status: 'PENDING', score: null })], held)).toStrictEqual({ status: 'PENDING' });
    // An unknown reason is dropped.
    expect(vendorAiReview([row()], facts({ hold: { reason: 'OTHER' } as never }))).not.toHaveProperty('hold');
  });
});
