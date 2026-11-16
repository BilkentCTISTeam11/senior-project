// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { receivePlacePending, resetPlacePendingForTests, takePlacePending } from '../embed/placePending';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import { clearAllPendingTrays, handoffHandled, markKeyPlaced, pendingKeyId, pendingStorageKey, readPendingEntries, resetPendingStorageForTests, writePendingEntries, HANDLED_TTL_MS } from './pendingPlacements';
import { usePendingPlacements } from './usePendingPlacements';

const posted = vi.hoisted(() => [] as unknown[]);
vi.mock('../embed/host', () => ({ postToHost: (m: unknown) => { posted.push(m); } }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ids = ['0192f0a1-7c3e-7000-8000-000000000001', '0192f0a1-7c3e-7000-8000-000000000002', '0192f0a1-7c3e-7000-8000-000000000003', '0192f0a1-7c3e-7000-8000-000000000004'];
const asset = { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/x.glb' };
const prod = (id: string, over: object = {}) => ({ id, name: `P-${id.slice(-1)}`, available: true, anchorType: 'FLOOR', asset, ...over });
const room: RoomDocument = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: rectangularRoomPolygon(4, 5), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const addItem = vi.fn(() => ({ ok: true as const, value: 'item' }));

function Harness({ limit }: { limit: number | null | undefined }) { usePendingPlacements('design', true, limit); return null; }
async function mount(...args: [limit?: number | null | undefined]) {
  const limit = args.length ? args[0] : null;
  const element = document.createElement('div'); document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<StrictMode><Harness limit={limit} /></StrictMode>); });
  return { unmount: () => act(() => root.unmount()) };
}
const message = (handoffId: string, productIds: string[], designId = 'design') => ({ type: 'placePending' as const, designId, handoffId, productIds, source: 'capture' as const });
const send = (m: ReturnType<typeof message>) => act(async () => { receivePlacePending(m); });

beforeEach(() => {
  vi.clearAllMocks();
  posted.length = 0;
  window.localStorage.clear();
  resetPendingStorageForTests();
  resetPlacePendingForTests();
  useEditorStore.setState({
    designId: 'design', version: 2, readOnly: false, room, scene: emptyScene('r'), addItem: addItem as never,
    pendingPlacements: [], pendingPick: null, pendingSkipped: 0, products: {},
  });
});
afterEach(() => { document.body.innerHTML = ''; });

it('turns every hand-off product into a chip (nothing is added to the scene), persists them, then acknowledges once', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!, { anchorType: 'SURFACE' }), prod(ids[2]!)] as never);
  const view = await mount();
  await send(message('h1', [ids[0]!, ids[1]!, ids[2]!]));
  expect(addItem).not.toHaveBeenCalled();
  expect(useEditorStore.getState().pendingPlacements.map((e) => [e.productId, e.source])).toEqual([[ids[0], 'capture'], [ids[1], 'capture'], [ids[2], 'capture']]);
  expect(posted).toEqual([{ type: 'placePendingAck', handoffId: 'h1' }]);
  expect(handoffHandled('design', 'h1')).toBe(true);
  expect(readPendingEntries('design')).toHaveLength(3);
  await view.unmount();
});

it('applies the plan quota per item and counts the products that could not be added', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!, { anchorType: 'SURFACE' }), prod(ids[2]!), prod(ids[3]!, { asset: null })] as never);
  const view = await mount(2);
  await send(message('h2', ids));
  // the first two chips use the two slots; the third and the model-less fourth are skipped
  expect(addItem).not.toHaveBeenCalled();
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  expect(useEditorStore.getState().pendingSkipped).toBe(2);
  await view.unmount();
});

it('ignores a repeated handoffId (only acknowledges it), also after a remount', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!, { anchorType: 'SURFACE' })] as never);
  const first = await mount();
  await send(message('h3', [ids[0]!, ids[1]!]));
  await send(message('h3', [ids[0]!, ids[1]!]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  expect(posted).toHaveLength(2);
  await first.unmount();
  // a WebView remount: fresh page state (store emptied), same storage; the host re-sends the unacknowledged list
  useEditorStore.setState({ pendingPlacements: [] });
  const second = await mount();
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2); // hydrated from the persisted tray
  await send(message('h3', [ids[0]!, ids[1]!]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  expect(posted.at(-1)).toEqual({ type: 'placePendingAck', handoffId: 'h3' });
  await second.unmount();
});

it('ignores and does not acknowledge a hand-off for another design (it stays queued for that design), and dedups product ids', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!)] as never);
  const view = await mount();
  await send(message('other-1', [ids[0]!], 'another-design'));
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(posted).toEqual([]);
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(0);
  expect(takePlacePending('another-design')).toHaveLength(1);
  await send(message('d-1', [ids[0]!, ids[1]!, ids[0]!.toUpperCase(), ids[1]!]));
  expect(vi.mocked(fetchProductsBatch).mock.calls[0]![0]).toEqual([ids[0], ids[1]]);
  expect(useEditorStore.getState().pendingPlacements.map((e) => e.productId)).toEqual([ids[0], ids[1]]);
  await view.unmount();
});

