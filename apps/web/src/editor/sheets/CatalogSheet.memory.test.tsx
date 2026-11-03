// @vitest-environment jsdom
// Task 60-D (scroll memory) and 60-E (equivalents, breadcrumb) of the editor catalogue sheet.
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { ProductCard, ProductPage } from '../../catalog/catalog.api';
import type { CategoryNode } from '../../catalog/categories.api';
import { catalogQueryKey, readCatalogScroll, resetCatalogMemory, writeCatalogScroll } from '../catalogMemory';
import { useEditorStore } from '../editor.store';
import { CatalogSheet } from './CatalogSheet';

const mocks = vi.hoisted(() => ({
  tree: undefined as CategoryNode[] | undefined,
  sparseTree: undefined as CategoryNode[] | undefined,
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: (options?: { sparse?: boolean }) => ({ data: options?.sparse ? (mocks.sparseTree ?? mocks.tree) : mocks.tree }),
}));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../editor.api', () => ({ fetchProductsBatch: vi.fn() }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (slug: string, children: CategoryNode[] = []): CategoryNode => ({
  id: slug, slug, name: slug, nameEn: slug, depth: 0, productCount: 1, children,
});
const card = (id: string, size: [number, number, number] = [1, 1, 1], extra: Partial<ProductCard> = {}): ProductCard => ({
  id, slug: id, name: `Card ${id}`, price: 100, currency: 'TRY', width: size[0], depth: size[1], height: size[2],
  anchorType: 'FLOOR', thumbnailUrl: null, images: [], has3d: true, mountable: false, carriesItems: false, isBundle: false,
  bundleItemCount: 0, averageScore: 0, reviewCount: 0, vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  category: { id: 'c', slug: 'c', name: 'c' }, family: null, ...extra,
});
/** `/products?…` → a page of `pageSize` generated cards (`<category>-<page>-<i>`) out of `total`. */
function serve(total: number, items?: (params: URLSearchParams) => ProductCard[]) {
  vi.mocked(api).mockImplementation(((url: string) => {
    const params = new URLSearchParams(url.split('?')[1]);
    const page = Number(params.get('page') ?? 1);
    const pageSize = Number(params.get('pageSize') ?? 40);
    const count = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize));
    const prefix = params.get('category') ?? 'all';
    return Promise.resolve({
      items: items?.(params) ?? Array.from({ length: count }, (_, i) => card(`${prefix}-${page}-${i}`)),
      page, pageSize, total,
      facets: { colours: [], materials: [], styles: [], cities: [] },
    } satisfies ProductPage);
  }) as typeof api);
}
const pagesRequested = () => vi.mocked(api).mock.calls.map(([url]) => Number(new URLSearchParams(String(url).split('?')[1]).get('page')));

// Geometry: the scroll box's top is at 100 px; card i of the list sits at 100 + 50·i − scrollTop and is 40 px tall.
const scrollTops = new WeakMap<Element, number>();
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // Synchronous frames; the returned 0 lets the next scroll schedule again.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return scrollTops.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { scrollTops.set(this, Math.max(0, value)); },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = this.closest('[data-sheet-content]')?.parentElement;
    const cards = box ? [...box.querySelectorAll('[data-product-id]')] : [];
    const index = cards.indexOf(this);
    const top = index < 0 ? 100 : 100 + 50 * index - (box ? box.scrollTop : 0);
    return { top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetCatalogMemory();
  mocks.tree = undefined;
  mocks.sparseTree = undefined;
  vi.mocked(api).mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
});

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0)); });
const scrollBox = () => host.querySelector('[data-sheet-content]')!.parentElement!;
const cardIds = () => [...host.querySelectorAll<HTMLElement>('[data-product-id]')].map((el) => el.dataset.productId);
function buttonByText(text: string) {
  const button = [...host.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === text);
  expect(button, text).toBeDefined();
  return button!;
}
function scrollTo(top: number) {
  act(() => {
    scrollBox().scrollTop = top;
    scrollBox().dispatchEvent(new Event('scroll'));
  });
}
let session = 0;
async function mount(props: Partial<Parameters<typeof CatalogSheet>[0]> = {}) {
  session += 1;
  const key = session;
  act(() => root.render(<QueryClientProvider client={client}><CatalogSheet key={key} onClose={() => {}} {...props} /></QueryClientProvider>));
  await flush();
}
const allKey = (extra: object = {}) =>
  catalogQueryKey({ mode: 'add', q: undefined, category: undefined, kind: 'OBJECT', has3d: true, allowsAnchor: undefined, mountable: undefined, pageSize: 40, ...extra });

