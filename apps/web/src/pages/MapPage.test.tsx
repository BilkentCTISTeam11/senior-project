// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MapPage } from './MapPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const maplibre = vi.hoisted(() => ({
  fail: false,
  constructed: vi.fn(),
  fitBounds: vi.fn(),
  flyTo: vi.fn(),
  removeMap: vi.fn(),
  markerElements: [] as HTMLButtonElement[],
  markerRemoves: [] as ReturnType<typeof vi.fn>[],
}));
const mocks = vi.hoisted(() => ({
  all: [] as ReturnType<typeof store>[],
  category: [] as ReturnType<typeof store>[],
  mapQueries: [] as Array<{ category?: string }>,
  isPlaceholderData: false,
}));
const translate = vi.hoisted(() =>
  vi.fn((key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(':')}` : key,
  ),
);

vi.mock('maplibre-gl', () => ({
  Map: class {
    constructor() {
      if (maplibre.fail) throw new Error('WebGL unavailable');
      maplibre.constructed();
    }
    addControl() {}
    fitBounds(...args: unknown[]) {
      maplibre.fitBounds(...args);
    }
    flyTo(...args: unknown[]) {
      maplibre.flyTo(...args);
    }
    remove() {
      maplibre.removeMap();
    }
  },
  Marker: class {
    private removeSpy = vi.fn();
    constructor({ element }: { element: HTMLButtonElement }) {
      element.classList.add('maplibregl-marker', 'maplibregl-marker-anchor-center');
      maplibre.markerElements.push(element);
      maplibre.markerRemoves.push(this.removeSpy);
    }
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {
      this.removeSpy();
    }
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
  useAllMapLocations: () => ({ data: mocks.all, isPending: false }),
  useMapLocations: (query: { category?: string }) => {
    mocks.mapQueries.push(query);
    return {
      data: query.category ? mocks.category : mocks.all,
      isPending: false,
      isPlaceholderData: mocks.isPlaceholderData,
    };
  },
}));
vi.mock('../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [
      { id: 'cat-1', slug: 'oturma', name: 'Oturma', productCount: 3 },
      { id: 'cat-2', slug: 'bos', name: 'Boş', productCount: 0 },
    ],
  }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));

function store(id: string, city: string, slug = 'lale', companyName = 'Lâl Ev') {
  return {
    id,
    name: `${city} mağazası`,
    address: `${city} adresi`,
    city,
    district: null,
    latitude: id === 'i1' ? 41 : 39.9,
    longitude: id === 'i1' ? 29 : 32.8,
    vendor: { id: `vendor-${slug}`, slug, companyName, productCount: 3 },
  };
}

const mounted: { root: Root; element: HTMLDivElement }[] = [];
let originalScrollIntoView: typeof HTMLElement.prototype.scrollIntoView | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  maplibre.fail = false;
  maplibre.markerElements = [];
  maplibre.markerRemoves = [];
  mocks.all = [
    store('a1', 'Ankara'),
    store('a2', 'ankara', 'nova', 'Nova Mobilya'),
    store('i1', 'İstanbul'),
  ];
  mocks.category = [mocks.all[0]!];
  mocks.mapQueries = [];
  mocks.isPlaceholderData = false;
  originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  for (const { root, element } of mounted.splice(0)) {
    act(() => root.unmount());
    element.remove();
  }
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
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

function control(element: HTMLElement, label: string) {
  const trigger = [...element.querySelectorAll<HTMLButtonElement>('[role="combobox"]')].find(
    (item) =>
      document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent === label,
  );
  expect(trigger, label).toBeDefined();
  return trigger!;
}

async function clickTrigger(trigger: HTMLButtonElement) {
  await act(async () => {
    trigger.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    trigger.focus();
    trigger.click();
  });
}

function popup(trigger: HTMLButtonElement) {
  return document.getElementById(trigger.getAttribute('aria-controls')!)!;
}

async function optionTexts(trigger: HTMLButtonElement) {
  await clickTrigger(trigger);
  return [...popup(trigger).querySelectorAll('[role="option"]')].map(
    (option) => option.textContent,
  );
}

async function change(trigger: HTMLButtonElement, label: string) {
  if (trigger.getAttribute('aria-expanded') !== 'true') await clickTrigger(trigger);
  const option = [...popup(trigger).querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === label,
  );
  expect(option, label).toBeDefined();
  await act(async () => option!.click());
}

async function key(trigger: HTMLButtonElement, value: string) {
  await act(async () =>
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
    ),
  );
}

const resultTitles = (element: HTMLElement) =>
  [...element.querySelectorAll('ul[aria-label="map.results"] li button')].map((button) =>
    button.textContent?.replace(/\s+/g, ' ').trim(),
  );

it('labels filters and derives stable city and vendor counts from the unfiltered list', async () => {
  const { element } = await mount();
  expect(await optionTexts(control(element, 'map.filters.location'))).toEqual([
    'map.filters.allTurkey',
    'Ankara (2)',
    'İstanbul (1)',
  ]);
  expect(await optionTexts(control(element, 'map.filters.vendor'))).toEqual([
    'map.filters.allVendors',
    'Lâl Ev (2)',
    'Nova Mobilya (1)',
  ]);
  expect(await optionTexts(control(element, 'map.filters.category'))).toEqual([
    'map.filters.allCategories',
    'Oturma',
  ]);
  expect(element.textContent).toContain('map.filters.categoryHint');
});

it('writes city, vendor and category filters with replace while only category reaches the server hook', async () => {
  const { router, element } = await mount();
  await change(control(element, 'map.filters.location'), 'Ankara (2)');
  expect(router.state.location.search).toBe('?city=Ankara');
  expect(router.state.historyAction).toBe('REPLACE');
  expect(resultTitles(element)).toHaveLength(2);

  await change(control(element, 'map.filters.vendor'), 'Nova Mobilya (1)');
  expect(router.state.location.search).toBe('?city=Ankara&vendor=nova');
  expect(resultTitles(element)).toHaveLength(1);

  await change(control(element, 'map.filters.category'), 'Oturma');
  expect(router.state.location.search).toBe('?city=Ankara&vendor=nova&category=oturma');
  expect(mocks.mapQueries.at(-1)).toEqual({ category: 'oturma' });
  expect(await optionTexts(control(element, 'map.filters.location'))).toHaveLength(3);
});

it('clears one active filter chip or every filter', async () => {
  const { router, element } = await mount(
    '/map?city=Ankara&vendor=lale&category=oturma&location=a1',
  );
  const removeCity = element.querySelector<HTMLButtonElement>(
    'button[aria-label="map.filters.remove:Ankara"]',
  )!;
  await act(async () => removeCity.click());
  expect(router.state.location.search).not.toContain('city=');
  expect(document.activeElement).toBe(control(element, 'map.filters.location'));
  const clear = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'map.filters.clear',
  )!;
  await act(async () => clear.click());
  expect(router.state.location.search).toBe('');
  expect(document.activeElement).toBe(control(element, 'map.filters.location'));
});

it('selects from the list without rebuilding markers or refitting bounds', async () => {
  const { router, element } = await mount();
  const markerCount = maplibre.markerElements.length;
  const fitCount = maplibre.fitBounds.mock.calls.length;
  const storeButton = [
    ...element.querySelectorAll<HTMLButtonElement>('ul[aria-label="map.results"] button'),
  ].find((button) => button.textContent?.includes('Nova Mobilya'))!;
  await act(async () => storeButton.click());
  expect(router.state.location.search).toBe('?location=a2');
  expect(maplibre.markerElements).toHaveLength(markerCount);
  expect(maplibre.fitBounds).toHaveBeenCalledTimes(fitCount);
  expect(maplibre.flyTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 14 }));
  expect(maplibre.markerElements[1]!.className).toContain('size-8');
  expect(maplibre.markerElements[0]!.className).toContain('opacity-40');
  expect(maplibre.markerElements[1]!.className).toContain('maplibregl-marker');
  expect(maplibre.markerElements[1]!.getAttribute('aria-pressed')).toBe('true');
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
});

it('marker selection writes location and does not reorder the list', async () => {
  const { router, element } = await mount();
  const firstBefore = resultTitles(element)[0];
  await act(async () => maplibre.markerElements[2]!.click());
  expect(router.state.location.search).toBe('?location=i1');
  expect(resultTitles(element)[0]).toBe(firstBefore);
});

it('deep-links to one store without fitting bounds and puts it first', async () => {
  const { element } = await mount('/map?location=i1');
  expect(maplibre.fitBounds).not.toHaveBeenCalled();
  expect(maplibre.flyTo).toHaveBeenCalledWith(
    expect.objectContaining({ center: [29, 41], zoom: 14 }),
  );
  expect(resultTitles(element)[0]).toContain('İstanbul mağazası');
  expect(element.textContent).toContain('map.filters.onlyStore');
});

it('clears a selected location when a filter removes that store', async () => {
  const { router, element } = await mount('/map?location=a1');
  await change(control(element, 'map.filters.location'), 'İstanbul (1)');
  expect(router.state.location.search).toBe('?city=%C4%B0stanbul');
});

it('shows an empty state whose action clears filters', async () => {
  mocks.category = [];
  const { router, element } = await mount('/map?category=oturma');
  expect(element.textContent).toContain('map.noResults');
  const clear = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'map.filters.clear',
  )!;
  await act(async () => clear.click());
  expect(router.state.location.search).toBe('');
});

it('keeps the store list usable when WebGL construction fails', async () => {
  maplibre.fail = true;
  const { element } = await mount();
  expect(element.textContent).toContain('map.unavailable');
  expect(resultTitles(element)).toHaveLength(3);
});

it('keeps context and safe Back behavior', async () => {
  const inApp = await mount('/map?vendor=lale&city=Ankara', 1, true);
  expect(inApp.element.querySelector('h1')?.textContent).toBe('map.vendorTitle:Lâl Ev');
  expect(inApp.element.textContent).toContain('map.subtitleCity:Ankara:1');
  await act(async () =>
    inApp.element.querySelector<HTMLButtonElement>('button[aria-label="common.back"]')!.click(),
  );
  expect(inApp.router.state.location.pathname).toBe('/previous');
});

it('falls back to home when opened directly', async () => {
  const { router, element } = await mount();
  await act(async () =>
    element.querySelector<HTMLButtonElement>('button[aria-label="common.back"]')!.click(),
  );
  expect(router.state.location.pathname).toBe('/');
  expect(router.state.historyAction).toBe('REPLACE');
});

it('opens another filter with a single pointer click without cancelling that outside event', async () => {
  const { element } = await mount();
  const city = control(element, 'map.filters.location');
  const vendor = control(element, 'map.filters.vendor');
  await clickTrigger(city);
  expect(city.getAttribute('aria-expanded')).toBe('true');
  const pointer = new Event('pointerdown', { bubbles: true, cancelable: true });
  await act(async () => vendor.dispatchEvent(pointer));
  expect(pointer.defaultPrevented).toBe(false);
  expect(city.getAttribute('aria-expanded')).toBe('false');
  await act(async () => {
    vendor.focus();
    vendor.click();
  });
  expect(vendor.getAttribute('aria-expanded')).toBe('true');
  expect(element.querySelectorAll('[role="listbox"]')).toHaveLength(1);
  expect(popup(vendor).textContent).toContain('Nova Mobilya (1)');
});

it('keeps trigger focus and separates active navigation from selection, with Escape and Tab dismissal', async () => {
  const { element, router } = await mount();
  const city = control(element, 'map.filters.location');
  city.focus();
  expect(city.getAttribute('aria-haspopup')).toBe('listbox');
  await key(city, 'ArrowDown');
  expect(city.getAttribute('aria-expanded')).toBe('true');
  const options = [...popup(city).querySelectorAll('[role="option"]')];
  expect(city.getAttribute('aria-activedescendant')).toBe(options[0]!.id);
  await key(city, 'ArrowDown');
  expect(city.getAttribute('aria-activedescendant')).toBe(options[1]!.id);
  expect(options[0]!.getAttribute('aria-selected')).toBe('true');
  expect(options[1]!.getAttribute('aria-selected')).toBe('false');
  expect(router.state.location.search).toBe('');
  expect(document.activeElement).toBe(city);
  await key(city, 'End');
  expect(city.getAttribute('aria-activedescendant')).toBe(options[2]!.id);
  await key(city, 'Home');
  expect(city.getAttribute('aria-activedescendant')).toBe(options[0]!.id);
  await key(city, 'ArrowUp');
  expect(city.getAttribute('aria-activedescendant')).toBe(options[0]!.id);
  await key(city, 'Escape');
  expect(city.getAttribute('aria-expanded')).toBe('false');
  expect(city.hasAttribute('aria-activedescendant')).toBe(false);
  expect(router.state.location.search).toBe('');
  await key(city, 'ArrowUp');
  await key(city, 'ArrowDown');
  await key(city, 'Enter');
  expect(router.state.location.search).toBe('?city=Ankara');
  expect(city.textContent).toBe('Ankara (2)');
  expect(city.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(city);
  await key(city, ' ');
  expect(popup(city).querySelector('[aria-selected="true"]')?.textContent).toBe('Ankara (2)');
  expect(popup(city).querySelector('[aria-selected="true"] svg')).not.toBeNull();
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  await act(async () => city.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(false);
  expect(city.getAttribute('aria-expanded')).toBe('false');
});

it('opens with Enter, selects with Space, type-ahead highlights and the hint describes the category trigger', async () => {
  const { element, router } = await mount();
  const vendor = control(element, 'map.filters.vendor');
  vendor.focus();
  await key(vendor, 'Enter');
  await key(vendor, 'n');
  const highlighted = document.getElementById(vendor.getAttribute('aria-activedescendant')!);
  expect(highlighted?.textContent).toBe('Nova Mobilya (1)');
  expect(router.state.location.search).toBe('');
  await key(vendor, ' ');
  expect(router.state.location.search).toBe('?vendor=nova');
  expect(vendor.getAttribute('aria-expanded')).toBe('false');
  const category = control(element, 'map.filters.category');
  expect(document.getElementById(category.getAttribute('aria-describedby')!)?.textContent).toBe(
    'map.filters.categoryHint',
  );
  await clickTrigger(category);
  await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(category.getAttribute('aria-expanded')).toBe('false');
});
