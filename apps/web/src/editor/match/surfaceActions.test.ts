// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { markKeyPlaced, PENDING_TRAY_MAX, pendingKeyId, resetPendingStorageForTests } from '../pendingPlacements';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { product, proposalOf, scanRoom, surfaceCand, surfaceId, surfaceItem } from './matchTestKit';
import { addSurfaceToTray, keepSurface, reopenSurface } from './surfaceActions';
import { buildSurfaceRows, type SurfaceRow } from './surfaceRows';
import { carrierLookupFor, keyPlacedDecision } from './useMatchProposal';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));

const state = () => useEditorStore.getState();
const ui = () => useMatchStore.getState();
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'a0000000-0000-4000-8000-000000000002';
const cushion = (id: string, patch = {}) => product(id, { anchorType: 'SURFACE', allowedAnchors: ['SURFACE'], width: 0.4, depth: 0.4, height: 0.15, ...patch });
const rowsOf = (items = [1, 2, 3].map((n) => surfaceItem(n, { candidates: [surfaceCand(A), surfaceCand(B)] }))): SurfaceRow[] =>
  buildSurfaceRows(items, { decisions: ui().design, trayKeys: new Set(state().pendingPlacements.flatMap((e) => (e.key ? [e.key] : []))), isPlaced: () => false });

function boot(products = [cushion(A), cushion(B)]) {
  resetPendingStorageForTests();
  window.localStorage.clear();
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([]), scene: emptyScene('room'), products });
  useEditorStore.setState({ pendingPlacements: [], placementLimit: null });
  ui().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf([], [], [surfaceItem(1, { candidates: [surfaceCand(A)] })]), runId: 'r1', status: 'READY', stale: false, disabled: false });
}

beforeEach(() => {
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  boot();
});