it('restores the first visible card at its offset and the loaded pages after a remount (60-D)', async () => {
  serve(200);
  await mount();
  act(() => buttonByText('catalog.showMore').click());
  await flush();
  expect(cardIds()).toHaveLength(80);
  scrollTo(1520); // card 30 (all-1-30) is the first visible one, 20 px above the box top
  expect(readCatalogScroll(allKey())).toEqual({ anchorId: 'all-1-30', offset: -20, scrollTop: 1520, pages: 2 });
  await mount(); // a new catalogue session: cached pages, restored scroll
  expect(cardIds()).toHaveLength(80);
  expect(scrollBox().scrollTop).toBe(1520);
});

it('refills pages dropped from the cache, at most five, before restoring (60-D)', async () => {
  serve(1000);
  writeCatalogScroll(allKey(), { anchorId: 'all-7-3', offset: 0, scrollTop: 9999, pages: 9 });
  await mount();
  await flush();
  expect(pagesRequested()).toEqual([1, 2, 3, 4, 5]);
  expect(cardIds()).toHaveLength(200);
  // all-7-3 is not loaded (page 7 > 5): the raw scrollTop is the fallback.
  expect(scrollBox().scrollTop).toBe(9999);
});

it('a user scroll before the pages arrived cancels the restore', async () => {
  serve(200);
  writeCatalogScroll(allKey(), { anchorId: 'all-2-0', offset: 0, scrollTop: 2000, pages: 2 });
  let release!: () => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise<ProductPage>((done) => {
    release = () => done({ items: [card('all-1-0')], page: 1, pageSize: 40, total: 200, facets: { colours: [], materials: [], styles: [], cities: [] } });
  }) as ReturnType<typeof api>);
  act(() => root.render(<QueryClientProvider client={client}><CatalogSheet onClose={() => {}} /></QueryClientProvider>));
  act(() => { scrollBox().dispatchEvent(new Event('wheel')); });
  release();
  await flush();
  expect(pagesRequested()).toEqual([1]);
  expect(scrollBox().scrollTop).toBe(0);
});

it('never records placeholder pages under the new key, and a chip change scrolls to the top (S9)', async () => {
  mocks.tree = [node('decor')];
  serve(200);
  await mount();
  scrollTo(500);
  let release!: () => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise<ProductPage>((done) => {
    release = () => done({ items: [card('decor-1-0')], page: 1, pageSize: 40, total: 1, facets: { colours: [], materials: [], styles: [], cities: [] } });
  }) as ReturnType<typeof api>);
  act(() => buttonByText('decor').click());
  expect(scrollBox().scrollTop).toBe(0);
  scrollTo(300); // placeholder (previous) data is shown hidden; nothing may be stored for decor
  expect(readCatalogScroll(allKey({ category: 'decor' }))).toBeUndefined();
  release();
  await flush();
  scrollTo(0);
  expect(readCatalogScroll(allKey({ category: 'decor' }))).toMatchObject({ anchorId: 'decor-1-0', pages: 1 });
  // The Tümü position is kept for its own key.
  expect(readCatalogScroll(allKey())?.scrollTop).toBe(500);
});

const sofa = { categorySlug: 'sofa', width: 2, depth: 0.9, height: 0.8, price: 100, anchorType: 'FLOOR' };
const replaceProps = { mode: 'replace' as const, replaceTarget: { kind: 'item' as const, id: 'item-1' }, allowsAnchor: 'FLOOR' as const, reference: sofa };

