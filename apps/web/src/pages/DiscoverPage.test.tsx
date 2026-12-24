// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as CatalogApi from '../catalog/catalog.api';
import type { ProductQuery } from '../catalog/catalog.api';
import { useLocationStore } from '../geo/location.store';
import { DiscoverPage } from './DiscoverPage';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  /** MOD-8: the hook options of the grid (infinite) and facet (`useProducts`) queries. */
  gridOptions: vi.fn(),
  facetOptions: vi.fn(),
  items: [] as { id: string; name: string }[],
  /** Further pages the mocked infinite query still has (each a list of items). */
  morePages: [] as { id: string; name: string }[][],
  isPlaceholderData: false,
  /** Filter options for the left column (the separate facet query). */
  facets: { colours: ['bej', 'ekru'], materials: [], styles: [], cities: [] },
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  /** Cities that have a store (useAvailableCities); undefined = still loading. */
  cities: ['Ankara'] as string[] | undefined,
}));
vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  // The URL helpers (fromSearchParams / toSearchParams) stay real.
  ...(await importOriginal<typeof CatalogApi>()),
  useProducts: (_query: ProductQuery, options?: unknown) => {
    mocks.facetOptions(options);
    return { data: { facets: mocks.facets } };
  },
  useInfiniteProducts: (query: ProductQuery, options?: unknown) => {
    mocks.query(query);
    mocks.gridOptions(options);
    return {
      data: { pages: [{ items: mocks.items }, ...mocks.morePages.map((items) => ({ items }))] },
      isPlaceholderData: mocks.isPlaceholderData,
      hasNextPage: mocks.hasNextPage,
      isFetchingNextPage: false,
      isError: false,
      fetchNextPage: mocks.fetchNextPage,
    };
  },
}));
vi.mock('../geo/location.api', () => ({
  useAvailableCities: () => ({ data: mocks.cities, isError: false }),
}));
vi.mock('../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [{ id: 'oturma', slug: 'oturma', name: 'Oturma', productCount: 3, children: [] }],
  }),
}));
vi.mock('../catalog/home.api', () => ({ useHome: () => ({ data: [{ id: 'module' }] }) }));
vi.mock('../auth/auth.store', () => ({ useIsAuthenticated: () => true }));
vi.mock('../components/catalog/HomeModules', () => ({
  HomeModules: () => <div>home-modules</div>,
}));
vi.mock('../components/catalog/ProductCard', () => ({
  ProductGrid: ({ products }: { products: { id: string; name: string }[] }) => (
    <div>
      {products.map((product) => (
        <a key={product.id} href={`/products/${product.id}`}>
          {product.name}
        </a>
      ))}
    </div>
  ),
}));
vi.mock('../components/catalog/SearchBar', () => ({ SearchBar: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { city?: string }) => (values?.city ? `${key}:${values.city}` : key),
  }),
  // The real catalog.api (kept for its URL helpers) loads the i18n setup, which registers this plugin.
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocks.query.mockClear();
  mocks.items = [];
  mocks.morePages = [];
  mocks.hasNextPage = false;
  mocks.fetchNextPage.mockClear();
  mocks.isPlaceholderData = false;
  mocks.cities = ['Ankara'];
  useLocationStore.setState({
    city: null,
    district: null,
    source: null,
    autoAttempted: false,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <DiscoverPage />
      </MemoryRouter>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const click = (text: string) => {
  const button = [...host.querySelectorAll('button')].find(
    (entry) => entry.textContent?.trim() === text,
  );
  expect(button, text).toBeDefined();
  act(() => button!.click());
  return button!;
};

it('has no Montelenebilir chip: the Kategoriler menu, then the category chips after Tümü', () => {
  const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(labels.slice(0, 3)).toEqual(['catalog.categoryMenu.open', 'catalog.all', 'Oturma']);
  expect(labels).not.toContain('catalog.mountable');
  expect(mocks.query.mock.lastCall?.[0]).not.toHaveProperty('mountable');
});

it('MOD-8: the grid asks for series cards; the facet query keeps single modules', () => {
  expect(mocks.gridOptions.mock.lastCall?.[0]).toEqual({ collapseSeries: true });
  click('Oturma');
  expect(mocks.gridOptions.mock.lastCall?.[0]).toEqual({ collapseSeries: true });
  expect(mocks.query.mock.lastCall?.[0]).not.toHaveProperty('collapseSeries');
  expect(mocks.facetOptions).toHaveBeenCalled();
  expect(mocks.facetOptions.mock.calls.every(([options]) => options === undefined)).toBe(true);
});

it('a category chip filters the catalogue and hides the curated modules', () => {
  expect(host.textContent).toContain('home-modules');
  click('Oturma');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ category: 'oturma', pageSize: 24 });
  expect(host.textContent).not.toContain('home-modules');
  expect(host.textContent).toContain('catalog.empty');
});

