// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { resetMatchQueueForTests, retryDecisions, useMatchStore } from './match.store';
import { entry, proposalOf } from './matchTestKit';

const mocks = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));

const store = () => useMatchStore.getState();
const snapshot = (runId = 'r1') => ({ stale: false, status: 'READY' as const, runId, proposal: proposalOf([entry('c1')]), designs: {} });
const stored = () => JSON.parse(localStorage.getItem('keyif.match.pending.d') ?? '[]') as { capturedId: string; state: string; runId: string | null }[];
const tick = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
const apiError = (statusCode: number) => new ApiError({ statusCode, code: 'X', message: 'x' });

beforeEach(() => {
  vi.useFakeTimers();
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  store().reset('room', 'd');
  store().setSnapshot(snapshot());
});
afterEach(() => {
  store().reset(null, null);
  vi.useRealTimers();
});

describe('M9-5 W3: decisions are never lost silently', () => {
  it('a failed send keeps the decision on top of every snapshot, persists it, says so, and a retry sends it', async () => {
    mocks.patch.mockRejectedValueOnce(apiError(503));
    store().decide([{ capturedId: 'c1', state: 'accepted' }]);
    await tick(450);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    expect(store().decisionsUnsaved).toBe(true);
    expect(stored()).toMatchObject([{ capturedId: 'c1', state: 'accepted', runId: 'r1' }]);
    // The next poll's snapshot has no decision yet: the item the user tapped is still his (never "unreviewed").
    store().setSnapshot({ ...snapshot(), designs: { d: { entries: {} } } });
    expect(store().design?.entries.c1?.state).toBe('accepted');
  });

  it('retries by itself with a growing pause, on "online", and on a snapshot, until it is delivered', async () => {
    mocks.patch.mockRejectedValueOnce(apiError(503)).mockRejectedValueOnce(new TypeError('offline'));
    store().decide([{ capturedId: 'c1', state: 'accepted' }]);
    await tick(450);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    await tick(4_000); // the first retry pause
    expect(mocks.patch).toHaveBeenCalledTimes(2);
    expect(store().decisionsUnsaved).toBe(true);
    window.dispatchEvent(new Event('online'));
    await tick(0);
    expect(mocks.patch).toHaveBeenCalledTimes(3);
    expect(store().decisionsUnsaved).toBe(false);
    expect(stored()).toEqual([]);
    expect(mocks.patch).toHaveBeenLastCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: 'c1', state: 'accepted' }] });
  });

  it('a decision left over from an earlier session is loaded and sent again; "Tekrar dene" sends at once', async () => {
    store().reset(null, null); // a fresh page load
    localStorage.setItem('keyif.match.pending.d', JSON.stringify([{ capturedId: 'c1', state: 'kept', runId: 'r1' }]));
    store().reset('room', 'd');
    expect(store().decisionsUnsaved).toBe(true);
    store().setSnapshot(snapshot()); // the first answer of the server: send now
    await tick(0);
    expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: 'c1', state: 'kept' }] });
    expect(store().decisionsUnsaved).toBe(false);
    mocks.patch.mockClear();
    mocks.patch.mockRejectedValueOnce(apiError(500));
    store().decide([{ capturedId: 'c1', state: 'reverted' }]);
    await tick(450);
    retryDecisions();
    await tick(0);
    expect(mocks.patch).toHaveBeenCalledTimes(2);
  });

  it('a run that is gone (404) is sent again on the current run; a refusal that cannot change (400) is dropped, not looped', async () => {
    mocks.patch.mockRejectedValueOnce(apiError(404));
    store().decide([{ capturedId: 'c1', state: 'accepted' }]);
    await tick(450);
    store().setSnapshot(snapshot('r2'));
    await tick(0);
    expect(mocks.patch).toHaveBeenLastCalledWith('room', { designId: 'd', runId: 'r2', entries: [{ capturedId: 'c1', state: 'accepted' }] });
    expect(store().decisionsUnsaved).toBe(false);
    mocks.patch.mockClear();
    mocks.patch.mockRejectedValueOnce(apiError(400));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    store().decide([{ capturedId: 'c2', state: 'kept' }]);
    await tick(450);
    await tick(70_000);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual([]);
    warn.mockRestore();
  });
});
