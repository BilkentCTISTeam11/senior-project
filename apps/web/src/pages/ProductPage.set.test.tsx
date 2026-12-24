// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import type * as CatalogApi from '../catalog/catalog.api';
import { testI18n } from '../test-i18n';
import { ProductPage } from './ProductPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const total = vi.hoisted(() => ({ current: undefined as number | undefined }));
const piece = vi.hoisted(() => (id: string, name: string) => ({
  offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: { id, slug: id, name, width: 0.4, depth: 0.2, height: 0.4, price: 1, currency: 'TRY', thumbnailUrl: null },
}));
vi.mock('../components/catalog/FavoriteButton', () => ({ FavoriteToggleButton: () => null }));
vi.mock('../components/catalog/MediaViewer', () => ({ MediaViewer: () => null }));
vi.mock('../components/catalog/ModelViewer', () => ({ ModelViewer: () => null }));
vi.mock('../components/catalog/ProductCard', () => ({ ProductGrid: () => null }));
vi.mock('../components/catalog/CreditLines', () => ({ ProductCreditsSection: () => null, ProductTextureLine: () => null }));
vi.mock('../components/catalog/ReviewsSection', () => ({ ReviewsSection: () => null }));
vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogApi>()),
  useProduct: () => ({
    isPending: false,
    isError: false,
    isPlaceholderData: false,
    data: {
      id: 'p1', slug: 'bagley-sofa', name: 'Bagley', kind: 'OBJECT', surface: null, description: '', price: 10, currency: 'TRY',
      width: 1, depth: 1, height: 1, anchorType: 'FLOOR', materials: [], colours: [], externalUrl: null, images: [], variants: [],
      asset: null, isBundle: true, bundleItemCount: total.current, bundleMembers: [piece('module', 'Orta modül'), ...Array.from({ length: 4 }, () => piece('cushion', 'Kırlent'))], otherFromVendor: [], family: null,
      vendor: { id: 'v1', slug: 'v', companyName: 'V', averageRating: 0, ratingCount: 0, locations: [] },
    },
  }),
}));

it.each([['tr', 'Bu takımda 7 parça var', '2 parça şu anda yayında değil.'], ['en', 'This set includes 7 pieces', '2 pieces are not published at the moment.']] as const)(
  'counts the pieces that are not public without describing them (%s)', async (lng, all, hidden) => {
    total.current = 7;
    const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], { initialEntries: ['/p/bagley-sofa'] });
    const container = document.createElement('div');
    const root = createRoot(container);
    const i18n = await testI18n(lng);
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><RouterProvider router={router} /></I18nextProvider></QueryClientProvider>));
    expect(container.textContent).toContain(all);
    expect(container.querySelector('[data-testid="set-hidden-pieces"]')?.textContent).toBe(hidden);
    await act(async () => root.unmount());
    total.current = undefined;
  });

it('OC-42: a set lists equal pieces once with their number and counts every piece', async () => {
  const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], { initialEntries: ['/p/bagley-sofa'] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const i18n = await testI18n('tr');
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  const lines = [...container.querySelectorAll('li')].map((li) => li.querySelector('p')?.textContent).filter((text) => text?.includes('Orta modül') || text?.includes('Kırlent'));
  expect(lines).toEqual(['Orta modül', '4 × Kırlent']);
  expect(container.textContent).toContain(i18n.t('catalog.bundleContents', { count: 5 }));
  const place = [...container.querySelectorAll('button')].filter((b) => b.textContent === i18n.t('catalog.placeInRoom'));
  expect(container.querySelector('[data-testid="set-hidden-pieces"]')).toBeNull();
  expect(place.length).toBeGreaterThan(0);
  expect(place.every((b) => !b.disabled)).toBe(true);
  await act(async () => root.unmount());
  container.remove();
});
