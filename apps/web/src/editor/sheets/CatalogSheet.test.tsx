// @vitest-environment jsdom
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../../api/client';
import type * as CatalogApi from '../../catalog/catalog.api';
import type { ProductPage, ProductQuery } from '../../catalog/catalog.api';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { CatalogSheet } from './CatalogSheet';
import { useEditorStore } from '../editor.store';
import { resetCatalogMemory } from '../catalogMemory';

const mocks = vi.hoisted(() => ({
  tree: undefined as CategoryNode[] | undefined,
  sparseTree: undefined as CategoryNode[] | undefined,
  products: vi.fn(),
  realProducts: false,
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: (options?: { sparse?: boolean }) => ({ data: options?.sparse ? (mocks.sparseTree ?? mocks.tree) : mocks.tree }),
}));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../catalog/catalog.api', async (importOriginal) => {
  const actual = await importOriginal<typeof CatalogApi>();
  return ({
  ...actual,
  formatPrice: () => '',
  useInfiniteProducts: (query: Omit<ProductQuery, 'page'>, options?: Parameters<typeof actual.useInfiniteProducts>[1]) => {
    mocks.products(query);
    const result = actual.useInfiniteProducts(query, options);
    return mocks.realProducts ? result : { data: { pages: [{ items: [] }] } };
  },
}); });
vi.mock('../editor.api', () => ({ fetchProductsBatch: vi.fn() }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const node = (slug: string, productCount = 1, children: CategoryNode[] = []): CategoryNode => ({
  id: slug, slug, name: slug, nameEn: slug, depth: 0, productCount, children,
});
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(api).mockResolvedValue({ items: [], page: 1, pageSize: 40, total: 0 });
  mocks.realProducts = false;
  mocks.tree = undefined;
  mocks.sparseTree = undefined;
  mocks.products.mockClear();
  resetCatalogMemory();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); client.clear(); vi.unstubAllGlobals(); });
function render(branch?: string) { act(() => root.render(<QueryClientProvider client={client}><CatalogSheet branch={branch} onClose={() => {}} /></QueryClientProvider>)); }
function click(text: string) {
  const button = [...host.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === text);
  expect(button, text).toBeDefined();
  act(() => button!.click());
}
function queryCategory() { return mocks.products.mock.lastCall?.[0].category; }
it('sets a full branch path after asynchronous tree arrival, and Tümü leaves it after refetch', () => {
  render('leaf');
  mocks.tree = [node('root', 2, [node('leaf')]), node('other')];
  render('leaf');
  // GENEL-05: the category and subcategory rows show the path (written out only where they cannot).
  expect([...host.querySelectorAll('[role="group"] [aria-pressed="true"]')].map((chip) => chip.textContent)).toEqual(['root', 'leaf']);
  expect(queryCategory()).toBe('leaf');
  click('catalog.all');
  expect(queryCategory()).toBeUndefined();
  expect(host.textContent).toContain('other');
  mocks.tree = [...mocks.tree];
  render('leaf');
  expect(queryCategory()).toBeUndefined();
});
it('Geri exits a root shortcut and a changed branch is initialized', () => {
  mocks.tree = [node('decor', 1, [node('vase')]), node('lighting')];
  render('decor');
  click('catalog.back');
  expect(queryCategory()).toBeUndefined();
  expect(host.textContent).toContain('lighting');
  render('lighting');
  expect(queryCategory()).toBe('lighting');
});
it('keeps the generic catalogue title while entering and leaving a shortcut branch (A6)', () => {
  mocks.tree = [node('decor', 1, [node('vase')]), node('lighting')];
  const title = () => host.querySelector('[role="dialog"]')?.getAttribute('aria-label');
  render('decor');
  expect(title()).toBe('editor.catalog');
  click('vase');
  expect(title()).toBe('editor.catalog');
  click('catalog.back');
  click('catalog.all');
  expect(title()).toBe('editor.catalog');
});
it('hides empty chips, keeps an empty branch reachable and shows its empty state with Tümü', () => {
  mocks.tree = [node('empty', 0), node('hidden-empty', 0), node('full', 1, [node('empty-child', 0)])];
  render('empty');
  expect(queryCategory()).toBe('empty');
  expect(host.textContent).toContain('catalog.emptyNo3d');
  click('catalog.all');
  expect(host.textContent).toContain('empty');
  expect(host.textContent).not.toContain('hidden-empty');
  click('full');
  expect(host.textContent).not.toContain('empty-child');
});

