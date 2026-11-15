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

  describe('M9-7a R7: the front veto runs after the AUTO products are fetched', () => {
    const fridgeBox = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8, source: 'ROOMPLAN' });
    const coffeeBox = obj('t', 'tables.coffee', 3, 2, { width: 1.2, depth: 0.6, height: 0.45, source: 'ROOMPLAN' });
    const fridge = product('fridge', { categorySlug: 'buzdolabi', width: 0.7, depth: 0.6, height: 1.8 });
    const coffee = product('coffee', { categorySlug: 'sehpa', width: 0.6, depth: 1.2, height: 0.45 });
    // Both candidates were scored sideways: box + 0 = the product's (depth, width).
    const auto = (id: string, productId: string) => entry(id, { tier: 'AUTO', autoBasis: 'size', candidates: [cand(productId, 0)] });
    function bootScan(boxes: ReturnType<typeof obj>[], entries: ReturnType<typeof entry>[]) {
      const base = emptyScene('room');
      state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom(boxes), scene: base, products: [] });
      useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
      useMatchStore.getState().reset('room', 'd');
      useMatchStore.setState({ proposal: proposalOf(entries), runId: 'r1', status: 'READY', stale: false, disabled: false, design: undefined });
    }

    it('every pick vetoed: skipped, the products were fetched first, and no claim is made', async () => {
      bootScan([fridgeBox], [auto('f', 'fridge')]);
      mocks.fetchProducts.mockResolvedValue([fridge]);
      expect(await runAutoApply(deps(), new Set())).toBe('skipped');
      expect(mocks.fetchProducts).toHaveBeenCalledTimes(1); // the veto needs the product dimensions, so it can only run after the fetch
      expect(mocks.claim).not.toHaveBeenCalled();
      expect(state().scene!.items).toHaveLength(0);
    });

    it('a mixed list claims once and places only the kept picks', async () => {
      bootScan([fridgeBox, coffeeBox], [auto('f', 'fridge'), auto('t', 'coffee')]);
      mocks.fetchProducts.mockResolvedValue([fridge, coffee]);
      expect(await runAutoApply(deps(), new Set())).toBe('applied');
      expect(mocks.claim).toHaveBeenCalledTimes(1);
      const items = state().scene!.items.filter((i) => i.origin === 'MATCH');
      expect(items.map((i) => i.productId)).toEqual(['coffee']);
      expect(items[0]!.rotationY).toBeCloseTo(Math.PI / 2, 9); // the sideways scored front-less table is turned
      expect(useMatchStore.getState().auto?.itemIds).toEqual([items[0]!.id]);
    });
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

  it('does not wait for the plan limit to be known (matcher placements are exempt from the quota)', async () => {
    useEditorStore.setState({ placementLimit: undefined });
    expect(await runAutoApply(deps(), new Set())).toBe('applied');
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