const panelOpen = () => !host.querySelector('aside')!.hidden;

it('has no store map banner: the header link is the way to the map', () => {
  expect(host.querySelector('a[href^="/map"]')).toBeNull();
  expect(host.textContent).not.toContain('map.viewStores');
});

it('keeps the filter panel closed at first and opens it for a picked category', () => {
  expect(panelOpen()).toBe(false);
  click('Oturma');
  expect(panelOpen()).toBe(true);
  click('catalog.all');
  expect(panelOpen()).toBe(false);
});

it('opens the panel for a manually chosen location that filters, not for a detected one', () => {
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'auto'));
  expect(panelOpen()).toBe(false);
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  expect(panelOpen()).toBe(true);
  // A chosen city without a store filters nothing.
  act(() => useLocationStore.getState().setLocation('İzmir', null, 'manual'));
  expect(panelOpen()).toBe(false);
});

it('filters the product grid by the selected city; phones clear it from the city chip', () => {
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: 'Ankara', pageSize: 24 });
  expect(host.textContent).toContain('discover.cityFilter:Ankara');

  click('discover.cityFilter:Ankara');
  expect(useLocationStore.getState().city).toBeNull();
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: undefined });
  expect(document.activeElement?.textContent?.trim()).toBe('catalog.all');
});

it('keeps the city chip to phones: from md up the header picker clears the city', () => {
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  const chip = host.querySelector('button[aria-label="discover.clearCity:Ankara"]')!;
  expect(chip.parentElement!.className).toContain('md:hidden');
});

it('shows all products again when the location is cleared in the store (the picker)', () => {
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  act(() => useLocationStore.getState().clear());
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: undefined });
  expect(host.textContent).not.toContain('discover.cityFilter');
});

it('shows a city-specific empty state and can return to all products', () => {
  // İzmir has a store, but nothing in it matches (mocked empty page).
  mocks.cities = ['Ankara', 'İzmir'];
  act(() => useLocationStore.getState().setLocation('İzmir', null, 'manual'));
  expect(host.textContent).toContain('discover.emptyCity:İzmir');
  expect(host.textContent).not.toContain('catalog.empty');

  click('discover.showAll');
  expect(useLocationStore.getState().city).toBeNull();
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: undefined });
  expect(document.activeElement?.textContent?.trim()).toBe('catalog.all');
});

it('combines city and category filters', () => {
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  click('Oturma');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({
    city: 'Ankara',
    category: 'oturma',
  });
});

it('does not show products from the previous location while the city query loads', () => {
  mocks.items = [{ id: 'old-city', name: 'Old city product' }];
  renderAgain();
  expect(host.querySelector('a[href="/products/old-city"]')).not.toBeNull();

  mocks.isPlaceholderData = true;
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  expect(host.querySelector('a[href="/products/old-city"]')).toBeNull();
  expect(host.textContent).toContain('common.loading');
  expect(host.textContent).not.toContain('discover.emptyCity:Ankara');
});

// Controlled hook responses model keepPreviousData while the filtered response is delayed.
// Product links let us observe that stale cards are actually removed, not just covered by loading.
it('preserves unfiltered category loading behavior', () => {
  mocks.isPlaceholderData = true;
  click('Oturma');
  expect(host.textContent).toContain('catalog.empty');
  expect(host.textContent).not.toContain('common.loading');
});