// 60-D (S10): this replaces "a new explicit catalog session resets navigation even when the branch is unchanged". The
// contract is now: an explicit reopen restores the last navigation of the same entry point (rail branch) for this tab.
it('a new catalog session restores navigation per entry key; another rail branch starts from its own memory', () => {
  mocks.tree = [node('root', 1, [node('leaf')]), node('other')];
  const renderSession = () => act(() => {
    const { catalogSession, catalogBranch } = useEditorStore.getState();
    root.render(<QueryClientProvider client={client}><CatalogSheet key={catalogSession} branch={catalogBranch ?? undefined} onClose={() => {}} /></QueryClientProvider>);
  });
  useEditorStore.getState().openCatalog();
  renderSession();
  click('root');
  click('leaf');
  click('catalog.mountable');
  expect(queryCategory()).toBe('leaf');
  useEditorStore.getState().openCatalog();
  renderSession();
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ category: 'leaf', mountable: true });
  // A rail branch is its own entry point: fresh the first time, without the chip, then remembered as well.
  useEditorStore.getState().openCatalog('root');
  renderSession();
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ category: 'root', mountable: undefined });
  click('leaf');
  useEditorStore.getState().openCatalog('root');
  renderSession();
  expect(queryCategory()).toBe('leaf');
  // The search is part of the memory too.
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lamba');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  useEditorStore.getState().openCatalog('root');
  renderSession();
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ category: 'leaf', q: 'lamba' });
  expect(host.querySelector('input')!.value).toBe('lamba');
  // The whole-catalogue entry kept its own state.
  useEditorStore.getState().openCatalog();
  renderSession();
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ category: 'leaf', mountable: true, q: undefined });
  useEditorStore.getState().openSheet(null);
});

it('queries the shortcut immediately and preserves early All through delayed tree arrival', () => {
  render('leaf');
  expect(mocks.products.mock.calls.every(([query]) => query.category === 'leaf')).toBe(true);
  click('catalog.all');
  mocks.tree = [node('root', 1, [node('leaf')])];
  render('leaf');
  expect(queryCategory()).toBeUndefined();
  expect(host.querySelectorAll('[role="group"]')).toHaveLength(1); // no subcategory row: the late tree did not bring the branch back
});

it('resolves a branch missing from stale cache and refreshes names, children and counts', () => {
  mocks.tree = [node('other')];
  render('leaf');
  expect(queryCategory()).toBe('leaf');
  mocks.tree = [{ ...node('root', 1, [{ ...node('leaf', 1, [node('old')]), name: 'Yaprak' }]), name: 'Kök' }];
  render('leaf');
  expect(host.textContent).toContain('Kök › Yaprak');
  mocks.tree = [{ ...node('root', 2, [{ ...node('leaf', 2, [node('old', 0), node('new')]), name: 'Leaf' }]), name: 'Root' }];
  render('leaf');
  expect(host.textContent).toContain('Root › Leaf');
  expect(host.textContent).not.toContain('Yaprak');
  expect(host.textContent).not.toContain('old');
  click('new');
  mocks.tree = [node('root', 1, [node('leaf', 1, [node('new')])])];
  render('leaf');
  expect(queryCategory()).toBe('new');
  mocks.tree = [node('other')];
  render('leaf');
  expect(host.textContent).not.toContain('root ›');
  click('catalog.back');
  expect(queryCategory()).toBeUndefined();
});

it('hides real React Query placeholder cards while a category or search response is delayed', async () => {
  mocks.realProducts = true;
  mocks.tree = [node('decor')];
  const card = { id: 'cached', name: 'Cached product', price: 1, currency: 'TRY', width: 1, depth: 1, height: 1, vendor: { companyName: 'Vendor' } };
  const page = { items: [card], page: 1, pageSize: 40, total: 1 } as ProductPage;
  client.setQueryData(['products', 'infinite', { q: undefined, category: undefined, kind: 'OBJECT', has3d: true, anchorType: undefined, pageSize: 40 }, { collapseSeries: true }], { pages: [page], pageParams: [1] });
  let resolve!: (page: ProductPage) => void;
  vi.mocked(api).mockImplementation(() => new Promise<ProductPage>(done => { resolve = done; }) as ReturnType<typeof api>);
  render();
  expect(host.textContent).toContain('Cached product');
  click('decor');
  expect(queryCategory()).toBe('decor');
  expect(host.textContent).not.toContain('Cached product');
  await act(async () => { resolve(page); await new Promise(done => setTimeout(done, 10)); });
  expect(host.textContent).toContain('Cached product');
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'new query');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(mocks.products.mock.lastCall?.[0].q).toBe('new query');
  expect(host.textContent).not.toContain('Cached product');
});

