// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import {
  DEFAULT_DOOR_76_PRODUCT_ID,
  DEFAULT_DOOR_96_PRODUCT_ID,
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_SPOT_PRODUCT_ID,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  defaultSpotLayout,
} from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { placeDecision } from './placementLimit';
import {
  defaultSpotsEligible,
  newRoomSearch,
  placementSearch,
  useEditorIntents,
  usableDefaultSpot,
} from './usePlaceProduct';

const account = vi.hoisted(() => ({ data: { entitlements: { placementsPerDesign: { limit: 1 } } } as unknown }));
vi.mock('../auth/auth.api', () => ({ useMe: () => account }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const id = '0192f0a1-7c3e-7000-8000-000000000000';
const product = { asset: { id, version: 1, tier: 'desktop', glbUrl: '/chair.glb' } };
const addItem = vi.fn();
const applyNewRoomDefaults = vi.fn((_input: unknown) => ({ wall: true, floor: true, spots: 4 }));
const room = (source: RoomDocument['source'] = 'TEMPLATE'): RoomDocument => ({
  schemaVersion: 1, source, originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 5), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const spotProduct = {
  id: DEFAULT_SPOT_PRODUCT_ID, available: true, fixtureType: 'SPOT', anchorType: 'CEILING',
  asset: { id: 'spot-asset', version: 1, tier: 'TIER_1', glbUrl: '/spot.glb' },
};
beforeEach(() => {
  account.data = { entitlements: { placementsPerDesign: { limit: 1 } } };
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  useEditorStore.setState({
    designId: 'design', version: 1, readOnly: false, room: room(), scene: emptyScene('r'), addItem, applyNewRoomDefaults,
  });
});
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllEnvs(); });
it('decides no model, quota at/over the limit, zero, finite and unlimited placement', () => {
  expect(placeDecision(undefined, 0, null)).toBe('no3d');
  expect(placeDecision({ asset: null }, 0, 0)).toBe('no3d');
  expect(placeDecision({ asset: { ...product.asset, glbUrl: null } }, 0, 10)).toBe('no3d');
  expect(placeDecision(product, 0, 0)).toBe('quota');
  expect(placeDecision(product, 1, 1)).toBe('quota');
  expect(placeDecision(product, 2, 1)).toBe('quota');
  expect(placeDecision(product, 0, 1)).toBe('place');
  expect(placeDecision(product, 500, null)).toBe('place');
  expect(placementSearch('abc')).toBe('');
});
const applyDoor = vi.fn(async (_input: { openingId: string; product: unknown; patch?: unknown; history?: boolean }) => undefined);
function Harness() { const { notice, spotsAdded } = useEditorIntents('design', true, applyDoor); return <div data-spots={spotsAdded}>{notice}</div>; }
async function mount(search: string) {
  const router = createMemoryRouter([{ path: '/editor/design', element: <Harness /> }], { initialEntries: [`/editor/design${search}`] });
  const element = document.createElement('div'); document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<StrictMode><RouterProvider router={router} /></StrictMode>); });
  return { router, element, unmount: () => act(() => root.unmount()) };
}
it('consumes once even in StrictMode and preserves other query parameters', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([product as never]);
  const view = await mount(`?perf=1&place=${id}`);
  expect(fetchProductsBatch).toHaveBeenCalledTimes(1);
  expect(addItem).toHaveBeenCalledTimes(1);
  expect(view.router.state.location.search).toBe('?perf=1');
  view.unmount();
});
it('checks the latest item count after the product fetch and links to quota plans', async () => {
  let resolve!: (products: never[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = await mount(`?place=${id}`);
  useEditorStore.setState({ scene: { ...emptyScene('r'), items: [{} as never] } });
  await act(async () => { resolve([product as never]); });
  expect(addItem).not.toHaveBeenCalled();
  expect(view.element.querySelector('a')?.getAttribute('href')).toBe('/plans');
  expect(view.router.state.location.search).toBe('');
  view.unmount();
});
it('ignores invalid placement ids', async () => {
  const view = await mount('?place=bad');
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  view.unmount();
});

it('builds the creation-page search: newRoom, with a valid place id kept', () => {
  expect(newRoomSearch(null)).toBe('?newRoom=1');
  expect(newRoomSearch('bad')).toBe('?newRoom=1');
  expect(newRoomSearch(id)).toBe(`?newRoom=1&place=${id}`);
});

it('MOD-9d: the creation-page search keeps a configurator compose draft next to a valid place, within the length cap', () => {
  expect(newRoomSearch(id, 'eyJ4IjoxfQ==')).toBe(`?newRoom=1&place=${id}&compose=eyJ4IjoxfQ%3D%3D`);
  expect(newRoomSearch(id, null)).toBe(`?newRoom=1&place=${id}`);
  expect(newRoomSearch(id, '')).toBe(`?newRoom=1&place=${id}`);
  expect(newRoomSearch(id, 'a'.repeat(5000))).toBe(`?newRoom=1&place=${id}`);
  expect(newRoomSearch('bad', 'abc')).toBe('?newRoom=1');
});

it('accepts only an available ceiling SPOT with a model as the default spot', () => {
  expect(usableDefaultSpot(spotProduct as never)).toBe(true);
  expect(usableDefaultSpot(undefined)).toBe(false);
  expect(usableDefaultSpot({ ...spotProduct, available: false } as never)).toBe(false);
  expect(usableDefaultSpot({ ...spotProduct, fixtureType: 'PENDANT' } as never)).toBe(false);
  expect(usableDefaultSpot({ ...spotProduct, anchorType: 'FLOOR' } as never)).toBe(false);
  expect(usableDefaultSpot({ ...spotProduct, asset: null } as never)).toBe(false);
  expect(usableDefaultSpot({ ...spotProduct, id }  as never)).toBe(false);
});

it('is eligible only for an empty, unsaved, editable template/configurator design without default spots', () => {
  const base = useEditorStore.getState();
  expect(defaultSpotsEligible(base, 'design')).toBe(true);
  for (const source of ['CONFIGURATOR_RECT', 'CONFIGURATOR_POLYGON'] as const)
    expect(defaultSpotsEligible({ ...base, room: room(source) }, 'design')).toBe(true);
  expect(defaultSpotsEligible({ ...base, room: room('CAPTURE') }, 'design')).toBe(false);
  expect(defaultSpotsEligible({ ...base, room: { ...room(), source: 'OTHER' as never } }, 'design')).toBe(false);
  expect(defaultSpotsEligible(base, 'other-design')).toBe(false);
  expect(defaultSpotsEligible({ ...base, scene: { ...emptyScene('r'), items: [{} as never] } }, 'design')).toBe(false);
  expect(defaultSpotsEligible({ ...base, version: 2 }, 'design')).toBe(false);
  expect(defaultSpotsEligible({ ...base, readOnly: true }, 'design')).toBe(false);
  const listed = { ...emptyScene('r'), lighting: { ...emptyScene('r').lighting, defaultSpotIds: ['x'] } };
  expect(defaultSpotsEligible({ ...base, scene: listed }, 'design')).toBe(false);
  expect(defaultSpotsEligible(base, 'design', false)).toBe(false);
});

it('places the default spots of a new room once, stripping every intent parameter in ONE navigation', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([spotProduct as never]);
  const view = await mount(`?perf=1&newRoom=1&panel=lighting&focus=x`);
  const navigations: string[] = [];
  view.router.subscribe((state) => navigations.push(state.location.search));
  await act(async () => {});
  expect(fetchProductsBatch).toHaveBeenCalledTimes(1);
  expect(fetchProductsBatch).toHaveBeenCalledWith([
    DEFAULT_WALL_SURFACE_PRODUCT_ID, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, DEFAULT_DOOR_PRODUCT_ID, DEFAULT_SPOT_PRODUCT_ID,
  ]);
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(1);
  expect(applyNewRoomDefaults).toHaveBeenCalledWith({
    wall: null, floor: null, spots: { product: spotProduct, points: defaultSpotLayout(room()).points },
  });
  expect(view.router.state.location.search).toBe('?perf=1');
  expect(navigations.length).toBeLessThanOrEqual(1);
  expect(view.element.querySelector('div[data-spots]')?.getAttribute('data-spots')).toBe('4');
  view.unmount();
});

it('newRoom + place: the spots first, then the product (counted without the spots)', async () => {
  const order: string[] = [];
  applyNewRoomDefaults.mockImplementation(() => { order.push('spots'); return { wall: false, floor: false, spots: 4 }; });
  addItem.mockImplementation(() => { order.push('product'); });
  vi.mocked(fetchProductsBatch).mockImplementation(async (ids) => (ids.includes(DEFAULT_SPOT_PRODUCT_ID) ? [spotProduct] : [product]) as never);
  const view = await mount(`?newRoom=1&place=${id}`);
  await act(async () => {});
  expect(vi.mocked(fetchProductsBatch).mock.calls).toEqual([
    [[DEFAULT_WALL_SURFACE_PRODUCT_ID, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, DEFAULT_DOOR_PRODUCT_ID, DEFAULT_SPOT_PRODUCT_ID]],
    [[id]],
  ]);
  expect(order).toEqual(['spots', 'product']);
  expect(view.router.state.location.search).toBe('');
  view.unmount();
});

it.each([
  ['a design with items', () => useEditorStore.setState({ scene: { ...emptyScene('r'), items: [{} as never] } })],
  ['a saved design (version 2)', () => useEditorStore.setState({ version: 2 })],
])('refuses %s without fetching, and still strips newRoom', async (_, arrange) => {
  arrange();
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(applyNewRoomDefaults).not.toHaveBeenCalled();
  expect(view.router.state.location.search).toBe('');
  view.unmount();
});

it.each([
  ['an unavailable product', () => vi.mocked(fetchProductsBatch).mockResolvedValue([{ ...spotProduct, available: false } as never])],
  ['a missing product', () => vi.mocked(fetchProductsBatch).mockResolvedValue([])],
  ['a fetch error', () => vi.mocked(fetchProductsBatch).mockRejectedValue(new Error('offline'))],
])('places nothing and shows no error for %s', async (_, arrange) => {
  arrange();
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).not.toHaveBeenCalled();
  expect(view.element.textContent).toBe('');
  view.unmount();
});

