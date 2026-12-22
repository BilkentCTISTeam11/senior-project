// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as CatalogApi from '../catalog/catalog.api';
import { type ProductDetail } from '../catalog/catalog.api';
import { FAMILY, FAMILY_MEMBERS } from '../catalog/family.fixtures';
import { testI18n } from '../test-i18n';
import { ProductPage } from './ProductPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reviews = vi.hoisted(() => ({
  refIds: [] as string[],
  onlyOnePickerMember: false,
  scope: undefined as 'ALL' | 'EDITOR' | undefined,
  category: undefined as string | undefined,
  deep: false,
}));
vi.mock('../components/catalog/FavoriteButton', () => ({ FavoriteToggleButton: () => null }));
vi.mock('../components/catalog/MediaViewer', () => ({ MediaViewer: () => null }));
vi.mock('../components/catalog/ModelViewer', () => ({ ModelViewer: () => null }));
vi.mock('../components/catalog/ProductCard', () => ({ ProductGrid: () => null }));
vi.mock('../components/catalog/CreditLines', () => ({ ProductCreditsSection: () => null }));
vi.mock('../components/catalog/ReviewsSection', () => ({
  ReviewsSection: ({ refId }: { refId: string }) => {
    reviews.refIds.push(refId);
    return null;
  },
}));

const detail = (slug: string): ProductDetail => {
  const m = FAMILY_MEMBERS.find((x) => x.slug === slug)!;
  return {
    displayOnly: false,
    modular: null,
    id: m.productId,
    slug,
    name: `Kanepe ${m.label}`,
    description: '',
    price: m.price,
    currency: 'TRY',
    width: m.width,
    depth: m.depth,
    height: m.height,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    carriesItems: false,
    materials: [],
    colours: [],
    styleTags: [],
    externalUrl: null,
    averageScore: 0,
    reviewCount: 0,
    images: [
      { id: `${slug}-1`, url: `https://img.test/${slug}-1.jpg`, width: null, height: null },
      { id: `${slug}-2`, url: `https://img.test/${slug}-2.jpg`, width: null, height: null },
    ],
    variants: [],
    asset: null,
    vendor: {
      id: 'v',
      slug: 'lal',
      companyName: 'Lâl',
      description: null,
      websiteUrl: null,
      averageRating: 0,
      ratingCount: 0,
      locations: [],
    },
    category: { id: 'c', slug: reviews.category ?? 'kanepe', name: 'Kanepe', parent: null },
    otherFromVendor: [],
    // CV2-04g S4: a deep recessed spot (Family B) as the API resolves it with the flag on.
    ...(reviews.deep
      ? { categorySlug: 'spot', currentValidatedAsset: { recessShape: 'CIRCLE' } as never, resolvedRecessDepth: 0.095 }
      : {}),
    family: {
      ...FAMILY,
      ...(reviews.scope ? { pickerScope: reviews.scope } : {}),
      members: (reviews.onlyOnePickerMember
        ? [FAMILY.members[0]!, { ...FAMILY.members[1]!, axis: 'MOUNT' as never }]
        : FAMILY.members
      ).map((x) => ({ ...x, selected: x.slug === slug })),
    },
    isBundle: false,
    bundleMembers: [],
  };
};

vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogApi>()),
  useProduct: (slug: string | undefined) => ({
    isPending: false,
    isError: false,
    isPlaceholderData: false,
    data: slug ? detail(slug) : undefined,
  }),
}));

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(path: string) {
  const i18n = await testI18n('tr');
  const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], {
    initialEntries: [path],
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  return { container, router };
}
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  reviews.refIds = [];
  reviews.onlyOnePickerMember = false;
  reviews.scope = undefined;
  reviews.deep = false;
});

