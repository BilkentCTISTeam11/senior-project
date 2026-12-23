// @vitest-environment jsdom
// Task 66-A: the catalogue's host filter (server-side category scope for a soft host, client backstop, per-host memory).
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { ProductCard, ProductPage } from '../../catalog/catalog.api';
import { readCatalogNav, resetCatalogMemory, writeCatalogNav } from '../catalogMemory';
import { useEditorStore } from '../editor.store';
import { guestOf, guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct, vaseProduct } from '../guests.fixtures';
import { CatalogSheet } from './CatalogSheet';

vi.mock('../../catalog/categories.api', () => ({ useCategoryTree: () => ({ data: [{ id: 'k', slug: 'kirlent', name: 'kirlent', nameEn: 'k', depth: 0, productCount: 1, children: [] }] }) }));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../editor.api', () => ({ fetchProductsBatch: vi.fn(), fetchFamily: vi.fn() }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (id: string, category: string, extra: Partial<ProductCard> = {}): ProductCard => ({
  displayOnly: false,
  modular: null, id, slug: id, name: `Card ${id}`, price: 100, currency: 'TRY', width: 0.3, depth: 0.3, height: 0.3, anchorType: 'SURFACE',
  thumbnailUrl: null, images: [], has3d: true, mountable: false, carriesItems: false, isBundle: false, bundleItemCount: 0, averageScore: 0,
  reviewCount: 0, vendor: { id: 'v', slug: 'v', companyName: 'Vendor' }, category: { id: category, slug: category, name: category }, family: null, ...extra,
});
const CARDS = [card('c1', 'kirlent'), card('v1', 'vazo-obje'), card('b1', 'vazo-obje', { isBundle: true })];
/** The list's own requests; a category chip's count (GENEL-05) asks for one product only. */
const urls = () =>
  vi.mocked(api).mock.calls.map(([url]) => new URL(String(url), 'http://x').searchParams).filter((params) => params.get('pageSize') !== '1');

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetCatalogMemory();
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation((() =>
    Promise.resolve({ items: CARDS, page: 1, pageSize: 40, total: CARDS.length, facets: { colours: [], materials: [], styles: [], cities: [] } } satisfies ProductPage)) as typeof api);
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, products: guestProducts,
    scene: guestScene([placed('table', tableProduct.id), placed('sofa', sofaProduct.id, { position: { x: 6, y: 0, z: 3 } }), guestOf('legacy', vaseProduct.id, 'sofa', 6, 0.42, 3)]),
  });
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

let session = 0;
async function mount(props: Partial<Parameters<typeof CatalogSheet>[0]>) {
  session += 1;
  act(() => root.render(<QueryClientProvider client={client}><CatalogSheet key={session} onClose={() => {}} {...props} /></QueryClientProvider>));
  await act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0)); });
}
const cardIds = () => [...host.querySelectorAll<HTMLElement>('[data-product-id]')].map((el) => el.dataset.productId);

it('a soft host sends its guest categories to the server, lists only them, and hides the category chips and the mountable toggle', async () => {
  await mount({ mode: 'add', hostFilter: 'sofa' });
  const params = urls()[0]!;
  expect(params.get('category')).toBe('kirlent');
  expect(params.get('allowsAnchor')).toBe('SURFACE');
  expect(cardIds()).toEqual(['c1']); // the vase card the server returned anyway is dropped by the backstop
  expect(host.textContent).not.toContain('catalog.mountable');
  expect(host.textContent).not.toContain('catalog.all');
});

it('a carriesItems host sends no category scope and lists every surface card but bundles', async () => {
  await mount({ mode: 'add', hostFilter: 'table' });
  const params = urls()[0]!;
  expect(params.get('category')).toBeNull();
  expect(params.get('allowsAnchor')).toBe('SURFACE');
  expect(cardIds()).toEqual(['c1', 'v1']);
  expect(host.textContent).not.toContain('catalog.mountable');
});

it('the remembered navigation is per host product: a table\'s category never empties a sofa\'s list', async () => {
  writeCatalogNav('add-on-top:on:table-p', { slug: 'masalar', q: 'masa', mountableOnly: false });
  await mount({ mode: 'add', hostFilter: 'table' });
  expect(urls()[0]!.get('category')).toBe('masalar');
  expect(urls()[0]!.get('q')).toBe('masa');
  vi.mocked(api).mockClear();
  await mount({ mode: 'add', hostFilter: 'sofa' });
  expect(urls()[0]!.get('category')).toBe('kirlent');
  expect(urls()[0]!.get('q')).toBeNull();
  expect(readCatalogNav('add-on-top:on:sofa-p')).toBeDefined();
  expect(readCatalogNav('add-on-top:on:table-p')).toMatchObject({ slug: 'masalar' });
});

it('replacing a legacy guest keeps its own category listed next to what the host accepts', async () => {
  await mount({ mode: 'replace', replaceTarget: { kind: 'item', id: 'legacy' }, allowsAnchor: 'SURFACE', hostFilter: 'sofa' });
  // The similar view opens first; the full list scopes to the host's categories plus the guest's own.
  act(() => { [...host.querySelectorAll<HTMLElement>('[role="tab"]')].at(-1)?.click(); });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  const scopes = urls().map((p) => p.get('category')).filter(Boolean);
  expect(scopes).toContain('kirlent,vazo-obje');
  expect(readCatalogNav('replace-all:SURFACE:*:on:sofa-p')).toBeDefined(); // the replace memory is per host product too
  expect(readCatalogNav('replace-all:SURFACE:*')).toBeUndefined();
});
