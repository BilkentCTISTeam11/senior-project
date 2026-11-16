import { act, renderHook } from '@testing-library/react-native';
import { useEditorBridge } from '../editor/useEditorBridge';
import { parseHostToWeb, parseWebToHost } from '../editor/protocol';
import { HANDOFF_ACK_TIMEOUT_MS, ackPendingPlacements, pendingPlacementsFor, pendingProductIds, resetPendingPlacementsForTests, setPendingPlacements } from '../editor/pendingPlacements';
import { useOneShotPlace } from '../editor/useOneShotPlace';
import '../i18n';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), push: jest.fn(), replace: jest.fn() },
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DESIGN = '44444444-4444-4444-8444-444444444444';
beforeEach(() => resetPendingPlacementsForTests());

describe('pendingProductIds', () => {
  it('puts the place product first, then the picks in order, deduplicated (case-insensitive), invalid ids dropped', () => {
    expect(pendingProductIds(uuid(1), [{ productId: uuid(2) }, { productId: uuid(1).toUpperCase() }, { productId: 'nope' }, { productId: uuid(3) }])).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(pendingProductIds(undefined, [{ productId: uuid(2) }])).toEqual([uuid(2)]);
    expect(pendingProductIds('bad', [])).toEqual([]);
  });
  it('caps the whole list at 8', () => {
    const picks = Array.from({ length: 12 }, (_, i) => ({ productId: uuid(i + 10) }));
    const list = pendingProductIds(uuid(1), picks);
    expect(list).toHaveLength(8);
    expect(list[0]).toBe(uuid(1));
    expect(list[7]).toBe(uuid(16));
  });
  it('produces a hand-off the shared protocol accepts, well under the 32 KB cap', () => {
    const entry = setPendingPlacements(DESIGN, pendingProductIds(uuid(1), Array.from({ length: 12 }, (_, i) => ({ productId: uuid(i + 10) }))))!;
    const raw = JSON.stringify({ type: 'placePending', designId: DESIGN, handoffId: entry.handoffId, productIds: entry.productIds, source: entry.source });
    expect(raw.length).toBeLessThan(1024);
    expect(parseHostToWeb(raw)).not.toBeNull();
    expect(parseWebToHost({ type: 'placePendingAck', handoffId: entry.handoffId })).not.toBeNull();
  });
});

describe('pending entry store', () => {
  it('keeps one entry per design; an ack deletes it only with the matching id', () => {
    expect(setPendingPlacements('not-a-design', [uuid(1)])).toBeNull();
    expect(setPendingPlacements(DESIGN, [])).toBeNull();
    const first = setPendingPlacements(DESIGN, [uuid(1)])!;
    expect(pendingPlacementsFor(DESIGN.toUpperCase())).toEqual(first);
    expect(ackPendingPlacements(DESIGN, 'stale')).toBe(false);
    expect(pendingPlacementsFor(DESIGN)).toEqual(first);
    expect(ackPendingPlacements(DESIGN, first.handoffId)).toBe(true);
    expect(pendingPlacementsFor(DESIGN)).toBeNull();
    const second = setPendingPlacements(DESIGN, [uuid(2)])!;
    expect(second.handoffId).not.toBe(first.handoffId);
  });
});

describe('editor bridge hand-off', () => {
  it('M9-1f B1: posts the keyed items with productIds (an older page ignores items and places one chip per product)', async () => {
    const key = `s-${uuid(70)}`;
    const entry = setPendingPlacements(DESIGN, [uuid(1)], 'capture', [{ productId: uuid(1), key }, { productId: uuid(1) }])!;
    const send = jest.fn();
    const bridge = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false, designId: DESIGN }));
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    expect(send.mock.calls.filter(([m]) => m.type === 'placePending')).toEqual([[{ type: 'placePending', designId: DESIGN, handoffId: entry.handoffId, productIds: [uuid(1)], items: [{ productId: uuid(1), key }, { productId: uuid(1) }], source: 'capture' }]]);
    expect(parseHostToWeb(JSON.stringify(send.mock.calls[0]![0]))).not.toBeNull();
  });
  it('posts placePending once per page ready, again after a reload until acked, and stops on the ack', async () => {
    const entry = setPendingPlacements(DESIGN, [uuid(1), uuid(2)])!;
    const send = jest.fn();
    const bridge = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false, designId: DESIGN }));
    expect(send).not.toHaveBeenCalled(); // nothing before the page says ready
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    expect(send.mock.calls.filter(([m]) => m.type === 'placePending')).toEqual([[{ type: 'placePending', designId: DESIGN, handoffId: entry.handoffId, productIds: [uuid(1), uuid(2)], source: 'capture' }]]);
    // a re-render does not post again
    await act(async () => { bridge.rerender({}); });
    expect(send.mock.calls.filter(([m]) => m.type === 'placePending')).toHaveLength(1);
    // the page reloads before acking: ready goes false, then true again -> sent again
    await act(async () => { bridge.result.current.resetReady(); });
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    expect(send.mock.calls.filter(([m]) => m.type === 'placePending')).toHaveLength(2);
    await act(async () => { bridge.result.current.onMessage({ type: 'placePendingAck', handoffId: 'someone-else' }); });
    expect(pendingPlacementsFor(DESIGN)).not.toBeNull();
    await act(async () => { bridge.result.current.onMessage({ type: 'placePendingAck', handoffId: entry.handoffId }); });
    expect(pendingPlacementsFor(DESIGN)).toBeNull();
    await act(async () => { bridge.result.current.resetReady(); });
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    expect(send.mock.calls.filter(([m]) => m.type === 'placePending')).toHaveLength(2);
    await bridge.unmount();
  });

  it('posts nothing without an entry or without a design id', async () => {
    setPendingPlacements(DESIGN, [uuid(1)]);
    const send = jest.fn();
    const none = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false }));
    await act(async () => { none.result.current.onMessage({ type: 'ready' }); });
    const other = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false, designId: '55555555-5555-4555-8555-555555555555' }));
    await act(async () => { other.result.current.onMessage({ type: 'ready' }); });
    expect(send.mock.calls.some(([m]) => m.type === 'placePending')).toBe(false);
    await none.unmount();
    await other.unmount();
  });
});