it('shows the picker above the options, and choosing a sibling replaces the URL and resets the gallery', async () => {
  const { container, router } = await mount('/p/sofa-gri');
  expect(container.querySelector('h1')!.textContent).toBe('Kanepe Gri');
  const radio = (label: string) =>
    container.querySelector<HTMLElement>(`[role="radio"][aria-label="${label}"]`)!;
  expect(radio('Gri').getAttribute('aria-checked')).toBe('true');

  // gallery moved to the second photograph
  await act(async () => container.querySelector<HTMLElement>('[aria-label="2 / 2"]')!.click());
  expect(container.querySelector('[aria-label="2 / 2"]')!.getAttribute('aria-current')).toBe(
    'true',
  );

  const lengthBefore = window.history.length;
  await act(async () => radio('Deri').click());
  expect(router.state.location.pathname).toBe('/p/sofa-deri');
  expect(window.history.length).toBe(lengthBefore); // replace, not push
  expect(container.querySelector('h1')!.textContent).toBe('Kanepe Deri');
  expect(radio('Deri').getAttribute('aria-checked')).toBe('true');
  expect(radio('Gri').getAttribute('aria-checked')).toBe('false');
  // price, gallery and reviews belong to the chosen member
  expect(container.textContent).toContain('₺64.900');
  expect(container.querySelector('[aria-label="1 / 2"]')!.getAttribute('aria-current')).toBe(
    'true',
  );
  expect(container.querySelector('[aria-label="2 / 2"]')!.getAttribute('aria-current')).toBe(
    'false',
  );
  expect(reviews.refIds.at(-1)).toBe('m-deri');
});

it('shows no picker when fewer than two options remain after the picker allow-list', async () => {
  reviews.onlyOnePickerMember = true;
  const { container } = await mount('/p/sofa-gri');
  expect(container.querySelector('[data-testid="family-picker"]')).toBeNull();
  expect(container.querySelector('h1')!.textContent).toBe('Kanepe Gri');
});

it('CV2-04g S4: pickerScope EDITOR hides the picker, shows the editor note and the product it was opened for', async () => {
  reviews.scope = 'EDITOR';
  const { container } = await mount('/p/sofa-deri');
  expect(container.querySelector('[role="radiogroup"]')).toBeNull();
  expect(container.querySelector('[role="radio"]')).toBeNull();
  expect(container.querySelector('[data-testid="family-size-in-editor"]')!.textContent).toBe(
    'Boyut, yerleştirdikten sonra editörde seçilir.',
  );
  // the page is still the product it was opened for
  expect(container.querySelector('h1')!.textContent).toBe('Kanepe Deri');
  expect(container.textContent).toContain('₺64.900');
  expect(container.querySelector('[data-testid="needs-drop"]')).toBeNull();
});

it('CV2-04g S4: pickerScope ALL, and a response without pickerScope (older API), keep the picker', async () => {
  reviews.scope = 'ALL';
  const all = await mount('/p/sofa-gri');
  expect(all.container.querySelector('[role="radiogroup"]')).not.toBeNull();
  expect(all.container.querySelector('[data-testid="family-size-in-editor"]')).toBeNull();
  reviews.scope = undefined;
  const older = await mount('/p/sofa-gri');
  expect(older.container.querySelectorAll('[role="radiogroup"]').length).toBeGreaterThan(0);
  expect(older.container.querySelectorAll('[data-testid="family-size-in-editor"]').length).toBe(0);
});

it('CV2-16g1a: a door family (kapi, EDITOR) hides the picker, says the size is chosen in the editor and never "asma tavan gerektirir"', async () => {
  reviews.scope = 'EDITOR';
  reviews.category = 'kapi';
  const { container } = await mount('/p/sofa-deri');
  expect(container.querySelector('[role="radiogroup"]')).toBeNull();
  expect(container.querySelector('[data-testid="family-size-in-editor"]')!.textContent).toBe(
    'Boyut, yerleştirdikten sonra editörde seçilir.',
  );
  expect(container.querySelector('[data-testid="needs-drop"]')).toBeNull();
  reviews.category = undefined;
});

it('CV2-04g S4: a Family B spot says "asma tavan gerektirir" next to its dimensions', async () => {
  reviews.scope = 'EDITOR';
  reviews.deep = true;
  const { container } = await mount('/p/sofa-gri');
  expect(container.querySelector('[data-testid="needs-drop"]')!.textContent).toContain('asma tavan gerektirir');
});
