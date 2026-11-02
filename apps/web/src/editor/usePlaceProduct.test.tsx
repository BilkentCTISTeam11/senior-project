// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import { placeDecision } from './placementLimit';
import { placementSearch, usePlaceProduct } from './usePlaceProduct';

vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 1 } } } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const id = '0192f0a1-7c3e-7000-8000-000000000000';
const product = { asset: { id, version: 1, tier: 'desktop', glbUrl: '/chair.glb' } };
const addItem = vi.fn();
beforeEach(() => { vi.clearAllMocks(); useEditorStore.setState({ designId: 'design', scene: { items: [] } as never, addItem }); });
afterEach(() => { document.body.innerHTML = ''; });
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
function Harness() { const { notice } = usePlaceProduct('design', true); return <div>{notice}</div>; }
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
  useEditorStore.setState({ scene: { items: [{}] } as never });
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
