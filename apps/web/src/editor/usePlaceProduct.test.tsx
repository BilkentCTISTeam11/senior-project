// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import { DEFAULT_SPOT_PRODUCT_ID, defaultSpotLayout } from '@keyif/scene-engine';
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
const addDefaultSpots = vi.fn(() => 4);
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
    designId: 'design', version: 1, readOnly: false, room: room(), scene: emptyScene('r'), addItem, addDefaultSpots,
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
function Harness() { const { notice, spotsAdded } = useEditorIntents('design', true); return <div data-spots={spotsAdded}>{notice}</div>; }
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
  expect(fetchProductsBatch).toHaveBeenCalledWith([DEFAULT_SPOT_PRODUCT_ID]);
  expect(addDefaultSpots).toHaveBeenCalledTimes(1);
  expect(addDefaultSpots).toHaveBeenCalledWith(spotProduct, defaultSpotLayout(room()).points);
  expect(view.router.state.location.search).toBe('?perf=1');
  expect(navigations.length).toBeLessThanOrEqual(1);
  expect(view.element.querySelector('div[data-spots]')?.getAttribute('data-spots')).toBe('4');
  view.unmount();
});

it('newRoom + place: the spots first, then the product (counted without the spots)', async () => {
  const order: string[] = [];
  addDefaultSpots.mockImplementation(() => { order.push('spots'); return 4; });
  addItem.mockImplementation(() => { order.push('product'); });
  vi.mocked(fetchProductsBatch).mockImplementation(async (ids) => (ids[0] === DEFAULT_SPOT_PRODUCT_ID ? [spotProduct] : [product]) as never);
  const view = await mount(`?newRoom=1&place=${id}`);
  await act(async () => {});
  expect(vi.mocked(fetchProductsBatch).mock.calls).toEqual([[[DEFAULT_SPOT_PRODUCT_ID]], [[id]]]);
  expect(order).toEqual(['spots', 'product']);
  expect(view.router.state.location.search).toBe('');
  view.unmount();
});

it.each([
  ['a capture room', () => useEditorStore.setState({ room: room('CAPTURE') })],
  ['a design with items', () => useEditorStore.setState({ scene: { ...emptyScene('r'), items: [{} as never] } })],
  ['a saved design (version 2)', () => useEditorStore.setState({ version: 2 })],
  ['existing default spot ids', () =>
    useEditorStore.setState({ scene: { ...emptyScene('r'), lighting: { ...emptyScene('r').lighting, defaultSpotIds: ['x'] } } })],
  ['VITE_DEFAULT_SPOTS=off', () => vi.stubEnv('VITE_DEFAULT_SPOTS', 'off')],
])('refuses %s without fetching, and still strips newRoom', async (_, arrange) => {
  arrange();
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(addDefaultSpots).not.toHaveBeenCalled();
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
  expect(addDefaultSpots).not.toHaveBeenCalled();
  expect(view.element.textContent).toBe('');
  view.unmount();
});

it('re-checks the store after the fetch: a design that got items meanwhile gets no spots', async () => {
  let resolve!: (products: never[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = await mount('?newRoom=1');
  useEditorStore.setState({ scene: { ...emptyScene('r'), items: [{} as never] } });
  await act(async () => { resolve([spotProduct as never]); });
  expect(addDefaultSpots).not.toHaveBeenCalled();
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
  expect(addDefaultSpots).toHaveBeenCalledTimes(2);
  again.unmount();
  // Saved: the reloaded design has the spots (version 2) → nothing.
  useEditorStore.setState({ version: 2, scene: { ...emptyScene('r'), items: [{} as never] } });
  const saved = await mount('?newRoom=1');
  await act(async () => {});
  expect(addDefaultSpots).toHaveBeenCalledTimes(2);
  saved.unmount();
});

it('places default spots before the account has loaded; the place step waits for it', async () => {
  account.data = undefined;
  vi.mocked(fetchProductsBatch).mockResolvedValue([spotProduct as never]);
  const view = await mount('?newRoom=1');
  await act(async () => {});
  expect(addDefaultSpots).toHaveBeenCalledTimes(1);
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