it('replace opens on equivalents of the category, ranked by size, and the tab switches to the full list (60-E)', async () => {
  useEditorStore.setState({ scene: null, room: null });
  mocks.tree = [node('living', [node('sofa')])];
  serve(3, (params) =>
    params.get('category') === 'sofa'
      ? [card('far', [4, 1.8, 1.6]), card('close', [2.1, 0.9, 0.8]), card('mid', [2.4, 1, 0.9])]
      : [card('anything')],
  );
  await mount(replaceProps);
  const request = new URLSearchParams(String(vi.mocked(api).mock.calls[0]![0]).split('?')[1]);
  expect(Object.fromEntries(request)).toMatchObject({ category: 'sofa', allowsAnchor: 'FLOOR', kind: 'OBJECT', has3d: 'true', pageSize: '60' });
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('catalog.equivalents.similar');
  expect(cardIds()).toEqual(['close', 'mid', 'far']);
  expect(host.textContent).toContain('catalog.equivalents.similarSize');
  expect(host.textContent).toContain('catalog.equivalents.sameCategory');
  // Breadcrumb of the reference category: the ancestor is a button, the category itself is the current page.
  const crumbs = host.querySelector('nav[aria-label="catalog.breadcrumb"]')!;
  expect(crumbs.textContent).toBe('living › sofa');
  expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe('sofa');
  act(() => buttonByText('catalog.equivalents.all').click());
  await flush();
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('catalog.equivalents.all');
  expect(cardIds()).toEqual(['anything']);
  const full = new URLSearchParams(String(vi.mocked(api).mock.lastCall![0]).split('?')[1]);
  expect(full.get('category')).toBeNull();
  expect(full.get('pageSize')).toBe('40');
});

it('loads a second page of 60 before ranking and offers the scoped full list beyond 120 (S7)', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(130);
  await mount(replaceProps);
  expect(pagesRequested()).toEqual([1, 2]);
  expect(cardIds()).toHaveLength(120);
  expect(host.textContent).toContain('catalog.equivalents.capped');
  expect(host.textContent).not.toContain('catalog.showMore');
  act(() => buttonByText('catalog.equivalents.showAll').click());
  await flush();
  const full = new URLSearchParams(String(vi.mocked(api).mock.lastCall![0]).split('?')[1]);
  expect(full.get('category')).toBe('sofa');
  expect(full.get('pageSize')).toBe('40');
});

it('breadcrumb resolves thin categories from the sparse tree; only public ones navigate (S8)', async () => {
  useEditorStore.setState({ scene: null, room: null });
  mocks.tree = [node('furniture')];
  mocks.sparseTree = [node('furniture', [node('thin', [node('sofa')])])];
  serve(0);
  await mount(replaceProps);
  expect(host.textContent).toContain('catalog.equivalents.empty');
  const crumbs = host.querySelector('nav[aria-label="catalog.breadcrumb"]')!;
  expect(crumbs.textContent).toBe('furniture › thin › sofa');
  expect([...crumbs.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['furniture']);
  act(() => crumbs.querySelector('button')!.click());
  await flush();
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('catalog.equivalents.all');
  expect(new URLSearchParams(String(vi.mocked(api).mock.lastCall![0]).split('?')[1]).get('category')).toBe('furniture');
});

it('without a reference category, replace opens on the full catalogue with no tabs', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(1);
  await mount({ ...replaceProps, reference: { ...sofa, categorySlug: undefined } });
  expect(host.querySelector('[role="tablist"]')).toBeNull();
  expect(new URLSearchParams(String(vi.mocked(api).mock.lastCall![0]).split('?')[1]).get('pageSize')).toBe('40');
});

const replaceAllKey = (extra: object = {}) =>
  catalogQueryKey({ mode: 'replace', q: undefined, category: undefined, kind: 'OBJECT', has3d: true, allowsAnchor: 'FLOOR', mountable: undefined, pageSize: 40, ...extra });
const failOn = (predicate: (params: URLSearchParams) => boolean) => {
  const serveImpl = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(((url: string) =>
    predicate(new URLSearchParams(url.split('?')[1])) ? Promise.reject(new Error('down')) : serveImpl(url)) as typeof api);
};
const statusText = () => [...host.querySelectorAll('[role="status"]')].map((el) => el.textContent).join('|');