it('re-checks the store after the fetch: a design that got items meanwhile gets no spots', async () => {
  let resolve!: (products: never[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = await mount('?newRoom=1');
  useEditorStore.setState({ scene: { ...emptyScene('r'), items: [{} as never] } });
  await act(async () => { resolve([spotProduct as never]); });
  expect(applyNewRoomDefaults).not.toHaveBeenCalled();
  view.unmount();
});

it('a WebView remount replays the URL: placed again while the server design is still empty, nothing once saved', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([spotProduct as never]);
  const first = await mount('?newRoom=1');
  await act(async () => {});
  first.unmount();
  // Unsaved: the reloaded design is still empty (version 1) → placing again is correct.
  const again = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(2);
  again.unmount();
  // Saved: the reloaded design has the spots (version 2) → nothing.
  useEditorStore.setState({ version: 2, scene: { ...emptyScene('r'), items: [{} as never] } });
  const saved = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(2);
  saved.unmount();
});

it('places default spots before the account has loaded; the place step waits for it', async () => {
  account.data = undefined;
  vi.mocked(fetchProductsBatch).mockResolvedValue([spotProduct as never]);
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(1);
  view.unmount();
  vi.clearAllMocks();
  const waiting = await mount(`?place=${id}`);
  await act(async () => {});
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(waiting.router.state.location.search).toBe(`?place=${id}`);
  waiting.unmount();
});

it('a WebView remount that still carries ?place= places the product again; the app therefore drops `place` after the first ready', async () => {
  // Probe for M9-1f part 2 (repeat-on-reload): the page cannot tell a replayed source URL from a fresh intent, so the repeat is fixed host
  // side (apps/mobile `useOneShotPlace`, tested there). The page keeps placing whenever the URL carries `place`.
  account.data = { entitlements: { placementsPerDesign: { limit: null } } };
  vi.mocked(fetchProductsBatch).mockResolvedValue([product as never]);
  const first = await mount(`?place=${id}`);
  await act(async () => {});
  expect(addItem).toHaveBeenCalledTimes(1);
  first.unmount();
  useEditorStore.setState({ version: 2, scene: { ...emptyScene('r'), items: [{} as never] } });
  const again = await mount(`?place=${id}`);
  await act(async () => {});
  expect(addItem).toHaveBeenCalledTimes(2);
  again.unmount();
  // Without `place` (the second WebView mount of the app) nothing is placed.
  const clean = await mount('?perf=1');
  await act(async () => {});
  expect(addItem).toHaveBeenCalledTimes(2);
  clean.unmount();
});

// ───────────── CV2-19 C: the shared new-room defaults (wall, floor, doors) ─────────────
const surface = (productId: string, target: 'WALL' | 'FLOOR') => ({
  id: productId, kind: 'SURFACE', available: true, surface: { targets: [target], priceUnit: target === 'WALL' ? 'LITRE' : 'M2' },
});
const wallProduct = surface(DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL');
const floorProduct = surface(DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'FLOOR');
const doorProduct = {
  id: DEFAULT_DOOR_PRODUCT_ID, available: true, width: 1.016, height: 2.106,
  opening: { productId: DEFAULT_DOOR_PRODUCT_ID, openingType: 'DOOR', operation: 'SINGLE_LEAF', clearWidth: 0.86, clearHeight: 2.0 },
};
const door = (idOf: string, offset = 1, wallIndex = 0) => ({
  id: idOf, wallIndex, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset, swing: 'INWARD_LEFT' as const,
});
const all = [wallProduct, floorProduct, doorProduct, spotProduct];
const arrangeDoors = (openings: ReturnType<typeof door>[], flush: () => Promise<string | null> = async () => null) => {
  useEditorStore.setState({
    room: { ...room(), openings } as never,
    flushDesignSave: flush,
    dirty: false,
  });
  applyNewRoomDefaults.mockImplementation(() => { useEditorStore.setState({ dirty: true }); return { wall: true, floor: true, spots: 4 }; });
};

it('applies wall, floor and spots in ONE store step, then the doors after the save settled', async () => {
  const order: string[] = [];
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  arrangeDoors([door('d1'), door('d2', 2.2)], async () => { order.push('save'); useEditorStore.setState({ dirty: false }); return null; });
  applyDoor.mockImplementation(async (input) => { order.push(`door:${input.openingId}`); });
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(1);
  expect(applyNewRoomDefaults).toHaveBeenCalledWith({
    wall: wallProduct, floor: floorProduct, spots: { product: spotProduct, points: defaultSpotLayout(room()).points },
  });
  expect(order).toEqual(['save', 'door:d1', 'door:d2']);
  expect(applyDoor.mock.calls[0]![0].product).toBe(doorProduct);
  view.unmount();
});

it('a scan room gets the surfaces and a measured-size door but no spots (and the spot is not even fetched)', async () => {
  const door76 = { ...doorProduct, id: DEFAULT_DOOR_76_PRODUCT_ID, width: 0.916, height: 2.106 };
  const door96 = { ...doorProduct, id: DEFAULT_DOOR_96_PRODUCT_ID, width: 1.116, height: 2.106 };
  vi.mocked(fetchProductsBatch).mockResolvedValue([wallProduct, floorProduct, door76, doorProduct, door96] as never);
  arrangeDoors([door('d1'), { ...door('far', 2.2), width: 1.5 }], async () => { useEditorStore.setState({ dirty: false }); return null; });
  useEditorStore.setState({ room: { ...room('CAPTURE'), openings: [door('d1'), { ...door('far', 2.2), width: 1.5 }] } as never });
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(fetchProductsBatch).toHaveBeenCalledWith([
    DEFAULT_WALL_SURFACE_PRODUCT_ID, DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
    DEFAULT_DOOR_76_PRODUCT_ID, DEFAULT_DOOR_PRODUCT_ID, DEFAULT_DOOR_96_PRODUCT_ID,
  ]);
  expect(applyNewRoomDefaults).toHaveBeenCalledWith({ wall: wallProduct, floor: floorProduct, spots: null });
  // The 0.90 hole takes the 76 leaf (outer 0.916); the 1.50 hole is no leaf width within 5 cm and stays procedural.
  expect(applyDoor.mock.calls.map((c) => [c[0].openingId, (c[0].product as { id: string }).id, c[0].history])).toEqual([['d1', DEFAULT_DOOR_76_PRODUCT_ID, false]]);
  view.unmount();
});

it('with the spots gate closed (existing default spot ids, or ops off) the surfaces and doors still apply, without spots', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  arrangeDoors([door('d1')], async () => { useEditorStore.setState({ dirty: false }); return null; });
  vi.stubEnv('VITE_DEFAULT_SPOTS', 'off');
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledWith({ wall: wallProduct, floor: floorProduct, spots: null });
  expect(applyDoor).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('skips an unavailable or inactive default product and keeps the built-in one', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue([
    { ...wallProduct, available: false }, floorProduct, { ...doorProduct, available: false },
  ] as never);
  arrangeDoors([door('d1')]);
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledWith({ wall: null, floor: floorProduct, spots: null });
  expect(applyDoor).not.toHaveBeenCalled();
  view.unmount();
});

it('a door that does not fit (short interior wall, adjacent window) stays procedural; a fitting one (also in an interior wall) is applied', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  const window = { ...door('w1', 1.9), type: 'WINDOW' as const, width: 1, height: 1, sillHeight: 0.9 };
  arrangeDoors(
    [door('ok', 1, 2)],
    async () => { useEditorStore.setState({ dirty: false }); return null; },
  );
  // wall 1 hosts the overlap door and a window right next to it.
  useEditorStore.setState({ room: { ...useEditorStore.getState().room!, openings: [
    door('overlap', 1, 1), { ...window, wallIndex: 1, offset: 1.9 } as never, door('ok', 1, 2),
  ],
  // An interior wall shorter than the 1.016 m door: TOO_WIDE; a 3 m one takes it (structure doors are included).
  structures: [{ id: 's1', kind: 'WALL', width: 0.95 }, { id: 's2', kind: 'WALL', width: 3 }],
  structureOpenings: [
    { id: 'sShort', structureId: 's1', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 0.05, swing: 'INWARD_LEFT' },
    { id: 'sWide', structureId: 's2', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
  ] } as never });
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyDoor.mock.calls.map((c) => c[0].openingId)).toEqual(['ok', 'sWide']);
  view.unmount();
});

it('stops the remaining doors on a 409, with no retry', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  arrangeDoors([door('d1'), door('d2', 2.2), door('d3', 1, 2)], async () => { useEditorStore.setState({ dirty: false }); return null; });
  applyDoor.mockImplementation(async () => { throw Object.assign(new Error('conflict'), { statusCode: 409, code: 'VERSION_CONFLICT' }); });
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyDoor).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('starts no door when the save did not settle', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  arrangeDoors([door('d1')], async () => 'save failed');
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(applyNewRoomDefaults).toHaveBeenCalledTimes(1);
  expect(applyDoor).not.toHaveBeenCalled();
  view.unmount();
});

