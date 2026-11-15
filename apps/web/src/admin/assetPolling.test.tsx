// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { assetReviewPollInterval, judgementExpectedSoon, REVIEW_POLL_STOP_AFTER_MS, useAssetReviewPolling } from './assetPolling';
import { type AdminAiReview, type AdminAiReviewInfo, type AssetDetail, useAssetDetail } from './products.api';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (extra: Partial<AdminAiReview> = {}): AdminAiReview => ({
  judgementId: 'j', status: 'PENDING', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 0, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-15T12:00:00.000Z', finishedAt: null, result: null, ...extra,
});
const info = (state: 'EXPECTED' | 'NONE', reason: string): AdminAiReviewInfo => ({ state, reason, gate: 'ON', failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null });
const NOW = 1_800_000_000_000;

describe('judgementExpectedSoon', () => {
  it.each(['ENROLMENT', 'REPAIR_CHILD', 'QUEUED', 'RETRY'])('EXPECTED / %s: yes, with or without a row', (reason) => {
    expect(judgementExpectedSoon({ aiReview: null, aiReviewInfo: info('EXPECTED', reason) })).toBe(true);
    expect(judgementExpectedSoon({ aiReview: row(), aiReviewInfo: info('EXPECTED', reason) })).toBe(true);
    expect(judgementExpectedSoon({ aiReview: row({ status: 'FAILED' }), aiReviewInfo: info('EXPECTED', reason) })).toBe(true);
  });

  it.each(['DAILY_CAP', 'VENDOR_BUDGET', 'HELD', 'BUDGET', 'OFF', 'NEW_REASON'])('EXPECTED / %s waits for a day, a month, a switch or a hold: no polling', (reason) => {
    expect(judgementExpectedSoon({ aiReview: row(), aiReviewInfo: info('EXPECTED', reason) })).toBe(false);
  });

  it('NONE never polls, not even beside a PENDING row (the row will not run)', () => {
    expect(judgementExpectedSoon({ aiReview: row(), aiReviewInfo: info('NONE', 'NO_EVIDENCE') })).toBe(false);
    expect(judgementExpectedSoon({ aiReview: null, aiReviewInfo: info('NONE', 'NOT_A_SCAN') })).toBe(false);
  });

  it('a finished, failed or skipped judgement, or none, does not poll; without aiReviewInfo only a row that is being judged does', () => {
    expect(judgementExpectedSoon(undefined)).toBe(false);
    expect(judgementExpectedSoon({})).toBe(false);
    expect(judgementExpectedSoon({ aiReview: null, aiReviewInfo: null })).toBe(false);
    expect(judgementExpectedSoon({ aiReview: row({ status: 'DONE' }), aiReviewInfo: null })).toBe(false);
    expect(judgementExpectedSoon({ aiReview: row({ status: 'FAILED' }) })).toBe(false);
    expect(judgementExpectedSoon({ aiReview: row() })).toBe(true);
    expect(judgementExpectedSoon({ aiReview: row({ waiting: 'BUDGET' }) })).toBe(false);
    expect(judgementExpectedSoon({ aiReview: row({ waiting: 'OFF' }) })).toBe(false);
  });
});

describe('assetReviewPollInterval: back-off and a stop', () => {
  const waiting = { aiReview: row(), aiReviewInfo: info('EXPECTED', 'QUEUED') };
  it('5 s in the first minute, 15 s until the fifth, then off', () => {
    expect(assetReviewPollInterval(waiting, NOW, NOW)).toBe(5_000);
    expect(assetReviewPollInterval(waiting, NOW + 59_000, NOW)).toBe(5_000);
    expect(assetReviewPollInterval(waiting, NOW + 60_000, NOW)).toBe(15_000);
    expect(assetReviewPollInterval(waiting, NOW + 299_000, NOW)).toBe(15_000);
    expect(assetReviewPollInterval(waiting, NOW + 300_000, NOW)).toBe(false);
    expect(assetReviewPollInterval(waiting, NOW + 86_400_000, NOW)).toBe(false);
    expect(REVIEW_POLL_STOP_AFTER_MS).toBe(300_000);
  });
  it('off at once when nothing is expected soon, and for a clock that ran backwards', () => {
    expect(assetReviewPollInterval({ aiReview: row({ status: 'DONE' }), aiReviewInfo: null }, NOW, NOW)).toBe(false);
    expect(assetReviewPollInterval(undefined, NOW, NOW)).toBe(false);
    expect(assetReviewPollInterval(waiting, NOW - 1, NOW)).toBe(false);
  });
});

