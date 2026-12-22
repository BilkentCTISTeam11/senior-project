// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { fetchProductsBatch } from './editor.api';
import { PendingPlacementsTray } from './PendingPlacementsTray';
import { registerSurfaceCameraTarget } from './surfaceCamera';
import { setCarrierLookup } from './match/carrierPlacement';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'tr' }, t: (key: string, o?: { name?: string; count?: number; carrier?: string; note?: string }) => `${key}${o?.name ? `:${o.name}` : ''}${o?.count !== undefined ? `:${o.count}` : ''}${o?.carrier ? `:${o.carrier}` : ''}${o?.note ? `:${o.note}` : ''}` }),
}));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(8, 8), ceilingHeight: 4,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const product = (patch: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'host-product', slug: 'nightstand', name: 'Nightstand', width: 1.2, depth: 1, height: 0.8, price: 1, currency: 'TRY', anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true, fixtureType: 'NONE', thumbnailUrl: null, available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], assetVersions: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: '/inert.glb', heightMap: { n: 2, min: [0.7, 0.7, 0.7, 0.7], max: [0.75, 0.75, 0.75, 0.75] } },
  ...patch,
});
const host = product({});
const lamp = product({ id: 'lamp-product', name: 'Lamp', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR', 'WALL'], carriesItems: false, asset: { id: 'la', version: 1, tier: 'TIER_1', glbUrl: '/lamp.glb' } });
const chair = product({ id: 'chair-product', name: 'Chair', width: 0.5, depth: 0.5, height: 0.9, carriesItems: false });
const hostItem: PlacedItem = { id: 'host', productId: 'host-product', assetVersion: 1, variantId: null, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 }, rotationY: 0, origin: 'MANUAL' };
const scene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const state = () => useEditorStore.getState();
function load(items: PlacedItem[]) {
  state().load({ designId: 'design', roomId: 'room', name: 't', version: 1, room, scene: scene(items), products: [host, lamp, chair] });
  registerSurfaceCameraTarget(() => ({ x: 3, z: 3 }));
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, placementLimit: null });
}
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
async function render() { await act(async () => { root.render(<PendingPlacementsTray />); }); }
const q = (id: string) => element.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const err = (productId: string) => q(`pending-place-${productId}`)?.closest('li')?.querySelector<HTMLElement>('[data-testid^="pending-error-"]') ?? null;
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });

beforeEach(() => {
  element = document.createElement('div'); document.body.appendChild(element); root = createRoot(element);
  vi.clearAllMocks();
  useEditorStore.setState({ pendingPlacements: [], pendingPick: null, pendingSkipped: 0 });
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; });

it('renders nothing for an empty tray, and labelled chips otherwise', async () => {
  load([hostItem]);
  await render();
  expect(element.innerHTML).toBe('');
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  const region = element.querySelector('[role="region"]');
  expect(region?.getAttribute('aria-label')).toBe('editor.pending.title');
  expect(q('pending-place-lamp-product')?.getAttribute('aria-label')).toBe('editor.pending.placeLabel:Lamp');
  expect(q('pending-remove-lamp-product')?.getAttribute('aria-label')).toBe('editor.pending.removeLabel:Lamp');
  expect(element.querySelector('[role="status"]')?.textContent).toBe('editor.pending.count:1');
});

it('Yerleştir opens the host pick; the chip stays until the item is placed, and a cancelled pick keeps it', async () => {
  load([hostItem]);
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  await click(q('pending-place-lamp-product'));
  expect(state().surfacePick).not.toBeNull();
  expect(state().pendingPlacements).toHaveLength(1);
  expect(element.innerHTML).toBe(''); // hidden while the pick banner is open
  state().cancelSurfacePick();
  expect(state().pendingPlacements).toHaveLength(1);
  await render();
  await click(q('pending-place-lamp-product'));
  expect(state().placeSurface()).toBe(true);
  expect(state().scene!.items.some((i) => i.anchor === 'SURFACE' && i.parentItemId === 'host')).toBe(true);
  expect(state().pendingPlacements).toHaveLength(0);
  expect(state().pendingPick).toBeNull();
});

it('says "add a table first" when there is no host, and keeps the chip', async () => {
  load([]);
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.pending.needHost');
  expect(q('pending-place-lamp-product')?.getAttribute('aria-describedby')).toBe(err('lamp-product')?.id);
  expect(state().pendingPlacements).toHaveLength(1);
  expect(state().placementNotice).toBeNull();
});

it('a non-SURFACE chip is placed at its default spot and removed at once', async () => {
  load([]);
  state().addPendingPlacements([{ productId: 'chair-product', source: 'home' }]);
  await render();
  await click(q('pending-place-chair-product'));
  expect(state().scene!.items.map((i) => i.productId)).toEqual(['chair-product']);
  expect(state().pendingPlacements).toHaveLength(0);
});

