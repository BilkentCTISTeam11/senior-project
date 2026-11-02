// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as CatalogApi from '../catalog/catalog.api';
import type * as CreditsApi from '../catalog/credits.api';
import { ProductPage } from './ProductPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scene = vi.hoisted(() => ({
  inquiry: true as boolean | undefined,
  noPrefs: false,
  kind: 'OBJECT' as 'OBJECT' | 'SURFACE',
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../components/catalog/FavoriteButton', () => ({ FavoriteToggleButton: () => null }));
vi.mock('../components/catalog/MediaViewer', () => ({ MediaViewer: () => null }));
vi.mock('../components/catalog/ModelViewer', () => ({ ModelViewer: () => null }));
vi.mock('../components/catalog/ProductCard', () => ({ ProductGrid: () => null }));
vi.mock('../catalog/credits.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CreditsApi>()),
  useProductCredits: () => ({
    data: {
      productSlug: 'clock',
      productName: 'Clock',
      models: [
        {
          source: 'abo',
          licenceId: 'CC-BY-4.0',
          licenceName: 'CC BY 4.0',
          licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
          author: 'Amazon.com',
          attribution: 'Amazon.com',
          changes: 'unmodified',
          sourceUrl: null,
          generator: null,
          photo: null,
          images: [],
        },
      ],
    },
  }),
}));
vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogApi>()),
  useProduct: () => ({
    isPending: false,
    isError: false,
    data: {
      id: 'p1',
      slug: 'clock',
      name: 'Clock',
      kind: scene.kind,
      description: '',
      price: 10,
      currency: 'TRY',
      width: 1,
      depth: 1,
      height: 1,
      anchorType: 'WALL',
      materials: [],
      colours: [],
      externalUrl: null,
      images: [],
      variants: [],
      asset: null,
      isBundle: false,
      bundleMembers: [],
      otherFromVendor: [],
      vendor: {
        id: 'v1',
        slug: 'renoda-acik-katalog',
        companyName: 'Renoda Açık Katalog',
        averageRating: 0,
        ratingCount: 0,
        locations: [],
        contactPrefs: scene.noPrefs
          ? undefined
          : { inquiry: scene.inquiry, directions: true, website: true },
      },
    },
  }),
}));

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount() {
  const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], {
    initialEntries: ['/p/clock'],
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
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

it('shows the ask-the-vendor action when the vendor accepts inquiries', async () => {
  scene.inquiry = true;
  const el = await mount();
  expect(el.textContent).toContain('catalog.askVendor');
  expect(el.querySelector('[data-testid="product-credits"]')?.textContent).toContain('Amazon.com');
});

it('hides the ask-the-vendor action everywhere when inquiry is switched off (F15)', async () => {
  scene.inquiry = false;
  const el = await mount();
  expect(el.textContent).not.toContain('catalog.askVendor');
  expect(el.textContent).toContain('catalog.placeInRoom');
  // The credits stay visible while the contact action is off.
  expect(el.querySelector('[data-testid="product-credits"]')).not.toBeNull();
});

it('does not crash and keeps the action when an older API sends no contactPrefs', async () => {
  scene.inquiry = true;
  scene.noPrefs = true;
  try {
    const el = await mount();
    expect(el.textContent).toContain('catalog.askVendor');
  } finally {
    scene.noPrefs = false;
  }
});

it('offers no "place in room" for a surface finish (CV2-16b1a); the vendor action stays', async () => {
  scene.inquiry = true;
  scene.kind = 'SURFACE';
  try {
    const el = await mount();
    expect(el.textContent).not.toContain('catalog.placeInRoom');
    expect(el.textContent).toContain('catalog.askVendor');
  } finally {
    scene.kind = 'OBJECT';
  }
});

it('shows no empty action bar for a surface finish whose vendor takes no inquiries', async () => {
  scene.inquiry = false;
  scene.kind = 'SURFACE';
  try {
    const el = await mount();
    expect(el.textContent).not.toContain('catalog.placeInRoom');
    expect(el.querySelector('.fixed.bottom-16')).toBeNull();
  } finally {
    scene.kind = 'OBJECT';
    scene.inquiry = true;
  }
});

it('keeps "place in room" for an object', async () => {
  scene.inquiry = true;
  const el = await mount();
  expect(el.textContent).toContain('catalog.placeInRoom');
});
