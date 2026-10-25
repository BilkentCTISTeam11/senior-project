// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProductQuery } from '../catalog/catalog.api';
import { DiscoverPage } from './DiscoverPage';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  items: [] as { id: string; name: string }[],
  isPlaceholderData: false,
}));
vi.mock('../catalog/catalog.api', () => ({
  useProducts: (query: ProductQuery) => {
    mocks.query(query);
    return { data: { items: mocks.items }, isPlaceholderData: mocks.isPlaceholderData };
  },
}));
vi.mock('../catalog/categories.api', () => ({
  useCategoryTree: () => ({
    data: [{ id: 'oturma', slug: 'oturma', name: 'Oturma', productCount: 3 }],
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
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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
  mocks.isPlaceholderData = false;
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

it('the Montelenebilir chip filters the catalogue together with the category', () => {
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({
    mountable: undefined,
    category: undefined,
  });
  expect(host.textContent).toContain('home-modules');
  const chip = click('catalog.mountable');
  expect(chip.getAttribute('aria-pressed')).toBe('true');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ mountable: true, pageSize: 24 });
  // A filtered list replaces the curated modules, with its own empty state.
  expect(host.textContent).not.toContain('home-modules');
  expect(host.textContent).toContain('catalog.emptyMountable');
  click('Oturma');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ mountable: true, category: 'oturma' });
  click('catalog.mountable');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({
    mountable: undefined,
    category: 'oturma',
  });
  expect(host.textContent).toContain('catalog.empty');
  expect(host.textContent).not.toContain('catalog.emptyMountable');
});

it('puts the chip right after Tümü, ahead of the category chips', () => {
  const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(labels.slice(0, 3)).toEqual(['catalog.all', 'catalog.mountable', 'Oturma']);
});

// Controlled hook responses model keepPreviousData while the filtered response is delayed.
// Product links let us observe that stale cards are actually removed, not just covered by loading.
it('does not show a placeholder empty state, and preserves unfiltered category loading behavior', () => {
  mocks.isPlaceholderData = true;
  click('Oturma');
  expect(host.textContent).toContain('catalog.empty');
  expect(host.textContent).not.toContain('common.loading');
  click('catalog.mountable');
  expect(host.textContent).toContain('common.loading');
  expect(host.textContent).not.toContain('catalog.empty');
  click('catalog.mountable');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({
    mountable: undefined,
    category: 'oturma',
  });
  expect(host.textContent).toContain('catalog.empty');
  expect(host.textContent).not.toContain('common.loading');
});

it.each([false, true])(
  'hides placeholder cards and empty state until mountable data arrives (empty: %s)',
  (empty) => {
    const render = () =>
      act(() =>
        root.render(
          <MemoryRouter>
            <DiscoverPage />
          </MemoryRouter>,
        ),
      );
    mocks.items = [{ id: 'floor-only', name: 'Floor-only bookcase' }];
    render();
    expect(host.querySelector('a[href="/products/floor-only"]')).not.toBeNull();
    mocks.isPlaceholderData = true;
    const chip = click('catalog.mountable');
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('a[href="/products/floor-only"]')).toBeNull();
    expect(host.textContent).toContain('common.loading');
    expect(host.textContent).not.toContain('catalog.emptyMountable');
    expect(host.textContent).not.toContain('catalog.empty');

    mocks.items = empty ? [] : [{ id: 'wall-tv', name: 'Wall-mountable TV' }];
    mocks.isPlaceholderData = false;
    render();
    expect(host.textContent).not.toContain('common.loading');
    expect(host.querySelector('a[href="/products/floor-only"]')).toBeNull();
    expect(host.querySelector('a[href="/products/wall-tv"]') !== null).toBe(!empty);
    expect(host.textContent!.includes('catalog.emptyMountable')).toBe(empty);
  },
);