const renderAgain = () =>
  act(() =>
    root.render(
      <MemoryRouter>
        <DiscoverPage />
      </MemoryRouter>,
    ),
  );

it('lists every loaded page, once per product, and offers more while a next page exists', () => {
  mocks.items = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
  ];
  // Page 2 repeats "b" (offset paging overlap) and brings "c".
  mocks.morePages = [
    [
      { id: 'b', name: 'B' },
      { id: 'c', name: 'C' },
    ],
  ];
  mocks.hasNextPage = true;
  renderAgain();
  expect(
    [...host.querySelectorAll('a[href^="/products/"]')].map((a) => a.getAttribute('href')),
  ).toEqual(['/products/a', '/products/b', '/products/c']);
  click('catalog.showMore');
  expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1);
});

it('has no show-more control on the last page, and no disclaimer footer', () => {
  mocks.items = [{ id: 'a', name: 'A' }];
  renderAgain();
  expect(host.textContent).not.toContain('catalog.showMore');
  expect(host.textContent).not.toContain('app.notASeller');
});

it('loads the next page when the sentinel scrolls into view', () => {
  let trigger: (entries: { isIntersecting: boolean }[]) => void = () => {};
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof trigger) {
        trigger = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  mocks.items = [{ id: 'a', name: 'A' }];
  mocks.hasNextPage = true;
  renderAgain();
  act(() => trigger([{ isIntersecting: false }]));
  expect(mocks.fetchNextPage).not.toHaveBeenCalled();
  act(() => trigger([{ isIntersecting: true }]));
  expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1);
});

it('shows the whole catalogue with a note when the chosen city has no store (LOC-05)', () => {
  act(() => useLocationStore.getState().setLocation('İzmir', null, 'auto'));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: undefined });
  expect(host.textContent).toContain('discover.noStoresInCity:İzmir');
  expect(host.textContent).not.toContain('discover.cityFilter');
});

it('filters by the chosen city while the city list is still loading', () => {
  mocks.cities = undefined;
  act(() => useLocationStore.getState().setLocation('Ankara', null, 'manual'));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ city: 'Ankara' });
  expect(host.textContent).not.toContain('discover.noStoresInCity');
});

it('keeps the category in the URL, so a link to "/" (the logo) returns to the unfiltered feed', () => {
  act(() => root.unmount());
  root = createRoot(host);
  const router = createMemoryRouter([{ path: '/', element: <DiscoverPage /> }], {
    initialEntries: ['/?category=oturma'],
  });
  act(() => root.render(<RouterProvider router={router} />));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ category: 'oturma' });
  expect(host.textContent).not.toContain('home-modules');

  act(() => void router.navigate('/'));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ category: undefined });
  expect(host.textContent).toContain('home-modules');

  click('Oturma');
  expect(router.state.location.search).toBe('?category=oturma');
});

it('the left filters live in the URL; a new category drops the colour picks and a chip removes one', () => {
  act(() => root.unmount());
  root = createRoot(host);
  const router = createMemoryRouter([{ path: '/', element: <DiscoverPage /> }], {
    initialEntries: ['/?category=oturma&colour=bej,ekru&sort=price_asc'],
  });
  act(() => root.render(<RouterProvider router={router} />));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({
    category: 'oturma',
    colour: ['bej', 'ekru'],
    sort: 'price_asc',
  });
  const chips = () =>
    [...host.querySelectorAll('[data-active-filters] button[aria-label]')].map(
      (b) => b.textContent,
    );
  expect(chips()).toEqual(['bej', 'ekru']);

  act(() =>
    host.querySelector<HTMLButtonElement>('[data-active-filters] button[aria-label]')!.click(),
  );
  expect(new URLSearchParams(router.state.location.search).get('colour')).toBe('ekru');

  click('catalog.all');
  const params = new URLSearchParams(router.state.location.search);
  expect(params.get('category')).toBeNull();
  expect(params.get('colour')).toBeNull();
  expect(params.get('sort')).toBe('price_asc');
});
