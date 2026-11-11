// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { SearchBar } from './SearchBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (slug: string, name: string, count: number, children: CategoryNode[] = []) =>
  ({ id: slug, slug, name, nameEn: null, depth: 0, productCount: count, children }) as CategoryNode;
const mocks = vi.hoisted(() => ({ suggestQuery: vi.fn() }));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [
      node('oturma-grubu', 'Oturma', 43, [
        node('kanepe', 'Kanepe', 14),
        node('koltuk', 'Koltuk', 12),
      ]),
    ],
  }),
}));
vi.mock('../../catalog/catalog.api', () => ({
  formatPrice: (value: number) => `${value} TL`,
  useProductSuggestions: (q: string) => {
    mocks.suggestQuery(q);
    return {
      data:
        q.length >= 2
          ? {
              items: [
                {
                  id: 'p1',
                  slug: 'iz-koltuk',
                  name: 'İz Koltuk',
                  price: 100,
                  currency: 'TRY',
                  thumbnailUrl: null,
                },
              ],
            }
          : undefined,
    };
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { q?: string }) => (values?.q ? `${key}:${values.q}` : key),
  }),
}));

let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
const input = () => host.querySelector<HTMLInputElement>('input')!;
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (k: string) =>
  act(() => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const suggestions = (kind: string) =>
  [...host.querySelectorAll(`[data-suggestion="${kind}"]`)].map((b) => b.textContent);

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  router = createMemoryRouter([{ path: '*', element: <SearchBar /> }], { initialEntries: ['/'] });
  await act(async () => root.render(<RouterProvider router={router} />));
  act(() => input().focus());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it('suggests matching categories and products while typing, and a "search for" row', () => {
  type('kol');
  act(() => vi.advanceTimersByTime(250));
  expect(suggestions('category')).toEqual(['Oturma › Koltuk12']);
  expect(suggestions('product')).toEqual(['İz Koltuk100 TL']);
  expect(suggestions('search-all')).toEqual(['search.searchFor:kol']);
  expect(suggestions('did-you-mean')).toEqual([]);
});

it('offers "Bunu mu demek istediniz?" for a misspelt category and opens it', () => {
  type('kanape');
  expect(suggestions('did-you-mean')).toEqual(['search.didYouMeanShort Oturma › Kanepe']);
  act(() => host.querySelector<HTMLButtonElement>('[data-suggestion="did-you-mean"]')!.click());
  expect(router.state.location.pathname + router.state.location.search).toBe(
    '/search?category=kanepe',
  );
});

it('moves over the rows with the arrow keys and Enter opens the highlighted one', () => {
  type('kol');
  act(() => vi.advanceTimersByTime(250));
  key('ArrowDown'); // category
  key('ArrowDown'); // product
  expect(input().getAttribute('aria-activedescendant')).toMatch(/p_iz-koltuk$/);
  act(() => host.querySelector('form')!.requestSubmit());
  expect(router.state.location.pathname).toBe('/p/iz-koltuk');
});

it('Enter without a highlighted row searches the typed text', () => {
  type('masa');
  act(() => host.querySelector('form')!.requestSubmit());
  expect(router.state.location.search).toBe('?q=masa');
});