it('the Montelenebilir chip sends mountable=true with the other filters, in add mode only', async () => {
  mocks.realProducts = true;
  mocks.tree = [node('decor')];
  render();
  expect(mocks.products.mock.lastCall?.[0].mountable).toBeUndefined();
  click('catalog.mountable');
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ mountable: true, has3d: true });
  await act(async () => { await new Promise(done => setTimeout(done, 10)); });
  // The list's request; an empty result then counts the list without the filter (GENEL-05).
  const url = String(vi.mocked(api).mock.calls.map(([path]) => path).filter((path) => String(path).includes('pageSize=40')).at(-1));
  expect(url).toContain('mountable=true');
  expect(url).toContain('has3d=true');
  expect(host.textContent).toContain('catalog.emptyMountable');
  click('decor');
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ mountable: true, category: 'decor' });
  click('catalog.mountable');
  expect(mocks.products.mock.lastCall?.[0].mountable).toBeUndefined();

  // Replacing filters by the item's current anchor instead, and offers no chip (CV2-07b D8/D11).
  act(() => root.render(<QueryClientProvider client={client}><CatalogSheet mode="replace" replaceTarget={{ kind: 'item', id: 'item' }} allowsAnchor="WALL" onClose={() => {}} /></QueryClientProvider>));
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ allowsAnchor: 'WALL', mountable: undefined });
  expect([...host.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'catalog.mountable')).toBe(false);
});

it('a new rail branch resets the Montelenebilir chip along with the navigation (U4)', () => {
  mocks.tree = [node('decor', 1, [node('vase')]), node('lighting')];
  render('decor');
  click('catalog.mountable');
  click('vase');
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ mountable: true, category: 'vase' });
  render('lighting');
  expect(mocks.products.mock.lastCall?.[0]).toMatchObject({ mountable: undefined, category: 'lighting' });
  expect([...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'catalog.mountable')?.getAttribute('aria-pressed')).toBe('false');
});

it('keeps the catalogue open with a notice when replace or bundle placement is refused', async () => {
  const { fetchProductsBatch } = await import('../editor.api');
  mocks.realProducts = true;
  const card = {
    id: 'surface-card',
    slug: 'surface-card',
    name: 'Surface card',
    anchorType: 'SURFACE',
    price: 1,
    currency: 'TRY',
    width: 0.2,
    depth: 0.2,
    height: 0.3,
    has3d: true,
    vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  };
  const full = {
    ...card,
    anchorType: 'SURFACE' as const,
    fixtureType: 'NONE' as const,
    available: true,
    displayOnly: false,
    thumbnailUrl: null,
    variants: [],
    assetVersions: [],
    asset: { id: 'asset', version: 1, tier: 'TIER_1' as const, glbUrl: '/inert.glb' },
  };
  vi.mocked(fetchProductsBatch).mockResolvedValue([full]);
  vi.mocked(api).mockResolvedValue({ items: [card], page: 1, pageSize: 40, total: 1 });
  client.setQueryData(
    [
      'products',
      'infinite',
      {
        q: undefined,
        category: undefined,
        kind: 'OBJECT',
        has3d: true,
        allowsAnchor: undefined,
        mountable: undefined,
        pageSize: 40,
      },
    ],
    { pages: [{ items: [card], page: 1, pageSize: 40, total: 1 }], pageParams: [1] },
  );
  useEditorStore.setState({ room: null, scene: null });
  const closed = vi.fn();
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <CatalogSheet mode="replace" replaceTarget={{ kind: 'item', id: 'missing' }} onClose={closed} />
      </QueryClientProvider>,
    );
    await new Promise((done) => setTimeout(done, 20));
  });
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Surface card'))!
      .click(),
  );
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    'editor.surface.replaceRefused',
  );
  expect(closed).not.toHaveBeenCalled();
  vi.mocked(fetchProductsBatch).mockResolvedValue([{ ...full, isBundle: true, bundleMembers: [] }]);
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Surface card'))!
      .click(),
  );
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    'editor.surface.bundleRefused',
  );
  expect(closed).not.toHaveBeenCalled();
  vi.mocked(fetchProductsBatch).mockResolvedValue([full]);
  // MOD-8: the add list is its own query (`collapseSeries`), so it loads its page instead of reusing the replace list's.
  await act(async () => root.render(<QueryClientProvider client={client}><CatalogSheet onClose={closed} /></QueryClientProvider>));
  await vi.waitFor(() => expect(host.querySelector('[data-product-id="surface-card"]')).not.toBeNull());
  await act(async () => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Surface card'))!.click());
  expect(host.querySelector('[role="status"]')?.textContent).toContain('editor.surface.noHost');
  expect(closed).not.toHaveBeenCalled();

});
it('CV3-05a OD1: the Mutfak branch starts with "Mutfak tasarla" (flag on only), which opens the Mutfak tool', () => {
  mocks.tree = [node('mutfak', 3, [node('mutfak-dolabi')]), node('decor')];
  useEditorStore.setState({ customFurnitureEnabled: true, readOnly: false, sheet: 'catalog' });
  render('mutfak');
  const card = host.querySelector<HTMLButtonElement>('[data-testid="kitchen-design-card"]');
  expect(card?.textContent).toContain('editor.kitchen.card.title');
  act(() => card!.click());
  expect(useEditorStore.getState().sheet).toBe('kitchen');
  render('decor');
  expect(host.querySelector('[data-testid="kitchen-design-card"]')).toBeNull();
  useEditorStore.setState({ customFurnitureEnabled: false });
  render('mutfak');
  expect(host.querySelector('[data-testid="kitchen-design-card"]')).toBeNull();
});

