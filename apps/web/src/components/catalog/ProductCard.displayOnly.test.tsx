// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { type ProductCard } from '../../catalog/catalog.api';
import { testI18n } from '../../test-i18n';
import { ProductCardView } from './ProductCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./FavoriteButton', () => ({ FavoriteIconButton: () => null }));

const card = (over: Partial<ProductCard> = {}): ProductCard => ({
  displayOnly: false,
  id: 'p1',
  slug: 'abo-chair',
  name: 'Sandalye',
  price: 1200,
  currency: 'TRY',
  width: 0.5,
  depth: 0.5,
  height: 0.9,
  anchorType: 'FLOOR',
  thumbnailUrl: null,
  images: [],
  has3d: true,
  mountable: false,
  carriesItems: false,
  isBundle: false,
  bundleItemCount: 0,
  averageScore: 0,
  reviewCount: 0,
  vendor: { id: 'v', slug: 'renoda-acik-katalog', companyName: 'Renoda Açık Katalog' },
  category: { id: 'c', slug: 'sandalye', name: 'Sandalye' },
  family: null,
  modular: null,
  ...over,
});

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(product: ProductCard, lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  const router = createMemoryRouter([{ path: '*', element: <ProductCardView product={product} /> }], {
    initialEntries: ['/'],
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );
  });
  return container;
}
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('S5: a display product shows the display-only badge instead of "Tahmini" (TR)', async () => {
  const el = await mount(card({ displayOnly: true, priceIndicative: true }));
  const badge = el.querySelector('[data-testid="display-only"]');
  expect(badge?.textContent).toContain('Gösterim ürünü · satışta değil');
  expect(badge?.getAttribute('title')).toContain('satın alınamaz');
  expect(el.querySelector('[data-testid="price-indicative"]')).toBeNull();
});

it('S5: the badge reads in English too', async () => {
  const el = await mount(card({ displayOnly: true }), 'en');
  expect(el.querySelector('[data-testid="display-only"]')?.textContent).toContain(
    'Display product · not for sale',
  );
});

it('S5: an ordinary product keeps its "Tahmini" badge and shows no display-only badge', async () => {
  const el = await mount(card({ priceIndicative: true }));
  expect(el.querySelector('[data-testid="display-only"]')).toBeNull();
  expect(el.querySelector('[data-testid="price-indicative"]')).not.toBeNull();
});
