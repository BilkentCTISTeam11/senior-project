// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { AI_REVIEW_PENDING_BOUND_MS, aiReviewHeld, aiReviewPendingAge, aiReviewPollInterval, vendorAiReviewOf } from './aiReview';
import { useVendorAssets, vendorAssetsPollInterval } from './products.api';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-11-15T12:00:00.000Z');
const ago = (minutes: number, from = NOW) => new Date(from - minutes * 60_000).toISOString();
const asset = (status: string, aiReview: unknown, createdAt = ago(1)) => ({ status: status as 'ADMIN_REVIEW', aiReview, createdAt });
const PENDING = { status: 'PENDING' };

describe('vendorAiReviewOf (OC-00 rule 12)', () => {
  it('keeps status, advice and band, and nothing else a response might carry', () => {
    const wire = { status: 'DONE', advice: [{ code: 'MORE_LIGHT', params: {} }], band: 'GOOD', score: 34, flaws: [{ code: 'HOLE' }], noteTr: 'gizli', model: 'm', promptVersion: 'p', limits: [50, 70] };
    expect(vendorAiReviewOf(wire)).toEqual({ status: 'DONE', advice: wire.advice, band: 'GOOD', held: false });
    expect(Object.keys(vendorAiReviewOf(wire)!).sort()).toEqual(['advice', 'band', 'held', 'status']);
    expect(vendorAiReviewOf({ status: 'PENDING', waiting: 'BUDGET', nextAttemptAt: 'x', failureCode: 'AI_BUDGET_EXCEEDED' })).toEqual({ status: 'PENDING' });
  });

  it('OC-11 A: `held` only for the LOW_SCORE hold; the hold\'s other fields are never kept', () => {
    expect(vendorAiReviewOf({ status: 'DONE', advice: [], hold: { reason: 'LOW_SCORE', score: 48 } })).toEqual({ status: 'DONE', advice: [], band: undefined, held: true });
    for (const hold of [null, 'LOW_SCORE', { reason: 'OTHER' }, [], {}]) expect(vendorAiReviewOf({ status: 'DONE', advice: [], hold })).toMatchObject({ held: false });
    expect(aiReviewHeld({ status: 'DONE', advice: [], hold: { reason: 'LOW_SCORE' } })).toBe(true);
    expect(aiReviewHeld({ status: 'PENDING', hold: { reason: 'LOW_SCORE' } })).toBe(false);
  });

  it.each([null, undefined, 'DONE', 7, [], {}, { status: 'FAILED' }, { status: 'SKIPPED' }, { status: 'done' }])('%j is no review', (value) => {
    expect(vendorAiReviewOf(value)).toBeNull();
  });
});

describe('aiReviewPendingAge and aiReviewPollInterval: by the version\'s age', () => {
  it('the age of a version whose review is PENDING; null otherwise; an unreadable date counts as old', () => {
    expect(aiReviewPendingAge({ aiReview: PENDING, createdAt: ago(29) }, NOW)).toBe(29 * 60_000);
    expect(aiReviewPendingAge({ aiReview: { status: 'DONE', advice: [] }, createdAt: ago(1) }, NOW)).toBeNull();
    expect(aiReviewPendingAge({ aiReview: null, createdAt: ago(1) }, NOW)).toBeNull();
    expect(aiReviewPendingAge({ createdAt: ago(1) }, NOW)).toBeNull();
    expect(aiReviewPendingAge({ aiReview: PENDING, createdAt: 'not a date' }, NOW)).toBe(Number.POSITIVE_INFINITY);
    // A browser clock behind the server's: never a negative age.
    expect(aiReviewPendingAge({ aiReview: PENDING, createdAt: ago(-10) }, NOW)).toBe(0);
  });

  it('10 s in the version\'s first two minutes, 30 s until 30 minutes, then every 5 minutes for as long as it is PENDING', () => {
    expect(AI_REVIEW_PENDING_BOUND_MS).toBe(30 * 60_000);
    const at = (minutes: number) => aiReviewPollInterval([{ aiReview: PENDING, createdAt: ago(minutes) }], NOW);
    expect(at(0)).toBe(10_000);
    expect(at(1.9)).toBe(10_000);
    expect(at(2)).toBe(30_000);
    expect(at(29.9)).toBe(30_000);
    // After the bound it does not stop: late tips must still arrive without a reload.
    expect(at(30)).toBe(300_000);
    expect(at(60 * 24 * 20)).toBe(300_000);
    expect(aiReviewPollInterval([{ aiReview: PENDING, createdAt: 'not a date' }], NOW)).toBe(300_000);
  });

  it('the youngest waiting version sets the pace; no PENDING review, no polling', () => {
    expect(aiReviewPollInterval([{ aiReview: PENDING, createdAt: ago(600) }, { aiReview: PENDING, createdAt: ago(5) }], NOW)).toBe(30_000);
    expect(aiReviewPollInterval([{ aiReview: PENDING, createdAt: ago(600) }, { aiReview: { status: 'DONE', advice: [] }, createdAt: ago(1) }], NOW)).toBe(300_000);
    expect(aiReviewPollInterval([{ aiReview: { status: 'DONE', advice: [] }, createdAt: ago(1) }, { aiReview: null, createdAt: ago(1) }], NOW)).toBe(false);
    expect(aiReviewPollInterval([], NOW)).toBe(false);
  });
});

