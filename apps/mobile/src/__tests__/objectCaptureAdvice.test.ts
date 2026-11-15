import { client } from '../api/client';
import { aiReviewPending, vendorAiReviewOf } from '../objectCapture/aiReview';
import { assetPollLimit, pollScanAsset } from '../objectCapture/polling';
import { loadScanWarning, PRECHECK_TIMEOUT_MS } from '../objectCapture/precheck.api';

jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
afterEach(() => jest.useRealTimers());
beforeEach(() => jest.mocked(client.GET).mockReset());

const answer = (data: unknown, error?: unknown) => jest.mocked(client.GET).mockResolvedValue({ data, error, response: {} } as never);

describe('OC-09 M1b: the stored pre-check read before a scan', () => {
  it('warns only on scanWarning: true, with the blockers this build knows, from the documented route', async () => {
    answer({ precheck: { scanWarning: true, blockers: ['MIRROR', 'LASER', 'MIRROR', 'CHROME'], route: 'PHOTO' } });
    await expect(loadScanWarning('p1')).resolves.toEqual({ blockers: ['MIRROR', 'CHROME'] });
    expect(client.GET).toHaveBeenCalledWith('/api/v1/vendor/products/{productId}/capture-precheck',
      expect.objectContaining({ params: { path: { productId: 'p1' } }, signal: expect.any(AbortSignal) }));
  });
  it.each([
    ['no pre-check', { precheck: null }], ['no warning', { precheck: { scanWarning: false, blockers: ['MIRROR'] } }],
    ['a truthy non-boolean', { precheck: { scanWarning: 'true', blockers: [] } }], ['another shape', { scanWarning: true }],
    ['an array', { precheck: [] }], ['an empty body', undefined],
  ])('goes on without asking for %s', async (_case, data) => {
    answer(data);
    await expect(loadScanWarning('p1')).resolves.toBeNull();
  });
  it('goes on without asking on an error answer or a thrown request', async () => {
    answer(undefined, { code: 'NOT_FOUND' });
    await expect(loadScanWarning('p1')).resolves.toBeNull();
    jest.mocked(client.GET).mockRejectedValue(new TypeError('Network request failed'));
    await expect(loadScanWarning('p1')).resolves.toBeNull();
  });
  it('gives up after two seconds and aborts the request', async () => {
    jest.useFakeTimers();
    jest.mocked(client.GET).mockReturnValue(new Promise(() => {}) as never);
    const result = loadScanWarning('p1');
    jest.advanceTimersByTime(PRECHECK_TIMEOUT_MS);
    await expect(result).resolves.toBeNull();
    const options = jest.mocked(client.GET).mock.calls[0]![1] as { signal: AbortSignal };
    expect(options.signal.aborted).toBe(true);
    expect(PRECHECK_TIMEOUT_MS).toBe(2_000);
  });
});

describe('OC-09 M1c: the vendor aiReview on the phone', () => {
  it('keeps only status, known advice and a known band', () => {
    expect(vendorAiReviewOf({ status: 'DONE', score: 12, flaws: [{ code: 'HOLES' }], noteTr: 'x', model: 'm', band: 'GOOD',
      advice: [{ code: 'RESHOOT_SLOWER', params: { part: 'LEG', score: 3 } }, { code: 'NEW_CODE' }] }))
      .toEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SLOWER', params: { part: 'LEG' } }], adviceSent: 2, band: 'GOOD', held: false });
    expect(vendorAiReviewOf({ status: 'DONE', advice: [], band: 'EXCELLENT' })).toEqual({ status: 'DONE', advice: [], adviceSent: 0, band: null, held: false });
    // OC-11 A: only the LOW_SCORE hold counts; nothing else of a hold is kept.
    expect(vendorAiReviewOf({ status: 'DONE', advice: [], hold: { reason: 'LOW_SCORE', score: 48 } })).toEqual({ status: 'DONE', advice: [], adviceSent: 0, band: null, held: true });
    for (const hold of [null, 'LOW_SCORE', [], { reason: 'OTHER' }]) expect(vendorAiReviewOf({ status: 'DONE', advice: [], hold })).toMatchObject({ held: false });
    expect(vendorAiReviewOf({ status: 'PENDING', advice: [{ code: 'MORE_LIGHT' }] })).toEqual({ status: 'PENDING' });
    for (const value of [null, undefined, 'DONE', [], { status: 'FAILED' }]) expect(vendorAiReviewOf(value)).toBeNull();
    expect(aiReviewPending({ status: 'PENDING' })).toBe(true);
    expect(aiReviewPending({ status: 'DONE', advice: [] })).toBe(false);
  });

  it('keeps polling past ADMIN_REVIEW while asked to, within the same ten minutes', async () => {
    jest.useFakeTimers();
    const load = jest.fn().mockResolvedValueOnce({ id: 'a', status: 'ADMIN_REVIEW', aiReview: { status: 'PENDING' } })
      .mockResolvedValueOnce({ id: 'a', status: 'ADMIN_REVIEW', aiReview: { status: 'DONE', advice: [] } })
      .mockResolvedValue({ id: 'a', status: 'ADMIN_REVIEW', aiReview: { status: 'PENDING' } });
    const onAsset = jest.fn(); const onTimeout = jest.fn();
    pollScanAsset({ load, onAsset, onError: jest.fn(), onTimeout, keepPolling: (asset) => aiReviewPending(asset.aiReview) }); await settle();
    jest.advanceTimersByTime(3000); await settle();
    jest.advanceTimersByTime(9000); await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onAsset).toHaveBeenLastCalledWith(expect.objectContaining({ aiReview: { status: 'DONE', advice: [] } }));

    const pending = jest.fn().mockResolvedValue({ id: 'b', status: 'ADMIN_REVIEW', aiReview: { status: 'PENDING' } });
    pollScanAsset({ load: pending, onAsset: jest.fn(), onError: jest.fn(), onTimeout, keepPolling: (asset) => aiReviewPending(asset.aiReview) });
    await settle();
    for (let elapsed = 0; elapsed < assetPollLimit; elapsed += 3000) { jest.advanceTimersByTime(3000); await settle(); }
    const calls = pending.mock.calls.length;
    expect(calls).toBeGreaterThan(100);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000); await settle();
    expect(pending).toHaveBeenCalledTimes(calls);
  });
});