describe('M9-4 P3 "Yerleştirilecekler\'e ekle"', () => {
  it('adds one keyed chip per open item with the deterministic id, source b1 and the chosen product', async () => {
    const result = await addSurfaceToTray(rowsOf()[0]!, B);
    expect(result).toEqual({ added: 3, failed: 0, covered: 0 });
    expect(state().pendingPlacements).toEqual([1, 2, 3].map((n) => ({ id: pendingKeyId(surfaceId(n)), productId: B, source: 'b1', key: surfaceId(n) })));
  });

  it('a pick that is not a candidate of an item falls back to that item\'s best; an item with no candidate gets no chip and is no failure', async () => {
    const items = [surfaceItem(1, { candidates: [surfaceCand(A)] }), surfaceItem(2, { candidates: [], reasonCode: 'NO_PRODUCT' })];
    const result = await addSurfaceToTray(rowsOf(items)[0]!, B);
    expect(result).toEqual({ added: 1, failed: 0, covered: 0 });
    expect(state().pendingPlacements.map((e) => [e.key, e.productId])).toEqual([[surfaceId(1), A]]);
  });

  it('a second tap adds nothing twice (same ids); a placed key is never chipped again', async () => {
    const row = rowsOf()[0]!;
    await addSurfaceToTray(row, A);
    expect(await addSurfaceToTray(row, A)).toMatchObject({ added: 0 });
    expect(state().pendingPlacements).toHaveLength(3);
    useEditorStore.setState({ pendingPlacements: [] });
    markKeyPlaced('d', surfaceId(2));
    const again = await addSurfaceToTray(row, A);
    expect(again.added).toBe(2);
    expect(state().pendingPlacements.map((e) => e.key)).toEqual([surfaceId(1), surfaceId(3)]);
  });

  it('takes the free slots of a nearly full tray and reports the rest', async () => {
    const filler = Array.from({ length: PENDING_TRAY_MAX - 2 }, (_, i) => ({ id: `f${i}`, productId: 'x', source: 'capture' as const }));
    useEditorStore.setState({ pendingPlacements: filler });
    const result = await addSurfaceToTray(rowsOf()[0]!, A);
    expect(result).toEqual({ added: 2, failed: 1, covered: 0 });
    expect(state().pendingPlacements).toHaveLength(PENDING_TRAY_MAX);
    expect(state().pendingPlacements.slice(-2).map((e) => e.key)).toEqual([surfaceId(1), surfaceId(2)]);
    useEditorStore.setState({ pendingPlacements: filler.concat(filler.slice(0, 2)) });
    expect(await addSurfaceToTray(rowsOf()[0]!, A)).toEqual({ added: 0, failed: 3, covered: 0 });
  });

  it('an unkeyed hand-off chip of the same product is replaced by the keyed chip of one item each (the item becomes chipped, no loop)', async () => {
    useEditorStore.setState({ pendingPlacements: [{ id: 'u1', productId: A, source: 'capture' }, { id: 'u2', productId: B, source: 'capture' }] });
    const result = await addSurfaceToTray(rowsOf()[0]!, A);
    expect(result).toEqual({ added: 2, failed: 0, covered: 1 });
    expect(state().pendingPlacements.filter((e) => e.key)).toHaveLength(3);
    expect(state().pendingPlacements.filter((e) => !e.key).map((e) => e.id)).toEqual(['u2']);
    expect(rowsOf()[0]!.state).toBe('added'); // nothing is left open: no "Ekle" again
  });

  it('a full tray still takes the swap (the unkeyed chip leaves first); a swap that cannot add gives the old chip back', async () => {
    const filler = Array.from({ length: PENDING_TRAY_MAX - 1 }, (_, i) => ({ id: `f${i}`, productId: 'x', source: 'capture' as const }));
    useEditorStore.setState({ pendingPlacements: [...filler, { id: 'u1', productId: A, source: 'capture' }] });
    const one = surfaceItem(1, { candidates: [surfaceCand(A)] });
    expect(await addSurfaceToTray(rowsOf([one])[0]!, A)).toEqual({ added: 0, failed: 0, covered: 1 });
    expect(state().pendingPlacements).toHaveLength(PENDING_TRAY_MAX);
    expect(state().pendingPlacements.at(-1)).toMatchObject({ key: surfaceId(1), productId: A, source: 'b1' });
    // The key was placed meanwhile (a stale row): the swap adds nothing and the unkeyed chip comes back.
    useEditorStore.setState({ pendingPlacements: [{ id: 'u1', productId: A, source: 'capture' }] });
    const stale = rowsOf([one])[0]!;
    markKeyPlaced('d', surfaceId(1));
    expect(await addSurfaceToTray(stale, A)).toEqual({ added: 0, failed: 1, covered: 0 });
    expect(state().pendingPlacements.map((e) => [e.productId, e.key])).toEqual([[A, undefined]]);
  });

  it('a product that is not loaded (fetch fails) or cannot be placed is reported, never chipped', async () => {
    boot([cushion(A, { asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: null } as never }), cushion(B)]);
    mocks.fetchProducts.mockRejectedValue(new Error('offline'));
    const items = [surfaceItem(1, { candidates: [surfaceCand(A)] }), surfaceItem(2, { candidates: [surfaceCand('missing')] }), surfaceItem(3, { candidates: [surfaceCand(B)] })];
    const result = await addSurfaceToTray(rowsOf(items)[0]!, undefined);
    expect(result).toEqual({ added: 1, failed: 2, covered: 0 });
    expect(state().pendingPlacements.map((e) => e.key)).toEqual([surfaceId(3)]);
  });

  it('loads the candidate products it needs before chipping', async () => {
    boot([]);
    mocks.fetchProducts.mockImplementation(async (ids: string[]) => ids.map((id) => cushion(id)));
    const result = await addSurfaceToTray(rowsOf([surfaceItem(1, { candidates: [surfaceCand(A)] })])[0]!, A);
    expect(mocks.fetchProducts).toHaveBeenCalledWith([A]);
    expect(result.added).toBe(1);
  });

  it('changes no scene: no commit, no undo step', async () => {
    const scene = state().scene;
    const past = state().past.length;
    await addSurfaceToTray(rowsOf()[0]!, A);
    expect(state().scene).toBe(scene);
    expect(state().past.length).toBe(past);
  });
});