it('holds autosave during the door sequence and releases it after, also when a door fails', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  const seen: number[] = [];
  arrangeDoors([door('d1')], async () => { seen.push(useEditorStore.getState().autosaveHold); useEditorStore.setState({ dirty: false }); return null; });
  applyDoor.mockImplementation(async () => { seen.push(useEditorStore.getState().autosaveHold); throw new Error('boom'); });
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(seen).toEqual([1, 1]);
  expect(useEditorStore.getState().autosaveHold).toBe(0);
  view.unmount();
});

it('retries a busy design save up to 3 times, then leaves the doors procedural', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
    const flush = vi.fn(async () => 'editor.roomHeight.designSaveBusy');
    arrangeDoors([door('d1')], flush);
    const view = await mount('?newRoom=1');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(flush).toHaveBeenCalledTimes(4);
    expect(applyDoor).not.toHaveBeenCalled();
    expect(useEditorStore.getState().autosaveHold).toBe(0);
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('a busy save that clears on the second try still lets the doors run', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  let calls = 0;
  arrangeDoors([door('d1')], async () => (++calls < 2 ? 'editor.roomHeight.designSaveBusy' : (useEditorStore.setState({ dirty: false }), null)));
  const view = await mount('?newRoom=1');
  await act(async () => { await new Promise((done) => setTimeout(done, 400)); });
  expect(calls).toBe(2);
  expect(applyDoor).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('does not retry the flush on a refusal that is not "save busy" (a 409 or 422 text)', async () => {
  vi.mocked(fetchProductsBatch).mockResolvedValue(all as never);
  const flush = vi.fn(async () => 'apiErrors.VERSION_CONFLICT');
  arrangeDoors([door('d1')], flush);
  const view = await mount('?newRoom=1');
  await act(async () => { await new Promise((done) => setTimeout(done, 600)); });
  expect(flush).toHaveBeenCalledTimes(1);
  expect(applyDoor).not.toHaveBeenCalled();
  view.unmount();
});

it('OC-42: places a set through addBundle, only when all of its pieces fit the plan', async () => {
  const addBundle = vi.fn(() => ({ ok: true, value: [] }) as { ok: boolean; value?: string[]; reason?: string });
  useEditorStore.setState({ addBundle: addBundle as never });
  const piece = { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product };
  const set = { id, isBundle: true, asset: null, bundleMembers: [piece, piece, piece] };
  expect(placeDecision(set as never, 0, 3)).toBe('place');
  expect(placeDecision(set as never, 1, 3)).toBe('quota');
  expect(placeDecision({ ...set, bundleMembers: [piece, { ...piece, product: { asset: null } }] } as never, 0, null)).toBe('no3d');
  expect(placeDecision({ ...set, bundleMembers: [] } as never, 0, null)).toBe('no3d');
  vi.mocked(fetchProductsBatch).mockResolvedValue([set as never]);

  account.data = { entitlements: { placementsPerDesign: { limit: 2 } } };
  const over = await mount(`?place=${id}`);
  expect(addBundle).not.toHaveBeenCalled();
  expect(over.element.textContent).toContain('editor.placementLimit');
  over.unmount();

  account.data = { entitlements: { placementsPerDesign: { limit: 3 } } };
  const fits = await mount(`?place=${id}`);
  expect(addBundle).toHaveBeenCalledExactlyOnceWith(set);
  expect(addItem).not.toHaveBeenCalled();
  expect(fits.element.textContent).toBe('');
  fits.unmount();

  addBundle.mockReturnValue({ ok: false, reason: 'editor.surface.bundleRefused' });
  const refused = await mount(`?place=${id}`);
  expect(refused.element.textContent).toContain('editor.surface.bundleRefused');
  refused.unmount();
});
