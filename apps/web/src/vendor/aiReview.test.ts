import { describe, expect, it } from 'vitest';
import { AI_REVIEW_PENDING_BOUND_MS, aiReviewAwaited, vendorAiReviewOf } from './aiReview';
import { vendorAssetsPollInterval } from './products.api';

const NOW = Date.parse('2026-11-15T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const asset = (status: string, aiReview: unknown, createdAt = ago(1)) => ({ status: status as 'ADMIN_REVIEW', aiReview, createdAt });

describe('vendorAiReviewOf (OC-00 rule 12)', () => {
  it('keeps status, advice and band, and nothing else a response might carry', () => {
    const wire = { status: 'DONE', advice: [{ code: 'MORE_LIGHT', params: {} }], band: 'GOOD', score: 34, flaws: [{ code: 'HOLE' }], noteTr: 'gizli', model: 'm', promptVersion: 'p', limits: [50, 70] };
    expect(vendorAiReviewOf(wire)).toEqual({ status: 'DONE', advice: wire.advice, band: 'GOOD' });
    expect(Object.keys(vendorAiReviewOf(wire)!).sort()).toEqual(['advice', 'band', 'status']);
    expect(vendorAiReviewOf({ status: 'PENDING', waiting: 'BUDGET', nextAttemptAt: 'x', failureCode: 'AI_BUDGET_EXCEEDED' })).toEqual({ status: 'PENDING' });
  });

  it.each([null, undefined, 'DONE', 7, [], {}, { status: 'FAILED' }, { status: 'SKIPPED' }, { status: 'done' }])('%j is no review', (value) => {
    expect(vendorAiReviewOf(value)).toBeNull();
  });
});

describe('aiReviewAwaited: the bound is the version\'s age', () => {
  it('true only for a PENDING review of a version younger than 30 minutes', () => {
    expect(AI_REVIEW_PENDING_BOUND_MS).toBe(30 * 60_000);
    expect(aiReviewAwaited({ aiReview: { status: 'PENDING' }, createdAt: ago(29) }, NOW)).toBe(true);
    expect(aiReviewAwaited({ aiReview: { status: 'PENDING' }, createdAt: ago(30) }, NOW)).toBe(false);
    expect(aiReviewAwaited({ aiReview: { status: 'PENDING' }, createdAt: ago(60 * 24 * 20) }, NOW)).toBe(false);
    expect(aiReviewAwaited({ aiReview: { status: 'DONE', advice: [] }, createdAt: ago(1) }, NOW)).toBe(false);
    expect(aiReviewAwaited({ aiReview: null, createdAt: ago(1) }, NOW)).toBe(false);
    expect(aiReviewAwaited({ createdAt: ago(1) }, NOW)).toBe(false);
    expect(aiReviewAwaited({ aiReview: { status: 'PENDING' }, createdAt: 'not a date' }, NOW)).toBe(false);
  });
});

describe('vendorAssetsPollInterval (OC-09 D6)', () => {
  it('no polling without data, without assets, or when nothing is awaited', () => {
    expect(vendorAssetsPollInterval(undefined, NOW, NOW)).toBe(false);
    expect(vendorAssetsPollInterval([], NOW, NOW)).toBe(false);
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', null), asset('VALIDATED', { status: 'DONE', advice: [] })], NOW, NOW)).toBe(false);
  });

  it('2.5 s while the worker moves a version, as before', () => {
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING']) expect(vendorAssetsPollInterval([asset(status, null)], NOW, NOW)).toBe(2500);
    expect(vendorAssetsPollInterval([asset('CONVERTING', { status: 'PENDING' }), asset('ADMIN_REVIEW', { status: 'PENDING' })], NOW, NOW - 600_000)).toBe(2500);
  });

  it('while tips are awaited: every 10 s for the first two minutes on the page, then every 30 s', () => {
    const list = [asset('ADMIN_REVIEW', { status: 'PENDING' })];
    expect(vendorAssetsPollInterval(list, NOW, NOW)).toBe(10_000);
    expect(vendorAssetsPollInterval(list, NOW, NOW - 119_000)).toBe(10_000);
    expect(vendorAssetsPollInterval(list, NOW, NOW - 120_000)).toBe(30_000);
    expect(vendorAssetsPollInterval(list, NOW, NOW - 3_600_000)).toBe(30_000);
  });

  it('stops at the version\'s age of 30 minutes, however long the page has been open; any awaited version keeps it on', () => {
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', { status: 'PENDING' }, ago(29))], NOW, NOW)).toBe(10_000);
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', { status: 'PENDING' }, ago(31))], NOW, NOW)).toBe(false);
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', { status: 'PENDING' }, ago(31)), asset('ADMIN_REVIEW', { status: 'PENDING' }, ago(5))], NOW, NOW - 300_000)).toBe(30_000);
    // A review that is done, failed or gone never polls.
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', { status: 'DONE', advice: [] })], NOW, NOW)).toBe(false);
  });
});
