import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { ApiError } from '../../api/client';
import { useEditorStore } from '../editor.store';
import { useMatchStore, resetMatchQueueForTests } from './match.store';
import { refreshMatch, runAutoApply, startPolling } from './useMatchProposal';
import { cand, entry, obj, product, proposalOf, scanRoom } from './matchTestKit';

const mocks = vi.hoisted(() => ({ claim: vi.fn(), fetchMatch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), claimMatchApply: mocks.claim, fetchMatch: mocks.fetchMatch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));

const room = scanRoom([obj('c1', 'seating.chair', 1, 1), obj('c2', 'seating.chair', 2, 1), obj('other', 'seating.sofa', 4, 3)]);
const AUTO = proposalOf([entry('c1', { tier: 'AUTO', groupId: 'g', candidates: [cand('p1')] }), entry('c2', { tier: 'AUTO', groupId: 'g', candidates: [cand('p1')] })]);
const state = () => useEditorStore.getState();
const calls: string[] = [];
const ids = { applyId: () => 'apply-1' };

function boot(over: { items?: PlacedItem[]; spots?: string[] } = {}) {
  const base = emptyScene('room');
  state().load({
    designId: 'd', roomId: 'room', name: 't', version: 1, room,
    scene: { ...base, items: over.items ?? [], lighting: { ...base.lighting, defaultSpotIds: over.spots ?? [] } }, products: [],
  });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: AUTO, runId: 'r1', status: 'READY', stale: false, disabled: false, design: undefined });
}
/** A save that succeeds: the server stamps version 2. */
const saveOk = async () => {
  calls.push('save');
  const s = state();
  s.markSaved(s.version + 1, s.scene!, { scene: s.scene!, name: s.name });
  return null;
};
const deps = (save: () => Promise<string | null> = saveOk) => ({ roomId: 'room', designId: 'd', save, newApplyId: ids.applyId });

