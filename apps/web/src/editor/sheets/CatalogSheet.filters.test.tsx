// @vitest-environment jsdom
// GENEL-05: grouped categories, server-side filters with chips and count, the empty result, host categories, the card picture.
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { ProductCard, ProductPage } from '../../catalog/catalog.api';
import type { CategoryNode } from '../../catalog/categories.api';
import { resetCatalogMemory } from '../catalogMemory';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct } from '../guests.fixtures';
import { CatalogSheet } from './CatalogSheet';

const node = (slug: string, children: CategoryNode[] = [], productCount = Math.max(1, children.length)): CategoryNode => ({
  id: slug, slug, name: slug, nameEn: slug, depth: 0, productCount, children,
});
const TREE = [
  node('oturma', [node('kanepe'), node('koltuk')]),
  node('aydinlatma', [node('masa-lambasi'), node('spot')]),
  node('dekor', [node('vazo'), node('yastik'), node('yorgan-nevresim')]),
];
vi.mock('../../catalog/categories.api', () => ({ useCategoryTree: () => ({ data: TREE }) }));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../editor.api', () => ({ fetchProductsBatch: vi.fn(), fetchFamily: vi.fn() }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({}) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, params?: object) => (params ? `${key}${JSON.stringify(params)}` : key) }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (id: string, extra: Partial<ProductCard> = {}): ProductCard => ({
  displayOnly: false, modular: null, id, slug: id, name: `Card ${id}`, price: 100, currency: 'TRY', width: 0.3, depth: 0.3, height: 0.3,
  anchorType: 'FLOOR', thumbnailUrl: `/${id}.jpg`, images: [], has3d: true, mountable: false, carriesItems: false, isBundle: false,
  bundleItemCount: 0, averageScore: 0, reviewCount: 0, vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  category: { id: 'kanepe', slug: 'kanepe', name: 'kanepe' }, family: null, ...extra,
});
/** Answers `/products` with `total(params)` results (at most one page of them as cards). */
let total: (params: URLSearchParams) => number;
const requests = () => vi.mocked(api).mock.calls.map(([url]) => new URL(String(url), 'http://x').searchParams);
/** The product list's own requests carry a page; the count and option requests do not. */
const lists = () => requests().filter((params) => params.has('page'));
const counts = () => requests().filter((params) => !params.has('page'));

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetCatalogMemory();
  total = () => 90;
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(((url: string) => {
    const params = new URL(String(url), 'http://x').searchParams;
    const pageSize = Number(params.get('pageSize'));
    const count = total(params);
    const slug = params.get('category')?.split(',')[0] ?? 'kanepe';
    return Promise.resolve({
      items: Array.from({ length: Math.min(count, pageSize) }, (_, i) => card(`p${params.get('page') ?? 1}-${i}`, { category: { id: 'c', slug, name: slug } })),
      page: Number(params.get('page') ?? 1), pageSize, total: count,
      facets: { colours: ['bej', 'yeşil'], materials: [], styles: [], cities: [] },
    } satisfies ProductPage);
  }) as typeof api);
  useEditorStore.setState({ scene: null, room: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((done) => setTimeout(done, 0)); });
