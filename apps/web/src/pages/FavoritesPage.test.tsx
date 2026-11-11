// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FavoritesPage } from './FavoritesPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (id: string, name: string, price: number, category: string, vendor = 'Mera Form') => ({
  id,
  slug: id,
  name,
  price,
  vendor: { companyName: vendor },
  category: { slug: category.toLowerCase(), name: category },
});
const mocks = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('../catalog/favorites.api', () => ({
  useFavorites: () => ({ isPending: false, data: mocks.data }),
}));
vi.mock('../components/catalog/ProductCard', () => ({
  ProductGrid: ({ products }: { products: { id: string; name: string }[] }) => (
    <ul data-testid="grid">
      {products.map((p) => (
        <li key={p.id}>{p.name}</li>
      ))}
    </ul>
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { q?: string; count?: number }) =>
      values?.q
        ? `${key}:${values.q}`
        : values?.count !== undefined
          ? `${key}:${values.count}`
          : key,
  }),
}));

let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
const names = () =>
  [...host.querySelectorAll('[data-testid="grid"] li')].map((li) => li.textContent);
const input = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
async function mount(path = '/favorites') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  router = createMemoryRouter([{ path: '/favorites', element: <FavoritesPage /> }], {
    initialEntries: [path],
  });
  await act(async () => root.render(<RouterProvider router={router} />));
}

beforeEach(() => {
  // The category chip row measures itself (jsdom has no ResizeObserver).
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocks.data = [
    card('a', 'Lauren Leather Armchair', 16700, 'Koltuk'),
    card('b', 'Edgewest Loveseat', 29350, 'Kanepe'),
    card('c', 'Fridge Side By Side', 39250, 'Buzdolabı', 'Renoda Stüdyo'),
    card('d', 'Aiden Sectional', 37750, 'Kanepe'),
  ];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('searches name, vendor and category, ignoring case and Turkish letters', async () => {
  await mount();
  expect(names()).toHaveLength(4);
  type('KANEPE');
  expect(names()).toEqual(['Edgewest Loveseat', 'Aiden Sectional']);
  type('renoda studyo');
  expect(names()).toEqual(['Fridge Side By Side']);
  expect(new URLSearchParams(router.state.location.search).get('q')).toBe('renoda studyo');
  type('yok boyle');
  expect(host.textContent).toContain('favorites.noMatch:yok boyle');
  act(() =>
    [...host.querySelectorAll('button')]
      .find((b) => b.textContent === 'favorites.showAll')!
      .click(),
  );
  expect(input().value).toBe('');
  expect(names()).toHaveLength(4);
});

it('lists the categories with counts, filters by one, and sorts by price', async () => {
  await mount('/favorites?sort=price_desc');
  const chips = [...host.querySelectorAll('[aria-pressed]')].map((b) => b.textContent);
  expect(chips).toEqual(['catalog.all (4)', 'Kanepe (2)', 'Buzdolabı (1)', 'Koltuk (1)']);
  expect(names()).toEqual([
    'Fridge Side By Side',
    'Aiden Sectional',
    'Edgewest Loveseat',
    'Lauren Leather Armchair',
  ]);
  act(() =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Kanepe (2)')!.click(),
  );
  expect(names()).toEqual(['Aiden Sectional', 'Edgewest Loveseat']);
  expect(new URLSearchParams(router.state.location.search).get('category')).toBe('kanepe');
});

it('restores the search from the URL (Back from a product)', async () => {
  await mount('/favorites?q=fridge');
  expect(input().value).toBe('fridge');
  expect(names()).toEqual(['Fridge Side By Side']);
});

it('keeps the empty state without search tools when nothing is saved', async () => {
  mocks.data = [];
  await mount();
  expect(host.textContent).toContain('favorites.empty');
  expect(host.querySelector('input[type="search"]')).toBeNull();
});