it('Kaldır drops the chip without placing anything and moves focus to the next chip', async () => {
  load([hostItem]);
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }, { productId: 'chair-product', source: 'capture' }]);
  await render();
  await click(q('pending-remove-lamp-product'));
  await act(async () => {});
  expect(state().pendingPlacements.map((e) => e.productId)).toEqual(['chair-product']);
  expect(state().scene!.items).toHaveLength(1);
  expect(document.activeElement).toBe(q('pending-place-chair-product'));
});

it('refuses a model-less product, a bundle and a quota hit with a message and keeps the chip', async () => {
  load([hostItem]);
  useEditorStore.setState({ products: { ...state().products, 'lamp-product': { ...lamp, asset: null }, 'chair-product': { ...chair, bundleMembers: [{}] as never } } });
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }, { productId: 'chair-product', source: 'capture' }]);
  await render();
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.no3dModel');
  await click(q('pending-place-chair-product'));
  expect(err('chair-product')?.textContent).toBe('editor.pending.failed'); // a bundle: refused, and said so
  expect(state().scene!.items).toHaveLength(1);
  expect(state().pendingPlacements).toHaveLength(2);
  useEditorStore.setState({ products: { ...state().products, 'lamp-product': lamp }, placementLimit: 1 });
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.placementLimit');
  expect(state().surfacePick).toBeNull();
});

it('refuses an unavailable product with a visible message, and says so when the plan limit is still unknown', async () => {
  load([hostItem]);
  useEditorStore.setState({ products: { ...state().products, 'lamp-product': { ...lamp, available: false } } });
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.pending.unavailable');
  useEditorStore.setState({ products: { ...state().products, 'lamp-product': lamp }, placementLimit: undefined });
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.pending.failed');
});

it('fetches a product that is not in the store yet before placing, and shows an error when that fails', async () => {
  load([hostItem]);
  const { 'lamp-product': _gone, ...rest } = state().products;
  useEditorStore.setState({ products: rest });
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  vi.mocked(fetchProductsBatch).mockRejectedValueOnce(new Error('offline'));
  await click(q('pending-place-lamp-product'));
  expect(err('lamp-product')?.textContent).toBe('editor.pending.failed');
  expect(state().pendingPlacements).toHaveLength(1);
  vi.mocked(fetchProductsBatch).mockResolvedValueOnce([lamp]);
  await click(q('pending-place-lamp-product'));
  expect(fetchProductsBatch).toHaveBeenLastCalledWith(['lamp-product']);
  expect(state().surfacePick).not.toBeNull(); // the fetched product opened the host pick
  expect(err('lamp-product')).toBeNull();
});

it('lists the chips as a list', async () => {
  load([hostItem]);
  state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture' }]);
  await render();
  expect(element.querySelector('ul')?.getAttribute('role')).toBe('list');
});

it('shows and dismisses the skipped count', async () => {
  load([hostItem]);
  useEditorStore.setState({ pendingSkipped: 2 });
  await render();
  expect(element.querySelector('[data-testid="pending-status"]')?.textContent).toBe('editor.pending.skipped:2');
  await click(element.querySelector('button'));
  expect(state().pendingSkipped).toBe(0);
});

it('M9-1f B1: a carrier note names the scanned object the chip rested on, and the second tap opens the host pick', async () => {
  load([hostItem]);
  const box = { id: 'box-1', category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN' as const, width: 1, depth: 1, height: 0.8, position: { x: 3, y: 0, z: 3 }, rotationY: 0, visible: true, userCorrected: false };
  useEditorStore.setState({ room: { ...room, capturedObjects: [box] } });
  const key = 's-00000000-0000-4000-8000-000000000001';
  setCarrierLookup((k) => k === key ? { carrierId: 'box-1', carrierCategory: 'sofa', local: [0, 0] } : undefined);
  try {
    state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture', key }]);
    await render();
    await click(q('pending-place-lamp-product'));
    expect(err('lamp-product')?.textContent).toBe('editor.pending.carrierNotReplaced:kanepe');
    expect(state().pendingPlacements).toHaveLength(1);
    await click(q('pending-place-lamp-product'));
    expect(state().surfacePick).not.toBeNull(); // no dead end: the normal host pick
  } finally { setCarrierLookup(null); }
});

it('M9-1f B1: a warned chip re-runs the carrier plan on its next tap: once the replacement exists the guest is placed on it (no host pick)', async () => {
  load([]);
  const box = { id: 'box-1', category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN' as const, width: 1, depth: 1, height: 0.8, position: { x: 3, y: 0, z: 3 }, rotationY: 0, visible: true, userCorrected: false };
  useEditorStore.setState({ room: { ...room, capturedObjects: [box] } });
  const key = 's-00000000-0000-4000-8000-000000000001';
  setCarrierLookup((k) => k === key ? { carrierId: 'box-1', carrierCategory: 'sofa', local: [0.1, 0] } : undefined);
  try {
    state().addPendingPlacements([{ productId: 'lamp-product', source: 'capture', key }]);
    await render();
    await click(q('pending-place-lamp-product'));
    expect(err('lamp-product')?.textContent).toBe('editor.pending.carrierNotReplaced:kanepe');
    // The AUTO apply lands: the replacement host and the edit that links it to the box.
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, items: [hostItem], capturedEdits: [{ capturedId: 'box-1', replacedByItemId: 'host' }] } }));
    await click(q('pending-place-lamp-product'));
    expect(state().surfacePick).toBeNull(); // not the host pick
    expect(state().pendingPlacements).toHaveLength(0);
    const guest = state().scene!.items.find((item) => item.productId === 'lamp-product');
    expect(guest).toMatchObject({ anchor: 'SURFACE', parentItemId: 'host', origin: 'MANUAL' });
  } finally { setCarrierLookup(null); }
});