describe('M9-4 P3 "Gerek yok" and "Yeniden göster"', () => {
  it('kept records one decision per open item (no scene change); reverted reopens only the kept ones', () => {
    const scene = state().scene;
    keepSurface(rowsOf()[0]!);
    expect(Object.fromEntries(Object.entries(ui().design!.entries).map(([k, v]) => [k, v.state]))).toEqual({ [surfaceId(1)]: 'kept', [surfaceId(2)]: 'kept', [surfaceId(3)]: 'kept' });
    expect(state().scene).toBe(scene);
    const row = rowsOf()[0]!;
    expect(row.state).toBe('kept');
    reopenSurface(row);
    expect(Object.values(ui().design!.entries).map((e) => e.state)).toEqual(['reverted', 'reverted', 'reverted']);
    expect(rowsOf()[0]!.state).toBe('open');
  });

  it('only the open items are kept (a chipped one keeps its chip)', async () => {
    await addSurfaceToTray({ ...rowsOf()[0]!, openItems: rowsOf()[0]!.openItems.slice(0, 1) }, A);
    keepSurface(rowsOf()[0]!);
    expect(Object.keys(ui().design!.entries)).toEqual([surfaceId(2), surfaceId(3)]);
  });

  it('the decisions go out through the batched PATCH on the run shown', async () => {
    vi.useFakeTimers();
    try {
      keepSurface(rowsOf()[0]!);
      await vi.advanceTimersByTimeAsync(500);
      expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [1, 2, 3].map((n) => ({ capturedId: surfaceId(n), state: 'kept' })) });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('M9-4 P3 wiring of the tray to the proposal on show', () => {
  const carrier = { carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0] as [number, number] };

  it('the lookup gives the carrier of a listed key, undefined for others, pending while a run is prepared, undefined when disabled or failed', () => {
    useMatchStore.setState({ proposal: proposalOf([], [], [surfaceItem(1, { carrier }), surfaceItem(2, { carrier: null })]) });
    expect(carrierLookupFor(surfaceId(1))).toEqual({ carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0], candidateProductIds: ['c1'] });
    expect(carrierLookupFor(surfaceId(2))).toBeUndefined();
    expect(carrierLookupFor(surfaceId(9))).toBeUndefined();
    useMatchStore.setState({ proposal: null, status: 'RUNNING' });
    expect(carrierLookupFor(surfaceId(1))).toBe('pending');
    useMatchStore.setState({ status: 'QUEUED' });
    expect(carrierLookupFor(surfaceId(1))).toBe('pending');
    // The poll gave up while the run still reads RUNNING: no false promise, the host pick.
    useMatchStore.setState({ status: 'RUNNING', gaveUp: true });
    expect(carrierLookupFor(surfaceId(1))).toBeUndefined();
    useMatchStore.setState({ gaveUp: false });
    useMatchStore.setState({ status: 'FAILED' });
    expect(carrierLookupFor(surfaceId(1))).toBeUndefined();
    useMatchStore.setState({ status: 'NONE' });
    expect(carrierLookupFor(surfaceId(1))).toBeUndefined();
    useMatchStore.setState({ proposal: proposalOf([], [], [surfaceItem(1, { carrier })]), status: 'READY', disabled: true });
    expect(carrierLookupFor(surfaceId(1))).toBeUndefined();
  });

  it('while a new run is queued the last proposal\'s surface still gives the carrier of a key (unknown keys are pending)', () => {
    useMatchStore.setState({ proposal: null, status: 'QUEUED', lastSurface: proposalOf([], [], [surfaceItem(1, { carrier })]).surface });
    expect(carrierLookupFor(surfaceId(1))).toEqual({ carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0], candidateProductIds: ['c1'] });
    expect(carrierLookupFor(surfaceId(9))).toBe('pending');
    useMatchStore.setState({ status: 'READY', gaveUp: false });
    expect(carrierLookupFor(surfaceId(9))).toBeUndefined();
  });

  it('the store keeps the last proposal\'s surface across a snapshot with no proposal (a queued re-run)', () => {
    ui().setSnapshot({ stale: false, status: 'READY', runId: 'r1', proposal: proposalOf([], [], [surfaceItem(1, { carrier })]), designs: {} });
    ui().setSnapshot({ stale: true, status: 'QUEUED', runId: 'r2', proposal: null, designs: {} });
    expect(ui().proposal).toBeNull();
    expect(carrierLookupFor(surfaceId(1))).toEqual({ carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0], candidateProductIds: ['c1'] });
  });

  it('a placed key posts "accepted" on the run shown, only for a key the proposal lists', async () => {
    vi.useFakeTimers();
    try {
      keyPlacedDecision(surfaceId(1));
      keyPlacedDecision(surfaceId(9)); // not listed: would fail the whole batch
      keyPlacedDecision('not-a-surface-key');
      await vi.advanceTimersByTimeAsync(500);
      expect(mocks.patch).toHaveBeenCalledTimes(1);
      expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: surfaceId(1), state: 'accepted' }] });
      useMatchStore.setState({ runId: null });
      keyPlacedDecision(surfaceId(1));
      await vi.advanceTimersByTimeAsync(500);
      expect(mocks.patch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
