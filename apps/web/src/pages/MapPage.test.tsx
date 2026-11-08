// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MapPage } from './MapPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  filtered: [] as Array<{
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number;
    longitude: number;
    vendor: { id: string; slug: string; companyName: string; productCount: number };
  }>,
  all: [] as Array<{
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number;
    longitude: number;
    vendor: { id: string; slug: string; companyName: string; productCount: number };
  }>,
}));

vi.mock('maplibre-gl', () => ({
  Map: class {
    addControl() {}
    fitBounds() {}
    remove() {}
  },
  Marker: class {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  },
  LngLatBounds: class {
    extend() {
      return this;
    }
  },
  NavigationControl: class {},
}));
vi.mock('../geo/mapStyle', () => ({ MAP_STYLE_URL: 'test-style' }));
vi.mock('../catalog/catalog.api', () => ({
  useMapLocations: () => ({ data: mocks.filtered }),
  useAllMapLocations: () => ({ data: mocks.all }),
}));
vi.mock('../catalog/categories.api', () => ({ useCategoryTree: () => ({ data: [] }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${Object.values(values).join(':')}` : key,
  }),
}));

const store = (id: string, city: string, slug = 'lale', companyName = 'Lâl Ev') => ({
  id,
  name: `${city} mağazası`,
  address: 'Adres',
  city,
  district: null,
  latitude: 39.9,
  longitude: 32.8,
  vendor: { id: 'v1', slug, companyName, productCount: 3 },
});

const mounted: { root: Root; element: HTMLDivElement }[] = [];
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocks.filtered = [store('a1', 'Ankara'), store('i1', 'İstanbul')];
  mocks.all = mocks.filtered;
});
afterEach(() => {
  for (const { root, element } of mounted.splice(0)) {
    act(() => root.unmount());
    element.remove();
  }
  vi.unstubAllGlobals();
  window.history.replaceState(null, '');
});

async function mount(path = '/map', historyIdx = 0, withPrevious = false) {
  window.history.replaceState({ idx: historyIdx }, '');
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>home</p> },
      { path: '/previous', element: <p>previous</p> },
      { path: '/map', element: <MapPage /> },
    ],
    {
      initialEntries: withPrevious ? ['/previous', path] : [path],
      initialIndex: withPrevious ? 1 : 0,
    },
  );
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  mounted.push({ root, element });
  await act(async () => root.render(<RouterProvider router={router} />));
  return { router, element };
}

it('shows the general stores context without changing the existing filter chips', async () => {
  const { element } = await mount();
  expect(element.querySelector('h1')?.textContent).toBe('map.title');
  expect(element.textContent).toContain('map.subtitleAll:2');
  expect(element.textContent).toContain('catalog.all');
});

it('shows vendor and neutral city context from the unfiltered store list', async () => {
  mocks.filtered = [store('a1', 'Ankara')];
  mocks.all = [store('a1', 'Ankara')];
  const { element } = await mount('/map?vendor=lale&city=Ankara');
  expect(element.querySelector('h1')?.textContent).toBe('map.vendorTitle:Lâl Ev');
  expect(element.textContent).toContain('map.subtitleCity:Ankara:1');
});

it('goes to the previous app entry when history has one', async () => {
  const { router, element } = await mount('/map', 1, true);
  await act(async () =>
    element.querySelector<HTMLButtonElement>('button[aria-label="common.back"]')!.click(),
  );
  expect(router.state.location.pathname).toBe('/previous');
});

it('falls back to home when opened directly', async () => {
  const { router, element } = await mount('/map', 0);
  await act(async () =>
    element.querySelector<HTMLButtonElement>('button[aria-label="common.back"]')!.click(),
  );
  expect(router.state.location.pathname).toBe('/');
  expect(router.state.historyAction).toBe('REPLACE');
});