describe('vendorAssetsPollInterval', () => {
  it('2.5 s while the worker moves a version, on every page', () => {
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING']) {
      expect(vendorAssetsPollInterval([asset(status, null)], NOW)).toBe(2500);
      expect(vendorAssetsPollInterval([asset(status, PENDING)], NOW, true)).toBe(2500);
    }
  });

  it('tips are polled for only by a page that asks (the model page): the other pages never poll for them', () => {
    const list = [asset('ADMIN_REVIEW', PENDING)];
    expect(vendorAssetsPollInterval(list, NOW)).toBe(false);
    expect(vendorAssetsPollInterval(list, NOW, false)).toBe(false);
    expect(vendorAssetsPollInterval(list, NOW, true)).toBe(10_000);
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', PENDING, ago(45))], NOW, true)).toBe(300_000);
  });

  it('nothing to wait for: no polling', () => {
    expect(vendorAssetsPollInterval(undefined, NOW, true)).toBe(false);
    expect(vendorAssetsPollInterval([], NOW, true)).toBe(false);
    expect(vendorAssetsPollInterval([asset('ADMIN_REVIEW', null), asset('VALIDATED', { status: 'DONE', advice: [] })], NOW, true)).toBe(false);
  });
});

/** The wiring: the real hook with a real query client and a mocked API. A constant interval fails these. */
describe('useVendorAssets', () => {
  let answer: () => unknown[];
  let client: QueryClient;
  let root: Root;
  function Probe({ id, tips }: { id: string; tips?: boolean }) {
    useVendorAssets(id, tips === undefined ? undefined : { tips });
    return null;
  }
  const mount = (id: string, tips?: boolean) => act(async () => root.render(<QueryClientProvider client={client}><Probe id={id} tips={tips} /></QueryClientProvider>));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const calls = () => mocks.api.mock.calls.length;
  const version = (extra: Record<string, unknown>) => ({ id: 'a1', status: 'ADMIN_REVIEW', createdAt: ago(0), ...extra });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mocks.api.mockReset();
    mocks.api.mockImplementation(async () => ({ budget: {}, assets: answer() }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });
    root = createRoot(document.createElement('div'));
    focusManager.setFocused(true);
  });
  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('with tips: 10 s while the version is young, 30 s after its second minute, 5 minutes after its thirtieth, and it never stops while PENDING', async () => {
    answer = () => [version({ aiReview: PENDING, createdAt: ago(0, NOW) })];
    await mount('p1', true);
    await pass(0);
    expect(mocks.api.mock.calls[0]![0]).toBe('/vendor/products/p1/assets');
    expect(calls()).toBe(1);
    await pass(100_000);
    expect(calls()).toBe(11); // one per 10 s
    await pass(20_000 + 600_000);
    const afterSlow = calls(); // 2 more fast, then one per 30 s for ten minutes
    expect(afterSlow).toBeGreaterThanOrEqual(31);
    expect(afterSlow).toBeLessThanOrEqual(34);
    await pass(18 * 60_000);
    const atBound = calls();
    // After the bound: one per five minutes, not one per 30 s, and not none.
    await pass(60 * 60_000);
    expect(calls() - atBound).toBeGreaterThanOrEqual(11);
    expect(calls() - atBound).toBeLessThanOrEqual(13);
  });

  it('with tips: stops when the tips arrive', async () => {
    answer = () => [version({ aiReview: PENDING })];
    await mount('p1', true);
    await pass(10_000);
    expect(calls()).toBe(2);
    answer = () => [version({ aiReview: { status: 'DONE', advice: [] } })];
    await pass(10_000);
    expect(calls()).toBe(3);
    await pass(3_600_000);
    expect(calls()).toBe(3);
  });

  it('without tips (the product edit page, the 3D support page): a PENDING review never polls, a processing version still does', async () => {
    answer = () => [version({ aiReview: PENDING })];
    await mount('p1');
    await pass(3_600_000);
    expect(calls()).toBe(1);
    await mount('p1', false);
    await pass(3_600_000);
    expect(calls()).toBe(1);
    answer = () => [version({ status: 'CONVERTING' })];
    await act(async () => { await client.invalidateQueries(); });
    await pass(5_000);
    expect(calls()).toBe(4);
  });

  it('another product is judged by its own versions, not by how long the first one was watched', async () => {
    answer = () => [version({ aiReview: PENDING, createdAt: ago(0, NOW) })];
    await mount('p1', true);
    await pass(10 * 60_000);
    const first = calls();
    // The second product's version is new at this moment: it gets the fast pace from the start.
    answer = () => [version({ id: 'b1', aiReview: PENDING, createdAt: ago(0, Date.now()) })];
    await mount('p2', true);
    await pass(0);
    expect(mocks.api.mock.calls.at(-1)![0]).toBe('/vendor/products/p2/assets');
    const start = calls();
    expect(start).toBe(first + 1);
    await pass(60_000);
    expect(calls() - start).toBe(6);
  });

  it('with tips and a PENDING review: the list is refetched when the tab becomes visible again; a hidden tab does not poll', async () => {
    answer = () => [version({ aiReview: PENDING, createdAt: ago(45) })];
    await mount('p1', true);
    await pass(0);
    expect(calls()).toBe(1);
    await act(async () => focusManager.setFocused(false));
    await pass(3_600_000);
    expect(calls()).toBe(1);
    await act(async () => focusManager.setFocused(true));
    await pass(0);
    expect(calls()).toBe(2);
  });

  it('without tips, or with nothing pending, becoming visible refetches nothing (the app\'s default)', async () => {
    answer = () => [version({ aiReview: PENDING })];
    await mount('p1');
    await pass(0);
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    await pass(0);
    expect(calls()).toBe(1);

    client.clear();
    mocks.api.mockClear();
    answer = () => [version({ aiReview: { status: 'DONE', advice: [] } })];
    await mount('p3', true);
    await pass(0);
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    await pass(0);
    expect(calls()).toBe(1);
  });
});