it('follows another tab: a storage event replaces the tray, so a chip removed there does not come back; our own echo is not rewritten', async () => {
  writePendingEntries('design', [0, 1].map((i) => ({ id: `e${i}`, productId: ids[i]!, source: 'capture' as const })));
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!)] as never);
  const view = await mount();
  await act(async () => {});
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  // the other tab removes e0 (and writes the key)
  writePendingEntries('design', [{ id: 'e1', productId: ids[1]!, source: 'capture' }]);
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: pendingStorageKey('design') })); });
  expect(useEditorStore.getState().pendingPlacements.map((e) => e.id)).toEqual(['e1']);
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  await act(async () => { useEditorStore.setState({ pendingPlacements: [...useEditorStore.getState().pendingPlacements] }); });
  expect(setItem).not.toHaveBeenCalled(); // same content: nothing to echo
  setItem.mockRestore();
  // the other tab empties the key entirely
  window.localStorage.removeItem(pendingStorageKey('design'));
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: pendingStorageKey('design') })); });
  expect(useEditorStore.getState().pendingPlacements).toEqual([]);
  await view.unmount();
});

it('forgets handled hand-off ids older than 30 days', () => {
  window.localStorage.setItem(pendingStorageKey('design'), JSON.stringify({ entries: [], handled: [{ id: 'old', at: Date.now() - HANDLED_TTL_MS - 1000 }, { id: 'fresh', at: Date.now() - 1000 }] }));
  expect(handoffHandled('design', 'old')).toBe(false);
  expect(handoffHandled('design', 'fresh')).toBe(true);
});

it('a message that arrives before the editor mounted is queued and handled once it does', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[1]!, { anchorType: 'SURFACE' })] as never);
  receivePlacePending(message('h4', [ids[1]!]));
  const view = await mount();
  await act(async () => {});
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(1);
  await view.unmount();
});

it('waits for the plan limit and records nothing when the product fetch fails (the host re-sends)', async () => {
  vi.mocked(fetchProductsBatch).mockRejectedValue(new Error('offline'));
  const waiting = await mount(undefined);
  await send(message('h5', [ids[0]!]));
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  await waiting.unmount();
  const view = await mount(null);
  await act(async () => {});
  expect(handoffHandled('design', 'h5')).toBe(false);
  expect(posted).toEqual([]);
  expect(addItem).not.toHaveBeenCalled();
  await view.unmount();
});

it('drops hydrated chips whose product is gone or has no model, keeps the others', async () => {
  const entries = [0, 1, 2].map((i) => ({ id: `e${i}`, productId: ids[i]!, source: 'capture' as const }));
  writePendingEntries('design', entries);
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' }), prod(ids[1]!, { asset: null })] as never);
  const view = await mount();
  await act(async () => {});
  expect(useEditorStore.getState().pendingPlacements.map((e) => e.id)).toEqual(['e0']);
  expect(readPendingEntries('design').map((e) => e.id)).toEqual(['e0']);
  await view.unmount();
});

it('never takes a bundle from a hand-off', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { bundleMembers: [{}] })] as never);
  const view = await mount();
  await send(message('h6', [ids[0]!]));
  expect(addItem).not.toHaveBeenCalled();
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(0);
  expect(useEditorStore.getState().pendingSkipped).toBe(1);
  await view.unmount();
});