let session = 0;
async function mount(props: Partial<Parameters<typeof CatalogSheet>[0]> = {}) {
  session += 1;
  act(() => root.render(<QueryClientProvider client={client}><CatalogSheet key={session} onClose={() => {}} {...props} /></QueryClientProvider>));
  await settle();
}
const button = (name: string, scope: ParentNode = host) => {
  const found = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
  expect(found, name).toBeDefined();
  return found!;
};
async function click(name: string, scope?: ParentNode) {
  act(() => button(name, scope).click());
  await settle();
}
const group = (name: string) => host.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`);
const names = (name: string) => [...(group(name)?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim());
const pressed = (name: string) => [...(group(name)?.querySelectorAll('button[aria-pressed="true"]') ?? [])].map((b) => b.textContent?.trim());
const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="catalog-filter-toggle"]')!;
const chips = () => [...host.querySelectorAll('[data-active-filters] button')].map((b) => b.textContent?.trim());
const count = () => host.querySelector('[data-testid="catalog-count"]')?.textContent;
function type(label: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  expect(input, label).not.toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function openFilters() {
  act(() => toggle().click());
  await settle();
  // A browser submits the form right after the click that opened it if the button turns into its submit button (jsdom does not).
  expect(toggle().type).toBe('button');
}
const apply = async () => {
  act(() => host.querySelector('form')!.requestSubmit());
  await settle();
};
const colour = async (value: string) => {
  const row = [...host.querySelectorAll<HTMLLabelElement>('[data-filter-list="colour"] label')].find((l) => l.textContent === value)!;
  act(() => row.click());
  await settle();
};

describe('categories', () => {
  it('shows the top categories and the subcategories as two named groups, each with its choice pressed', async () => {
    await mount();
    expect(names('search.f.category')).toEqual(['catalog.all', 'oturma', 'aydinlatma', 'dekor']);
    expect(pressed('search.f.category')).toEqual(['catalog.all']);
    expect(group('catalog.subcategory')).toBeNull();
    await click('oturma');
    expect(pressed('search.f.category')).toEqual(['oturma']);
    expect(names('catalog.subcategory')).toEqual(['catalog.back', 'kanepe', 'koltuk']);
    await click('kanepe');
    // The siblings stay, so the next choice is one tap away; the two rows say where we are, without a third line.
    expect(names('catalog.subcategory')).toEqual(['catalog.back', 'kanepe', 'koltuk']);
    expect(pressed('catalog.subcategory')).toEqual(['kanepe']);
    expect(host.querySelector('nav')).toBeNull();
    expect(lists().at(-1)!.get('category')).toBe('kanepe');
  });
});

describe('filters', () => {
  it('sends price, size and colour to the server; typing alone sends nothing', async () => {
    await mount();
    expect(count()).toBe('search.results{"count":90}');
    await openFilters();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    const before = requests().length;
    type('search.f.priceMax', '5000');
    type('catalog.filters.width', '180');
    await settle();
    expect(requests()).toHaveLength(before);
    total = () => 7;
    await apply();
    const sent = lists().at(-1)!;
    expect(sent.get('priceMax')).toBe('5000');
    expect(sent.get('maxWidthCm')).toBe('180');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(count()).toBe('search.results{"count":7}');
    await openFilters();
    await colour('yeşil');
    expect(lists().at(-1)!.get('colour')).toBe('yeşil');
    // The options are asked without the colour choice, so the other colours stay listed.
    expect(counts().every((params) => params.get('colour') === null)).toBe(true);
  });

  it('closing the form with "Filtrele" keeps what was typed', async () => {
    await mount();
    await openFilters();
    type('catalog.filters.height', '75');
    act(() => toggle().click());
    await settle();
    expect(lists().at(-1)!.get('maxHeightCm')).toBe('75');
  });

  it('lists active filters as removable chips and clears them all, Montelenebilir included, but not the category', async () => {
    await mount();
    await click('oturma');
    await click('catalog.mountable');
    await openFilters();
    type('search.f.priceMin', '100');
    type('catalog.filters.width', '90');
    await colour('bej');
    await apply();
    expect(chips()).toEqual(['discover.filters.priceFrom{"min":100}', 'catalog.filters.maxWidthCm{"cm":90}', 'bej', 'discover.filters.clearAll']);
    act(() => host.querySelector<HTMLButtonElement>('[data-active-filters] button')!.click());
    await settle();
    expect(lists().at(-1)!.get('priceMin')).toBeNull();
    expect(lists().at(-1)!.get('maxWidthCm')).toBe('90');
    client.clear();
    await click('discover.filters.clearAll');
    const sent = lists().at(-1)!;
    expect([sent.get('maxWidthCm'), sent.get('colour'), sent.get('mountable')]).toEqual([null, null, null]);
    expect(sent.get('category')).toBe('oturma');
    expect(host.querySelector('[data-active-filters]')).toBeNull();
  });

  it('come back when the sheet is reopened and stay out of every other entry point', async () => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, products: guestProducts,
      scene: guestScene([placed('table', tableProduct.id), placed('sofa', sofaProduct.id, { position: { x: 6, y: 0, z: 3 } })]),
    });
    await mount();
    await openFilters();
    type('catalog.filters.width', '90');
    await apply();
    await mount();
    expect(lists().at(-1)!.get('maxWidthCm')).toBe('90');
    expect(chips()).toContain('catalog.filters.maxWidthCm{"cm":90}');
    const sofa = { categorySlug: undefined, width: 2, depth: 0.9, height: 0.8 };
    const others: Partial<Parameters<typeof CatalogSheet>[0]>[] = [
      { branch: 'aydinlatma' },
      { hostFilter: 'table' },
      { mode: 'replace', replaceTarget: { kind: 'item', id: 'sofa' }, allowsAnchor: 'FLOOR', reference: sofa },
      { mode: 'replace', replaceTarget: { kind: 'item', id: 'sofa' }, allowsAnchor: 'FLOOR', reference: { ...sofa, categorySlug: 'kanepe' } },
    ];
    for (const props of others) {
      vi.mocked(api).mockClear();
      client.clear();
      await mount(props);
      expect(requests().length).toBeGreaterThan(0);
      expect(requests().every((params) => params.get('maxWidthCm') === null)).toBe(true);
    }
    // One replaced object's filters are not the next one's.
    await mount(others[2]);
    await openFilters();
    type('catalog.filters.width', '200');
    await apply();
    expect(lists().at(-1)!.get('maxWidthCm')).toBe('200');
    vi.mocked(api).mockClear();
    client.clear();
    await mount({ ...others[2], replaceTarget: { kind: 'item', id: 'table' } });
    expect(lists().at(-1)!.get('maxWidthCm')).toBeNull();
  });

  it('offers "fits this space" only where the space is known, and caps the size with it', async () => {
    await mount();
    await openFilters();
    expect(host.textContent).not.toContain('catalog.filters.fits');
    await mount({
      mode: 'replace', replaceTarget: { kind: 'captured', id: 'scan' }, allowsAnchor: 'FLOOR',
      reference: { width: 0.9, depth: 0.6, height: 0.75 },
    });
    await openFilters();
    const row = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith('catalog.filters.fitsPlace'))!;
    expect(row.textContent).toContain('90×60×75');
    act(() => row.click());
    await settle();
    const sent = lists().at(-1)!;
    expect([sent.get('maxWidthCm'), sent.get('maxDepthCm'), sent.get('maxHeightCm')]).toEqual(['90', '60', '75']);
  });

  it('subtracts the replaced product, which the list hides, from the count', async () => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom,
      products: [...guestProducts, { ...sofaProduct, id: 'p1-0' } as EditorProduct], scene: guestScene([placed('old', 'p1-0')]),
    });
    await mount({ mode: 'replace', replaceTarget: { kind: 'item', id: 'old' }, allowsAnchor: 'FLOOR' });
    expect(count()).toBe('search.results{"count":89}');
  });
});

describe('nothing found', () => {
  it('names the filter to loosen with what it brings back, and applies it', async () => {
    await mount();
    await openFilters();
    type('search.f.priceMax', '100');
    type('catalog.filters.width', '20');
    // Only the width is too tight: without it 4 products are left, without the price still none.
    total = (params) => (params.get('maxWidthCm') ? 0 : 4);
    await apply();
    const empty = host.querySelector('[data-testid="catalog-filter-empty"]')!;
    expect(empty.textContent).toContain('catalog.filters.empty');
    const offers = [...empty.querySelectorAll('button')].map((b) => b.textContent);
    expect(offers).toEqual(['catalog.filters.loosen{"label":"catalog.filters.maxWidthCm{\\"cm\\":20}","count":4}', 'discover.filters.clearAll']);
    act(() => empty.querySelector('button')!.click());
    await settle();
    expect(document.activeElement).toBe(toggle());
    expect(lists().at(-1)!.get('maxWidthCm')).toBeNull();
    expect(lists().at(-1)!.get('priceMax')).toBe('100');
    expect(host.querySelector('[data-testid="catalog-filter-empty"]')).toBeNull();
  });

  it('says so when no single filter helps', async () => {
    await mount();
    await openFilters();
    type('search.f.priceMax', '1');
    type('catalog.filters.width', '1');
    total = () => 0;
    await apply();
    expect(host.querySelector('[data-testid="catalog-filter-empty"]')!.textContent).toContain('catalog.filters.loosenNone');
  });
});

describe('GENEL-05 review', () => {
  /** A replacement of `p1-0`, which every answer of the fake server starts with and the list hides. */
  const replaceOwn = async (reference?: Parameters<typeof CatalogSheet>[0]['reference']) => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom,
      products: [...guestProducts, { ...sofaProduct, id: 'p1-0', categorySlug: 'kanepe' } as EditorProduct], scene: guestScene([placed('old', 'p1-0')]),
    });
    await mount({ mode: 'replace', replaceTarget: { kind: 'item', id: 'old' }, allowsAnchor: 'FLOOR', reference });
  };

  it('never offers to loosen a filter when only the replaced product would come back', async () => {
    await replaceOwn();
    await openFilters();
    type('search.f.priceMax', '100');
    type('catalog.filters.width', '20');
    // Without the width only the replaced product itself matches; without the price it and two others.
    total = (params) => (!params.get('maxWidthCm') ? 1 : !params.get('priceMax') ? 3 : 0);
    await apply();
    const offers = [...host.querySelectorAll('[data-testid="catalog-filter-empty"] button')].map((b) => b.textContent);
    expect(offers).toEqual(['catalog.filters.loosen{"label":"discover.filters.priceTo{\\"max\\":100}","count":2}', 'discover.filters.clearAll']);
  });

  it('offers no category that holds only the replaced product', async () => {
    total = (params) => (params.get('category') === 'oturma' ? 1 : 5);
    await replaceOwn();
    expect(names('search.f.category')).toEqual(['catalog.all', 'aydinlatma', 'dekor']);
  });

  it('keeps the categories it already counted while another count is on its way', async () => {
    const serve = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(((url: string) => (String(url).includes('category=koltuk&') ? new Promise(() => {}) : serve(url))) as typeof api);
    await replaceOwn();
    expect(names('search.f.category')).toEqual(['catalog.all', 'oturma', 'aydinlatma', 'dekor']);
    await click('oturma');
    expect(names('search.f.category')).toEqual(['catalog.all', 'oturma', 'aydinlatma', 'dekor']);
    expect(names('catalog.subcategory')).toEqual(['catalog.back', 'kanepe']);
  });

  it('shows a category whose count failed before the retry answers', async () => {
    client.setDefaultOptions({ queries: { retry: 1, retryDelay: 60_000 } });
    const serve = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(((url: string) => (String(url).includes('category=dekor&') ? Promise.reject(new Error('down')) : serve(url))) as typeof api);
    await replaceOwn();
    expect(names('search.f.category')).toContain('dekor');
  });

  it('does not claim that no filter helps when the counts failed', async () => {
    await mount();
    await openFilters();
    type('search.f.priceMax', '100');
    type('catalog.filters.width', '20');
    total = () => 0;
    const serve = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(((url: string) => (new URL(url, 'http://x').searchParams.has('page') ? serve(url) : Promise.reject(new Error('down')))) as typeof api);
    await apply();
    const empty = host.querySelector('[data-testid="catalog-filter-empty"]')!;
    expect(empty.textContent).toContain('catalog.filters.empty');
    expect(empty.textContent).not.toContain('catalog.filters.loosen');
    expect([...empty.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['discover.filters.clearAll']);
  });

  it('counts the ways out of an empty result once the search rests, not on every letter', async () => {
    await mount();
    await openFilters();
    type('search.f.priceMax', '100');
    type('catalog.filters.width', '20');
    total = () => 0;
    await apply();
    const before = counts().length;
    for (const text of ['k', 'ka', 'kan']) {
      type('nav.search', text);
      await settle();
    }
    expect(counts()).toHaveLength(before);
    await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
    await settle();
    expect(counts().slice(before).map((params) => params.get('q'))).toEqual(['kan', 'kan']);
  });

  it('keeps what is typed when another filter is removed, and empties it with "Filtreleri temizle"', async () => {
    await mount();
    await openFilters();
    type('search.f.priceMax', '5000');
    await apply();
    await openFilters();
    type('catalog.filters.width', '80');
    act(() => host.querySelector<HTMLButtonElement>('[data-active-filters] button')!.click());
    await settle();
    const value = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value;
    expect([value('search.f.priceMax'), value('catalog.filters.width')]).toEqual(['', '80']);
    await colour('bej');
    await click('discover.filters.clearAll');
    expect(value('catalog.filters.width')).toBe('');
    await apply();
    expect(lists().at(-1)!.get('maxWidthCm')).toBeNull();
  });

  it('names every filled field on the screen', async () => {
    await mount();
    await openFilters();
    for (const label of ['catalog.filters.width', 'catalog.filters.depth', 'catalog.filters.height', 'search.f.priceMin', 'search.f.priceMax'])
      expect(host.querySelector(`input[aria-label="${label}"]`)!.closest('label')?.textContent).toBe(label);
  });
});

describe('host categories', () => {
  const load = (hostProducts: EditorProduct[] = guestProducts) =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, products: hostProducts,
      scene: guestScene([placed('table', tableProduct.id), placed('sofa', sofaProduct.id, { position: { x: 6, y: 0, z: 3 } })]),
    });

  it('a table offers only categories with something for it, and leaves bedding to the server', async () => {
    load();
    total = (params) => {
      const slugs = params.get('category')?.split(',') ?? [];
      return slugs.some((slug) => ['oturma', 'kanepe', 'koltuk', 'spot'].includes(slug)) && slugs.length === 1 ? 0 : 5;
    };
    await mount({ hostFilter: 'table' });
    expect(names('search.f.category')).toEqual(['catalog.all', 'aydinlatma', 'dekor']);
    expect(lists()[0]!.get('category')).toBe('oturma,aydinlatma,vazo');
    expect(counts().every((params) => params.get('allowsAnchor') === 'SURFACE')).toBe(true);
    await click('aydinlatma');
    expect(names('catalog.subcategory')).toEqual(['catalog.back', 'masa-lambasi']);
    await click('dekor');
    expect(names('catalog.subcategory')).toEqual(['catalog.back', 'vazo']);
    expect(lists().at(-1)!.get('category')).toBe('vazo');
  });

  it('keeps a category whose count failed', async () => {
    load();
    const serve = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(((url: string) => (String(url).includes('category=oturma&') ? Promise.reject(new Error('down')) : serve(url))) as typeof api);
    await mount({ hostFilter: 'table' });
    expect(names('search.f.category')).toContain('oturma');
  });

  it('a bed offers its own categories only when more than one has products', async () => {
    const bed = { ...sofaProduct, softHostGuests: ['kirlent', 'yastik', 'yorgan-nevresim'] } as EditorProduct;
    load([...guestProducts.filter((p) => p.id !== sofaProduct.id), bed]);
    const stocked = new Set(['yastik']);
    total = (params) => (params.get('category')!.split(',').some((slug) => stocked.has(slug)) ? 3 : 0);
    await mount({ hostFilter: 'sofa' });
    expect(group('search.f.category')).toBeNull();
    stocked.add('yorgan-nevresim');
    client.clear();
    await mount({ hostFilter: 'sofa' });
    expect(names('search.f.category')).toEqual(['catalog.all', 'yastik', 'yorgan-nevresim']);
    await click('yastik');
    expect(lists().at(-1)!.get('category')).toBe('yastik');
    expect(pressed('search.f.category')).toEqual(['yastik']);
    client.removeQueries({ queryKey: ['products', 'infinite'] });
    await click('catalog.all');
    expect(lists().at(-1)!.get('category')).toBe('kirlent,yastik,yorgan-nevresim');
  });
});

it('shows the whole product on the light mat, without a "3D" badge', async () => {
  await mount();
  const image = host.querySelector<HTMLImageElement>('[data-product-id] img')!;
  expect(image.className).toContain('object-contain');
  expect(image.parentElement!.className).toContain('bg-ink-50');
  expect(host.querySelector('[data-product-id]')!.textContent).not.toContain('3D');
});