it('a failed page 2 settles the equivalents with page 1 instead of retrying forever', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(130);
  failOn((params) => params.get('page') === '2');
  await mount(replaceProps);
  await flush();
  expect(pagesRequested()).toEqual([1, 2]);
  expect(cardIds()).toHaveLength(60);
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(statusText()).toContain('catalog.equivalents.summary');
});

it('a failed first page shows an error with the full catalogue, which takes focus to its tab', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(3);
  failOn((params) => params.get('pageSize') === '60');
  await mount(replaceProps);
  expect(host.textContent).toContain('common.error');
  act(() => buttonByText('catalog.equivalents.showAll').click());
  await flush();
  const allTab = host.querySelector('[role="tab"][aria-selected="true"]');
  expect(allTab?.textContent).toBe('catalog.equivalents.all');
  expect(document.activeElement).toBe(allTab);
});

it('a failed page during a scroll restore falls back to the saved scrollTop and stops loading', async () => {
  serve(200);
  failOn((params) => params.get('page') === '2');
  writeCatalogScroll(allKey(), { anchorId: 'all-3-0', offset: 0, scrollTop: 777, pages: 3 });
  await mount();
  await flush();
  expect(pagesRequested()).toEqual([1, 2]);
  expect(scrollBox().scrollTop).toBe(777);
});

it('replace: the full list restores its own scroll the first time its tab opens, without overwriting it with the top', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(200);
  writeCatalogScroll(replaceAllKey(), { anchorId: 'all-1-12', offset: 10, scrollTop: 0, pages: 1 });
  await mount(replaceProps);
  expect(readCatalogScroll(replaceAllKey())).toMatchObject({ anchorId: 'all-1-12', offset: 10 });
  act(() => buttonByText('catalog.equivalents.all').click());
  await flush();
  // Card 12 at 100 + 600 − scrollTop must sit 10 px below the box top.
  expect(scrollBox().scrollTop).toBe(590);
  expect(readCatalogScroll(replaceAllKey())).toMatchObject({ anchorId: 'all-1-12', offset: 10 });
  // The add catalogue's list is a different entry.
  expect(readCatalogScroll(allKey())).toBeUndefined();
});

it('a breadcrumb ancestor moves focus to the full-list tab; the status announces the result', async () => {
  useEditorStore.setState({ scene: null, room: null });
  mocks.tree = [node('living', [node('sofa')])];
  serve(3);
  await mount(replaceProps);
  expect(statusText()).toContain('catalog.equivalents.summary');
  act(() => (host.querySelector('nav[aria-label="catalog.breadcrumb"] button') as HTMLButtonElement).click());
  await flush();
  expect(document.activeElement?.textContent).toBe('catalog.equivalents.all');
});

it('equivalents search: debounced, keeps the previous ranking dimmed while loading, and says when nothing matches', async () => {
  useEditorStore.setState({ scene: null, room: null });
  serve(3);
  await mount(replaceProps);
  const input = host.querySelector('input')!;
  expect(input.placeholder).toBe('catalog.equivalents.searchPlaceholder');
  const before = cardIds();
  expect(before.length).toBeGreaterThan(0);
  let release!: () => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise<ProductPage>((done) => {
    release = () => done({ items: [], page: 1, pageSize: 60, total: 0, facets: { colours: [], materials: [], styles: [], cities: [] } });
  }) as ReturnType<typeof api>);
  const calls = vi.mocked(api).mock.calls.length;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'yok');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(vi.mocked(api).mock.calls.length).toBe(calls); // not yet: debounced
  await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
  expect(vi.mocked(api).mock.calls.length).toBe(calls + 1);
  expect(cardIds()).toEqual(before);
  expect(host.querySelector('[data-testid="catalog-equivalents"]')?.getAttribute('aria-busy')).toBe('true');
  expect(statusText()).toContain('common.loading');
  release();
  await flush();
  expect(host.textContent).toContain('catalog.equivalents.noMatch');
  expect(host.textContent).not.toContain('catalog.equivalents.empty');
});