it('CV2-20: replacing a spot with one that lacks its beam/optic keeps the "removed" notice after the sheet closes', async () => {
  const { fetchProductsBatch } = await import('../editor.api');
  const { SPOT_ASSET_BY_PRODUCT_ID, DEFAULT_SPOT_PRODUCT_ID } = await import('@keyif/scene-engine');
  const { emptyScene } = await import('@keyif/scene-schema');
  const { loadScene, product } = await import('../recessTestKit');
  const deepId = Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, asset]) => asset === 'spot-recd-75')![0];
  const spot = (id: string) =>
    product(id, { anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', categorySlug: 'spot', width: 0.09, depth: 0.09, height: 0.1, name: 'Deep spot' });
  const scene = {
    ...emptyScene('r'),
    items: [{ id: 'item', productId: DEFAULT_SPOT_PRODUCT_ID, variantId: null, assetVersion: 1, position: { x: 3, y: 2.9, z: 3 }, rotationY: 0, anchor: 'CEILING' as const, origin: 'MANUAL' as const }],
    lighting: { preset: 'DAYLIGHT' as const, fixtureItemId: null, fixtures: [{ itemId: 'item', on: true, intensity: 1, beam: 36, optic: 'OPAL' as const }] },
  };
  loadScene(scene, [spot(DEFAULT_SPOT_PRODUCT_ID)]);
  mocks.realProducts = true;
  const card = { id: deepId, slug: 'deep', name: 'Deep spot', anchorType: 'CEILING', price: 1, currency: 'TRY', width: 0.09, depth: 0.09, height: 0.1, has3d: true, vendor: { id: 'v', slug: 'v', companyName: 'V' } };
  vi.mocked(fetchProductsBatch).mockResolvedValue([spot(deepId)]);
  vi.mocked(api).mockResolvedValue({ items: [card], page: 1, pageSize: 40, total: 1 });
  client.setQueryData(
    ['products', 'infinite', { q: undefined, category: undefined, kind: 'OBJECT', has3d: true, allowsAnchor: undefined, mountable: undefined, pageSize: 40 }],
    { pages: [{ items: [card], page: 1, pageSize: 40, total: 1 }], pageParams: [1] },
  );
  // The real sheet close: it clears the placement notice (a wide screen closes the panel).
  const closed = vi.fn(() => useEditorStore.getState().openSheet(null));
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <CatalogSheet mode="replace" replaceTarget={{ kind: 'item', id: 'item' }} onClose={closed} />
      </QueryClientProvider>,
    );
    await new Promise((done) => setTimeout(done, 20));
  });
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Deep spot'))!.click());
  expect(closed).toHaveBeenCalled();
  const state = useEditorStore.getState();
  expect(state.placementNotice).toBe('editor.opticNotAccepted');
  // The deep family has no OPAL; 36 degrees is one of its options and stays.
  expect(state.scene!.lighting.fixtures).toEqual([{ itemId: 'item', on: true, intensity: 1, beam: 36 }]);
});

it('a search with no hit names the term and offers to clear it instead of the 3D empty text', () => {
  mocks.tree = [node('decor')];
  render();
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  zzz ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('[data-testid="catalog-search-empty"]')?.textContent).toContain('catalog.noResultsFor');
  expect(host.textContent).not.toContain('catalog.emptyNo3d');
  click('catalog.clearSearch');
  expect(host.querySelector('input')!.value).toBe('');
  expect(document.activeElement).toBe(host.querySelector('input'));
  expect(mocks.products.mock.lastCall?.[0].q).toBeUndefined();
  expect(host.querySelector('[data-testid="catalog-search-empty"]')).toBeNull();
  expect(host.textContent).toContain('catalog.emptyNo3d');
});

it('a search with no hit while Montelenebilir is on says no wall-mountable product matched', () => {
  mocks.tree = [node('decor')];
  render();
  click('catalog.mountable');
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'sofa');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('[data-testid="catalog-search-empty"]')?.textContent).toContain('catalog.noResultsForMountable');
  expect(host.textContent).not.toContain('catalog.emptyMountable');
});
