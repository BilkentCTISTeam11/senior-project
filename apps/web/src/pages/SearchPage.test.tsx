// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as CatalogApi from '../catalog/catalog.api';
import type { ProductQuery } from '../catalog/catalog.api';
import { SearchPage } from './SearchPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  queries: [] as ProductQuery[],
  /** MOD-8: the hook options of each `useProducts` call, in call order. */
  options: [] as unknown[],
  total: 0,
  correctedQuery: undefined as string | undefined,
}));
vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  // The URL helpers (fromSearchParams / toSearchParams) stay real.
  ...(await importOriginal<typeof CatalogApi>()),
  useProducts: (query: ProductQuery, options?: unknown) => {
    mocks.queries.push(query);
    mocks.options.push(options);
    return {
      isPending: false,
      data: {
        items: [],
        page: 1,
        pageSize: 24,
        total: mocks.total,
        correctedQuery: mocks.correctedQuery,
        facets: { colours: ['bej'], materials: [], styles: [], cities: ['Ankara'] },
      },
    };
  },
}));
vi.mock('../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [
      {
        id: 'oturma',
        slug: 'oturma-grubu',
        name: 'Oturma',
        nameEn: null,
        depth: 0,
        productCount: 43,
        children: [
          {
            id: 'kanepe',
            slug: 'kanepe',
            name: 'Kanepe',
            nameEn: null,
            depth: 1,
            productCount: 14,
            children: [],
          },
        ],
      },
    ],
  }),
}));
vi.mock('../components/catalog/SearchBar', () => ({ SearchBar: () => null }));
vi.mock('../components/catalog/ProductCard', () => ({ ProductGrid: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { q?: string; count?: number }) =>
      values?.q
        ? `${key}:${values.q}`
        : values?.count !== undefined
          ? `${key}:${values.count}`
          : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

let host: HTMLDivElement;
let root: Root;
async function mount(path: string) {
  mocks.queries = [];
  mocks.options = [];
  const router = createMemoryRouter([{ path: '/search', element: <SearchPage /> }], {
    initialEntries: [path],
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
  return router;
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  mocks.total = 0;
  mocks.correctedQuery = undefined;
});

it('names the understood word of a near match and links to it, keeping the filters', async () => {
  mocks.total = 3;
  mocks.correctedQuery = 'kanepe';
  await mount('/search?q=kanepr&colour=bej');
  const note = host.querySelector('[role="status"]')!;
  expect(note.textContent).toContain('search.noResultsFor:kanepr');
  const link = note.querySelector<HTMLAnchorElement>('[data-testid="corrected-query"]');
  expect(link?.textContent).toBe('kanepe');
  expect(link?.getAttribute('href')).toBe('/search?q=kanepe&colour=bej');
  // The typed word found nothing, so no "results for" heading claims it did.
  expect(host.textContent).not.toContain('search.resultsFor');
});

it('shows the left filters, including cities, and keeps the query text when a filter changes', async () => {
  mocks.total = 3;
  const router = await mount('/search?q=koltuk');
  expect(host.textContent).toContain('search.resultsFor:koltuk');
  expect(host.querySelector('aside [data-filter-list="city"]')).not.toBeNull();
  act(() =>
    host.querySelector<HTMLLabelElement>('aside [data-filter-list="colour"] label')!.click(),
  );
  const params = new URLSearchParams(router.state.location.search);
  expect(params.get('q')).toBe('koltuk');
  expect(params.get('colour')).toBe('bej');
  // Category counts are catalogue-wide, so a text search hides them.
  expect(host.querySelector('aside section ul button')?.textContent).toBe('Oturma');
});

it('offers "Bunu mu demek istediniz?" with a link when a misspelt query finds nothing', async () => {
  await mount('/search?q=kanape');
  const link = host.querySelector<HTMLAnchorElement>('[data-testid="did-you-mean"]');
  expect(link?.textContent).toBe('Oturma › Kanepe');
  expect(link?.getAttribute('href')).toBe('/search?category=kanepe');
  expect(host.textContent).not.toContain('catalog.empty');
});

it('keeps a vendor link parameter in the product query', async () => {
  await mount('/search?vendor=mera-form&q=masa');
  expect(mocks.queries[0]).toMatchObject({ vendor: 'mera-form', q: 'masa' });
});

it('MOD-8: the results ask for series cards (not written into the URL); the facet query keeps single modules', async () => {
  mocks.total = 3;
  const router = await mount('/search?q=kanepe');
  // Each render calls the results query first, then the facet query.
  expect(mocks.options[0]).toEqual({ collapseSeries: true });
  expect(mocks.options[1]).toBeUndefined();
  expect(mocks.queries[0]).not.toHaveProperty('collapseSeries');
  act(() => host.querySelector<HTMLLabelElement>('aside [data-filter-list="colour"] label')!.click());
  expect(router.state.location.search).not.toContain('collapseSeries');
  expect(mocks.options.at(-2)).toEqual({ collapseSeries: true });
});