beforeEach(() => {
  calls.length = 0;
  resetMatchQueueForTests();
  mocks.claim.mockReset().mockImplementation(async () => { calls.push('claim'); return { claimed: true, runId: 'r1', applyId: 'apply-1' }; });
  mocks.fetchMatch.mockReset().mockResolvedValue({ stale: false, status: 'READY', runId: 'r1', proposal: AUTO, designs: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([product('p1')]);
  boot();
});

describe('M9-4 P1c automatic apply', () => {
  it('claims first, then commits one scene, then saves; success needs a version above the claimed one', async () => {
    const past = state().past.length;
    expect(await runAutoApply(deps(), new Set())).toBe('applied');
    expect(calls).toEqual(['claim', 'save']);
    expect(state().scene!.items.filter((i) => i.origin === 'MATCH')).toHaveLength(2);
    expect(state().past.length).toBe(past + 1); // one undo step
    expect(useMatchStore.getState().auto?.itemIds).toHaveLength(2);
    expect(mocks.claim).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', designVersion: 1, applyId: 'apply-1' });
  });

  it('with no AUTO entry (today) it never claims and never changes the scene', async () => {
    useMatchStore.setState({ proposal: proposalOf([entry('c1'), entry('c2', { approximate: true })]) });
    expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(state().scene!.items).toHaveLength(0);
  });

  it('only on a fresh, quiet design: a non-fresh scene, a dirty editor, an AI phase, stale, a held autosave and an open sheet all skip', async () => {
    const attempts = [
      () => useMatchStore.setState({ stale: true }),
      () => { useMatchStore.setState({ stale: false }); useEditorStore.setState({ aiPhase: 'review' }); },
      () => { useEditorStore.setState({ aiPhase: 'idle', autosaveHold: 1 }); },
      () => { useEditorStore.setState({ autosaveHold: 0, sheet: 'catalog' }); },
      () => { useEditorStore.setState({ sheet: null, dirty: true }); },
      () => { useEditorStore.setState({ dirty: false, placementLimit: undefined }); },
    ];
    for (const prepare of attempts) {
      boot();
      prepare();
      expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    }
    boot({ items: [{ id: 'sofa', productId: 'x', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] });
    expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('a default spot of a new room does not make the design non-fresh', async () => {
    boot({ items: [{ id: 'spot', productId: 'spotlight', variantId: null, assetVersion: 1, position: { x: 1, y: 2.6, z: 1 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' }], spots: ['spot'] });
    expect(await runAutoApply(deps(), new Set())).toBe('applied');
  });

  it('a refused claim (409) applies nothing and shows the banner notice; a failed product fetch never claims and may retry', async () => {
    mocks.claim.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'MATCH_APPLY_CLAIMED', message: 'x' }));
    expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    expect(state().scene!.items).toHaveLength(0);
    expect(useMatchStore.getState().notice).toBe('pending');
    boot();
    mocks.fetchProducts.mockRejectedValueOnce(new Error('offline'));
    const applied = new Set<string>();
    expect(await runAutoApply(deps(), applied)).toBe('skipped');
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(applied.size).toBe(0);
  });

  it('runs once per (design, run) in a session', async () => {
    const applied = new Set<string>();
    expect(await runAutoApply(deps(), applied)).toBe('applied');
    boot();
    expect(await runAutoApply(deps(), applied)).toBe('skipped');
  });

  it('the user editing during the claim aborts the apply (the claim stays, nothing is placed)', async () => {
    mocks.claim.mockImplementationOnce(async () => {
      calls.push('claim');
      state().hideCaptured('other', true);
      return { claimed: true, runId: 'r1', applyId: 'apply-1' };
    });
    expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    expect(state().scene!.items).toHaveLength(0);
    expect(useMatchStore.getState().notice).toBe('pending');
    expect(calls).toEqual(['claim']);
  });

  it('a failed save with an untouched scene undoes the one commit', async () => {
    const before = state().scene;
    const result = await runAutoApply(deps(async () => 'boom'), new Set());
    expect(result).toBe('failed');
    expect(state().scene).toBe(before);
    expect(state().sheet).toBe('match');
    expect(useMatchStore.getState().notice).toBe('saveFailed');
  });

  it('a failed save after a user edit removes exactly the placed items and keeps the user\'s edit', async () => {
    const result = await runAutoApply(deps(async () => { state().hideCaptured('other', true); return 'boom'; }), new Set());
    expect(result).toBe('failed');
    expect(state().scene!.items).toHaveLength(0);
    expect(state().scene!.capturedEdits).toEqual([{ capturedId: 'other', hidden: true }]);
  });

  it('a skipped save (version unchanged, no error text) counts as a failure', async () => {
    expect(await runAutoApply(deps(async () => null), new Set())).toBe('failed');
    expect(state().scene!.items).toHaveLength(0);
  });

  it('the plan limit stops the apply: nothing placeable means no claim', async () => {
    useEditorStore.setState({ placementLimit: 0 });
    expect(await runAutoApply(deps(), new Set())).toBe('skipped');
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('polls while the proposal is stale and stops when it is current; a transient error does not end the poll; a refresh restarts it', async () => {
    vi.useFakeTimers();
    try {
      const snap = (stale: boolean) => ({ stale, status: 'READY', runId: 'r1', proposal: AUTO, designs: {} });
      mocks.fetchMatch.mockReset().mockResolvedValueOnce(snap(true)).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(snap(false));
      startPolling('room');
      await vi.advanceTimersByTimeAsync(0);
      expect(useMatchStore.getState().stale).toBe(true);
      await vi.advanceTimersByTimeAsync(5000); // the error: rescheduled
      await vi.advanceTimersByTimeAsync(5000);
      expect(useMatchStore.getState().stale).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.fetchMatch).toHaveBeenCalledTimes(3); // current: no further polling
      mocks.fetchMatch.mockResolvedValue(snap(true));
      refreshMatch('room'); // a room edit asks again and polls again
      await vi.advanceTimersByTimeAsync(0);
      expect(useMatchStore.getState().stale).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(mocks.fetchMatch.mock.calls.length).toBeGreaterThanOrEqual(5);
      useMatchStore.getState().reset(null, null);
    } finally {
      vi.useRealTimers();
    }
  });
});