/** The wiring: the real `useAssetDetail` with the real polling hook, a real query client and a mocked API. */
describe('useAssetDetail with useAssetReviewPolling', () => {
  let answer: () => Partial<AssetDetail>;
  let restart: () => void;
  let refetch: () => Promise<unknown>;
  let client: QueryClient;
  let root: Root;
  function Probe({ id }: { id: string }) {
    const polling = useAssetReviewPolling(id);
    const detail = useAssetDetail(id, polling.interval);
    restart = polling.restart;
    refetch = detail.refetch;
    return null;
  }
  const mount = (id = 'a1') => act(async () => root.render(<QueryClientProvider client={client}><Probe id={id} /></QueryClientProvider>));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const calls = () => mocks.api.mock.calls.length;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mocks.api.mockReset();
    answer = () => ({ aiReview: row(), aiReviewInfo: info('EXPECTED', 'QUEUED') });
    mocks.api.mockImplementation(async () => ({ id: 'a1', ...answer() }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    vi.useRealTimers();
  });

  it('polls every 5 s in the first minute, every 15 s after, and stops for good at five minutes', async () => {
    await mount();
    await pass(0);
    expect(calls()).toBe(1);
    await pass(5_000);
    expect(calls()).toBe(2);
    await pass(50_000);
    expect(calls()).toBe(12);
    // After the first minute: one request per 15 s.
    await pass(60_000);
    expect(calls()).toBeGreaterThanOrEqual(16);
    expect(calls()).toBeLessThanOrEqual(17);
    await pass(200_000);
    const atStop = calls();
    // A constant interval would keep asking; the window is closed.
    await pass(3_600_000);
    expect(calls()).toBe(atStop);
    expect(atStop).toBeLessThan(35);
  });

  it('stops as soon as a response says nothing is expected (the note arrived)', async () => {
    await mount();
    await pass(10_000);
    expect(calls()).toBe(3);
    answer = () => ({ aiReview: row({ status: 'DONE' }), aiReviewInfo: null });
    await pass(5_000);
    expect(calls()).toBe(4);
    await pass(600_000);
    expect(calls()).toBe(4);
  });

  it('never polls for a version without an expected judgement', async () => {
    answer = () => ({ aiReview: null, aiReviewInfo: info('NONE', 'NOT_A_SCAN') });
    await mount();
    await pass(600_000);
    expect(calls()).toBe(1);
    answer = () => ({ aiReview: row({ waiting: 'BUDGET' }), aiReviewInfo: info('EXPECTED', 'VENDOR_BUDGET') });
    await act(async () => { await refetch(); });
    await pass(600_000);
    expect(calls()).toBe(2);
  });

  it('"judge again" opens a new window after the first one has closed', async () => {
    await mount();
    await pass(400_000);
    const closed = calls();
    await pass(60_000);
    expect(calls()).toBe(closed);
    await act(async () => {
      restart();
      await refetch();
    });
    expect(calls()).toBe(closed + 1);
    await pass(5_000);
    expect(calls()).toBe(closed + 2);
    await pass(600_000);
    const again = calls();
    await pass(600_000);
    expect(calls()).toBe(again);
  });

  it('another version gets its own window', async () => {
    await mount('a1');
    await pass(400_000);
    const closed = calls();
    await mount('a2');
    await pass(0);
    expect(calls()).toBe(closed + 1);
    await pass(5_000);
    expect(calls()).toBe(closed + 2);
  });
});
