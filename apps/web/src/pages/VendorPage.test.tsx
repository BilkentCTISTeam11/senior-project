// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { VendorPage } from './VendorPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../catalog/catalog.api', () => ({
  useVendor: () => ({
    isPending: false,
    isError: false,
    data: {
      slug: 'lale-ev',
      companyName: 'Lâl Ev',
      ratingCount: 0,
      averageRating: 0,
      productCount: 0,
      websiteUrl: null,
      description: null,
      products: [],
      locations: [
        {
          id: 'ankara-store',
          name: 'Ankara',
          address: 'Adres',
          district: null,
          city: 'Ankara',
          latitude: 39.9,
          longitude: 32.8,
        },
        {
          id: 'virtual-store',
          name: 'Sanal',
          address: 'Adres',
          district: null,
          city: 'İzmir',
          latitude: null,
          longitude: null,
        },
      ],
    },
  }),
}));
vi.mock('../components/catalog/ProductCard', () => ({ ProductGrid: () => null }));
vi.mock('../components/catalog/ReviewsSection', () => ({ ReviewsSection: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('keeps a per-store map link with vendor and location context', async () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <VendorPage />
      </MemoryRouter>,
    ),
  );
  const links = [...element.querySelectorAll<HTMLAnchorElement>('a')].filter(
    (link) => link.textContent === 'map.showOnMap',
  );
  expect(links).toHaveLength(1);
  expect(links[0]!.getAttribute('href')).toBe('/map?vendor=lale-ev&location=ankara-store');
  expect(links[0]!.getAttribute('aria-label')).toContain('map.showStoreOnMap');
  act(() => root.unmount());
  element.remove();
});