const K = (n: number) => `s-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const withItems = (handoffId: string, items: { productId: string; key?: string }[]) => ({ ...message(handoffId, [...new Set(items.map((i) => i.productId))]), items });

it('M9-1f B1: items become one chip each; a keyed chip has the deterministic id and keeps its key, an unkeyed one is unique by product', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' }), prod(ids[1]!)] as never);
  const view = await mount();
  await send(withItems('i1', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }, { productId: ids[0]!, key: K(1) }, { productId: ids[1]! }, { productId: ids[1]! }]));
  const chips = useEditorStore.getState().pendingPlacements;
  expect(chips.map((e) => [e.productId, e.key])).toEqual([[ids[0], K(1)], [ids[0], K(2)], [ids[1], undefined]]);
  expect(chips.slice(0, 2).map((e) => e.id)).toEqual([pendingKeyId(K(1)), pendingKeyId(K(2))]);
  expect(vi.mocked(fetchProductsBatch).mock.calls[0]![0]).toEqual([ids[0], ids[1]]);
  // The persisted tray keeps the key; a remount reads it back.
  expect(readPendingEntries('design').map((e) => e.key)).toEqual([K(1), K(2), undefined]);
  expect(posted).toEqual([{ type: 'placePendingAck', handoffId: 'i1' }]);
  await view.unmount();
});

it('M9-1f B1: an unkeyed chip uses one quota slot each (three unkeyed items of one product against a limit of two)', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' })] as never);
  const view = await mount(2);
  await send(withItems('i2', [{ productId: ids[0]! }, { productId: ids[0]! }, { productId: ids[0]! }]));
  // unkeyed chips are unique by product: one chip, no quota issue
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(1);
  await view.unmount();
});

it('M9-4 P3 S3: keyed chips are only checked for being trayable at hand-off (no quota check, no slot used), so a user at the limit still gets them; unkeyed ones keep the quota', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' }), prod(ids[1]!), prod(ids[2]!, { asset: null })] as never);
  const view = await mount(0);
  // limit 0: nothing counted may be placed; a keyed chip's free placement is decided later, a model-less keyed chip never enters the tray
  await send(withItems('s3', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }, { productId: ids[0]!, key: K(3) }, { productId: ids[2]!, key: K(4) }, { productId: ids[1]! }]));
  const chips = useEditorStore.getState().pendingPlacements;
  expect(chips.map((e) => e.key)).toEqual([K(1), K(2), K(3)]);
  // the model-less keyed chip and the unkeyed one (counted, limit 0) are skipped
  expect(useEditorStore.getState().pendingSkipped).toBe(2);
  await view.unmount();
});

it('M9-4 P3 S3: keyed chips do not use up quota slots of the unkeyed chips that follow', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' }), prod(ids[1]!), prod(ids[2]!)] as never);
  const view = await mount(2);
  await send(withItems('s3b', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }, { productId: ids[0]!, key: K(3) }, { productId: ids[1]! }, { productId: ids[2]! }]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(5);
  expect(useEditorStore.getState().pendingSkipped).toBe(0);
  await view.unmount();
});

it('M9-1f B1: a repeated hand-off id, a remount and a new hand-off with the same keys add nothing twice; a placed key is never re-added', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!, { anchorType: 'SURFACE' })] as never);
  const first = await mount();
  await send(withItems('i3', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }]));
  await send(withItems('i3', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  await first.unmount();
  useEditorStore.setState({ pendingPlacements: [] });
  const second = await mount();
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2); // hydrated, with their keys
  await send(withItems('i3', [{ productId: ids[0]!, key: K(1) }]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  // A different hand-off id with the same keys (a rebuild): still two chips, and not counted as skipped.
  await send(withItems('i4', [{ productId: ids[0]!, key: K(1) }, { productId: ids[0]!, key: K(2) }]));
  expect(useEditorStore.getState().pendingPlacements).toHaveLength(2);
  expect(useEditorStore.getState().pendingSkipped).toBe(0);
  // A key placed earlier (its chip gone) is not brought back.
  markKeyPlaced('design', K(3));
  await send(withItems('i5', [{ productId: ids[0]!, key: K(3) }]));
  expect(useEditorStore.getState().pendingPlacements.map((e) => e.key)).toEqual([K(1), K(2)]);
  expect(useEditorStore.getState().pendingSkipped).toBe(0);
  await second.unmount();
});

it('M9-1f B1: an older host (productIds only, no items) still gets one chip per product', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([prod(ids[0]!), prod(ids[1]!)] as never);
  const view = await mount();
  await send(message('i6', [ids[0]!, ids[1]!]));
  expect(useEditorStore.getState().pendingPlacements.map((e) => [e.productId, e.key])).toEqual([[ids[0], undefined], [ids[1], undefined]]);
  await view.unmount();
});

it('M9-1f N5: clearAllPendingTrays removes every design record and the in-memory copy, and leaves other keys alone', () => {
  writePendingEntries('design', [{ id: 'a', productId: ids[0]!, source: 'capture' }]);
  writePendingEntries('other', [{ id: 'b', productId: ids[1]!, source: 'home' }]);
  window.localStorage.setItem('keyif.unrelated', 'x');
  expect(readPendingEntries('design')).toHaveLength(1);
  clearAllPendingTrays();
  expect(window.localStorage.getItem(pendingStorageKey('design'))).toBeNull();
  expect(window.localStorage.getItem(pendingStorageKey('other'))).toBeNull();
  expect(window.localStorage.getItem('keyif.unrelated')).toBe('x');
  expect(readPendingEntries('design')).toEqual([]);
  expect(readPendingEntries('other')).toEqual([]);
});

it('M9-1f N5: clearAllPendingTrays never throws when storage is blocked', () => {
  const spy = vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('blocked'); });
  expect(() => clearAllPendingTrays()).not.toThrow();
  spy.mockRestore();
});
