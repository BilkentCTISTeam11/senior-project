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
      asset: null, isBundle: false, bundleMembers: [], otherFromVendor: [], family: null,
      modular: { systemId: 's1', slug: 'bagley', name: 'Bagley' },
      vendor: { id: 'v1', slug: 'v', companyName: 'V', averageRating: 0, ratingCount: 0, locations: [] },
    },
  }),
}));

it('MOD-4: the Turkish sentence assembles with the system name in bold', async () => {
  const i18n = await testI18n('tr');
  const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], { initialEntries: ['/p/bagley-sofa'] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  const block = container.querySelector('[data-testid="product-modular-block"]')!;
  expect(block.textContent).toBe('Bu ürün Bagley modüler serisinin parçasıYapılandır');
  expect(block.querySelector('strong')!.textContent).toBe('Bagley');
  await act(async () => root.unmount());
  container.remove();
});