const KEY_1 = 's-00000000-0000-4000-8000-000000000101';
const KEY_2 = 's-00000000-0000-4000-8000-000000000102';
const KEY_3 = 's-00000000-0000-4000-8000-000000000103';
const sofaBox = { id: 'box-1', category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN' as const, width: 1, depth: 1, height: 0.8, position: { x: 3, y: 0, z: 3 }, rotationY: 0, visible: true, userCorrected: false };

it('S2: keyed chips of one product carry the carrier word and an ordinal in the name and on screen, data-key, and an error testid by entry id', async () => {
  load([hostItem]);
  useEditorStore.setState({ room: { ...room, capturedObjects: [sofaBox] } });
  setCarrierLookup((k) => [KEY_1, KEY_2].includes(k) ? { carrierId: 'box-1', carrierCategory: 'sofa', local: [0, 0] } : undefined);
  try {
    state().addPendingPlacements([KEY_1, KEY_2, KEY_3].map((key) => ({ productId: 'lamp-product', source: 'b1' as const, key })));
    await render();
    const labels = [...element.querySelectorAll('[data-pending-place]')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([
      'editor.pending.placeLabelNote:Lamp:editor.pending.chipOn:kanepe, 1/3',
      'editor.pending.placeLabelNote:Lamp:editor.pending.chipOn:kanepe, 2/3',
      'editor.pending.placeLabelNote:Lamp:3/3', // no carrier known for this key: the ordinal alone
    ]);
    expect(new Set(labels).size).toBe(3); // distinguishable
    expect(element.querySelectorAll('li[data-key]')).toHaveLength(3);
    expect(element.querySelector(`[data-testid="pending-note-pend-${KEY_1}"]`)?.textContent).toBe('editor.pending.chipOn:kanepe, 1/3');
    expect(element.querySelector(`[data-testid="pending-note-pend-${KEY_3}"]`)?.textContent).toBe('3/3'); // no carrier known: the ordinal alone
    expect(element.querySelector('li[data-key]')?.getAttribute('data-key')).toBe(KEY_1);
  } finally { setCarrierLookup(null); }
});

it('S2: a tray error is tagged by the entry id (two chips of one product keep apart)', async () => {
  load([]);
  state().addPendingPlacements([KEY_1, KEY_2].map((key) => ({ productId: 'lamp-product', source: 'b1' as const, key })));
  await render();
  await click(element.querySelector('[data-pending-place]'));
  expect(element.querySelector(`[data-testid="pending-error-pend-${KEY_1}"]`)?.textContent).toBe('editor.pending.needHost');
  expect(element.querySelector(`[data-testid="pending-error-pend-${KEY_2}"]`)).toBeNull();
});

it('S1: after a chip is placed the focus moves to the chip that took its place, and to the editor when the tray is empty', async () => {
  load([]);
  const editorRoot = document.createElement('div');
  editorRoot.setAttribute('data-testid', 'editor');
  editorRoot.tabIndex = -1;
  document.body.appendChild(editorRoot);
  try {
    state().addPendingPlacements([{ productId: 'chair-product', source: 'home' }, { productId: 'chair-product', source: 'home' }]);
    await render();
    await click(element.querySelector('[data-pending-place]'));
    await act(async () => {});
    expect(state().pendingPlacements).toHaveLength(1);
    expect(document.activeElement).toBe(element.querySelector('[data-pending-place]'));
    await click(element.querySelector('[data-pending-place]'));
    await act(async () => {});
    expect(state().pendingPlacements).toHaveLength(0);
    expect(document.activeElement).toBe(editorRoot);
  } finally { editorRoot.remove(); }
});