describe('hand-off fallback when the page never acknowledges (older web build)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('after the timeout drops the entry and hands the first product to the old ?place= path, once', async () => {
    const entry = setPendingPlacements(DESIGN, [uuid(1), uuid(2)])!;
    const onHandoffTimeout = jest.fn();
    const bridge = await renderHook(() => useEditorBridge(jest.fn(), { sendTokenOnReady: false, designId: DESIGN, onHandoffTimeout }));
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    await act(async () => { jest.advanceTimersByTime(HANDOFF_ACK_TIMEOUT_MS - 1); });
    expect(onHandoffTimeout).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(onHandoffTimeout).toHaveBeenCalledTimes(1);
    expect(onHandoffTimeout).toHaveBeenCalledWith(uuid(1));
    expect(pendingPlacementsFor(DESIGN)).toBeNull();
    expect(entry.handoffId).toBeTruthy();
    await bridge.unmount();
  });
  it('an ack before the timeout keeps the fallback quiet', async () => {
    const entry = setPendingPlacements(DESIGN, [uuid(1)])!;
    const onHandoffTimeout = jest.fn();
    const bridge = await renderHook(() => useEditorBridge(jest.fn(), { sendTokenOnReady: false, designId: DESIGN, onHandoffTimeout }));
    await act(async () => { bridge.result.current.onMessage({ type: 'ready' }); });
    await act(async () => { bridge.result.current.onMessage({ type: 'placePendingAck', handoffId: entry.handoffId }); });
    await act(async () => { jest.advanceTimersByTime(HANDOFF_ACK_TIMEOUT_MS * 2); });
    expect(onHandoffTimeout).not.toHaveBeenCalled();
    await bridge.unmount();
  });
});

describe('useOneShotPlace (the ?place= intent is not replayed by a later WebView mount)', () => {
  it('keeps place for mounts before the page was ready and drops it afterwards; re-renders never change it', async () => {
    const hook = await renderHook((p: { mount: number; ready: boolean }) => useOneShotPlace(uuid(7), p.mount, p.ready), { initialProps: { mount: 0, ready: false } });
    expect(hook.result.current).toBe(uuid(7));
    await hook.rerender({ mount: 1, ready: false }); // token arrived, first WebView mounts
    expect(hook.result.current).toBe(uuid(7));
    await hook.rerender({ mount: 1, ready: true }); // page up: the live WebView's source must not change
    expect(hook.result.current).toBe(uuid(7));
    await hook.rerender({ mount: 1, ready: false });
    expect(hook.result.current).toBe(uuid(7));
    await hook.rerender({ mount: 2, ready: false }); // remount after the page had been ready
    expect(hook.result.current).toBeUndefined();
    await hook.unmount();
  });
  it('replays place after a mount that never became ready (a failed first load)', async () => {
    const hook = await renderHook((p: { mount: number; ready: boolean }) => useOneShotPlace(uuid(7), p.mount, p.ready), { initialProps: { mount: 1, ready: false } });
    await hook.rerender({ mount: 2, ready: false });
    expect(hook.result.current).toBe(uuid(7));
    await hook.unmount();
  });
  it('takes a changed place before the page was ever ready; ignores it for the live WebView after; consumes a new product (the fallback) on its own', async () => {
    const hook = await renderHook((p: { place?: string; mount: number; ready: boolean }) => useOneShotPlace(p.place, p.mount, p.ready), { initialProps: { place: uuid(1) as string | undefined, mount: 1, ready: false } });
    expect(hook.result.current).toBe(uuid(1));
    await hook.rerender({ place: uuid(2), mount: 1, ready: false }); // before any ready: the slot follows
    expect(hook.result.current).toBe(uuid(2));
    await hook.rerender({ place: uuid(2), mount: 1, ready: true });
    await hook.rerender({ place: uuid(3), mount: 1, ready: true }); // live WebView: source stays
    expect(hook.result.current).toBe(uuid(2));
    await hook.rerender({ place: uuid(3), mount: 1, ready: false });
    await hook.rerender({ place: uuid(3), mount: 2, ready: false }); // remount with a new product: placed once
    expect(hook.result.current).toBe(uuid(3));
    await hook.rerender({ place: uuid(3), mount: 2, ready: true });
    await hook.rerender({ place: uuid(3), mount: 2, ready: false });
    await hook.rerender({ place: uuid(3), mount: 3, ready: false }); // and not again
    expect(hook.result.current).toBeUndefined();
    await hook.unmount();
  });
});
