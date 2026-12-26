// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as CatalogApi from '../catalog/catalog.api';
import type * as CreditsApi from '../catalog/credits.api';
import { useLocationStore } from '../geo/location.store';
import { ProductPage } from './ProductPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scene = vi.hoisted(() => ({
  inquiry: true as boolean | undefined,
  noPrefs: false,
  kind: 'OBJECT' as 'OBJECT' | 'SURFACE',
  priceUnit: 'M2' as 'M2' | 'LITRE',
  textures: [] as CreditsApi.TextureCredit[],
  placeholder: false,
  displayOnly: false,
  offersSamples: undefined as boolean | undefined,
  averageScore: 0,
  reviewCount: 0,
  asset: null as { glbUrl: null } | null,
  externalUrl: null as string | null,
  modular: null as { systemId: string; slug: string; name: string } | null,
  locations: [] as {
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number | null;
    longitude: number | null;
  }[],
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  Trans: ({ i18nKey, values }: { i18nKey: string; values?: Record<string, unknown> }) =>
    `${i18nKey} ${JSON.stringify(values)}`,
  useTranslation: () => ({
    i18n: { language: 'tr', resolvedLanguage: 'tr' },
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock('../catalog/categories.api', () => ({
  useCategoryName: () => (c: { name: string }) => c.name,
  useCategoryTree: () => ({
    data: [
      {
        id: 'c1',
        slug: 'oturma',
        name: 'Oturma',
        children: [{ id: 'c2', slug: 'kanepe', name: 'Kanepe', children: [] }],
      },
    ],
  }),
}));
vi.mock('../projects/SampleButton', () => ({
  SampleButton: ({ product, variant, disabled }: { product: { id: string }; variant: { id: string } | null; disabled: boolean }) => (
    <p data-testid="sample-button">{`${product.id}/${variant?.id ?? '-'}/${disabled}`}</p>
  ),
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
      textures: scene.textures,
    },
  }),
}));
vi.mock('../catalog/catalog.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogApi>()),
  useProduct: () => ({
    isPending: false,
    isError: false,
    isPlaceholderData: scene.placeholder,
    data: {
      id: 'p1',
      slug: 'clock',
      name: 'Clock',
      kind: scene.kind,
      surface: scene.kind === 'SURFACE' ? { priceUnit: scene.priceUnit } : null,
      priceIndicative: scene.kind === 'SURFACE',
      displayOnly: scene.displayOnly,
      offersSamples: scene.offersSamples,
      description: '',
      price: 10,
      currency: 'TRY',
      width: 1,
      depth: 1,
      height: 1,
      anchorType: 'WALL',
      materials: [],
      colours: [],
      externalUrl: scene.externalUrl,
      images:
        scene.kind === 'SURFACE'
          ? [
              { id: 'i1', url: 'https://cdn.test/parke-512.webp' },
              { id: 'i2', url: 'https://cdn.test/parke-variant-512.webp' },
            ]
          : [],
      variants: [],
      asset: scene.asset,
      averageScore: scene.averageScore,
      reviewCount: scene.reviewCount,
      category: { id: 'c2', slug: 'kanepe', name: 'Kanepe', parent: null },
      isBundle: false,
      modular: scene.modular,
      bundleMembers: [],
      otherFromVendor: [],
      vendor: {
        id: 'v1',
        slug: 'renoda-acik-katalog',
        companyName: 'Renoda Açık Katalog',
        averageRating: 0,
        ratingCount: 0,
        locations: scene.locations,
        contactPrefs: scene.noPrefs
          ? undefined
          : { inquiry: scene.inquiry, directions: true, website: true },
      },
    },
  }),
}));

const mounted: { root: Root; container: HTMLElement }[] = [];
let lastRouter: ReturnType<typeof createMemoryRouter> | null = null;
async function mount(path = '/p/clock') {
  const router = createMemoryRouter([{ path: '/p/:slug', Component: ProductPage }], {
    initialEntries: [path],
  });
  lastRouter = router;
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
  scene.placeholder = false;
  scene.displayOnly = false;
  scene.offersSamples = undefined;
  scene.externalUrl = null;
  scene.averageScore = 0;
  scene.reviewCount = 0;
  scene.asset = null;
  vi.unstubAllGlobals();
  scene.locations = [];
  useLocationStore.setState({ city: null, district: null, source: null, autoAttempted: false });
});

it('shows a labelled map button and deep-links to the coordinate store in the chosen city', async () => {
  scene.locations = [
    {
      id: 'ankara-store',
      name: 'Ankara',
      address: 'A',
      city: 'Ankara',
      district: null,
      latitude: 39.9,
      longitude: 32.8,
    },
    {
      id: 'izmir-no-coordinates',
      name: 'İzmir',
      address: 'B',
      city: 'İzmir',
      district: null,
      latitude: null,
      longitude: null,
    },
  ];
  useLocationStore.setState({
    city: 'Ankara',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
  const el = await mount();
  const link = [...el.querySelectorAll<HTMLAnchorElement>('a')].find((entry) =>
    entry.textContent?.includes('map.viewStores'),
  )!;
  expect(link).toBeDefined();
  expect(link.getAttribute('href')).toBe('/map?vendor=renoda-acik-katalog&location=ankara-store');
});

it('does not deep-link to a coordinate-less or wrong-city store', async () => {
  scene.locations = [
    {
      id: 'ankara-store',
      name: 'Ankara',
      address: 'A',
      city: 'Ankara',
      district: null,
      latitude: 39.9,
      longitude: 32.8,
    },
    {
      id: 'izmir-no-coordinates',
      name: 'İzmir',
      address: 'B',
      city: 'İzmir',
      district: null,
      latitude: null,
      longitude: null,
    },
  ];
  useLocationStore.setState({
    city: 'İzmir',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
  const el = await mount();
  const link = [...el.querySelectorAll<HTMLAnchorElement>('a')].find((entry) =>
    entry.textContent?.includes('map.viewStores'),
  )!;
  expect(link.getAttribute('href')).toBe('/map?vendor=renoda-acik-katalog');
});

it('CV2-17: a former slug is replaced by the canonical slug the API answers with (history replaced, not pushed)', async () => {
  const container = await mount('/p/old-clock');
  expect(lastRouter!.state.location.pathname).toBe('/p/clock');
  expect(lastRouter!.state.historyAction).toBe('REPLACE');
  expect(container.querySelector('h1')!.textContent).toBe('Clock');
});

it('CV2-17: placeholder data (a family switch in flight) never triggers the canonical replace', async () => {
  scene.placeholder = true;
  await mount('/p/sibling-loading');
  expect(lastRouter!.state.location.pathname).toBe('/p/sibling-loading');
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

it('shows "/m²", "Tahmini", the thumbnail gallery and one texture licence line for an M2 surface (CV2-16b1b)', async () => {
  scene.kind = 'SURFACE';
  scene.textures = [
    {
      source: 'polyhaven',
      slot: 'color',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://polyhaven.com/license',
      author: 'Rob Tuytel / Poly Haven',
      attribution: 'Poly Haven (polyhaven.com) — CC0-1.0',
      sourceUrl: 'https://polyhaven.com/a/wood_floor_deck',
      changes: 'resized',
    },
  ];
  try {
    const el = await mount();
    const price = el.querySelector('[data-testid="product-price"]')?.textContent ?? '';
    expect(price).toContain('/m²');
    expect(price).toContain('catalog.indicative');
    const lines = el.querySelectorAll('[data-testid="product-texture-line"]');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toBe(
      'credits.textureLine {"sources":"credits.textureSources.polyhaven","licence":"CC0"}',
    );
    const gallery = [...el.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(gallery).toEqual(
      expect.arrayContaining([
        'https://cdn.test/parke-512.webp',
        'https://cdn.test/parke-variant-512.webp',
      ]),
    );
    // A litre-priced surface (paint) gets no texture line.
    scene.priceUnit = 'LITRE';
    const litre = await mount();
    expect(litre.querySelector('[data-testid="product-texture-line"]')).toBeNull();
  } finally {
    scene.kind = 'OBJECT';
    scene.priceUnit = 'M2';
    scene.textures = [];
  }
});

it('shows no texture line for a surface without credited textures', async () => {
  scene.kind = 'SURFACE';
  try {
    const el = await mount();
    expect(el.querySelector('[data-testid="product-texture-line"]')).toBeNull();
  } finally {
    scene.kind = 'OBJECT';
  }
});

it('MOD-4: a modular product shows the series block and a Yapılandır button that opens the configurator with ?from', async () => {
  scene.inquiry = true;
  scene.modular = { systemId: 's1', slug: 'bagley', name: 'Bagley' };
  try {
    const el = await mount();
    const block = el.querySelector('[data-testid="product-modular-block"]')!;
    expect(block.textContent).toContain('catalog.modularPart');
    expect(block.textContent).toContain('Bagley');
    expect(el.querySelector('[data-testid="product-configure-bar"]')).not.toBeNull();
    // "Odaya yerleştir" stays.
    expect(el.textContent).toContain('catalog.placeInRoom');
    await act(async () =>
      el.querySelector<HTMLElement>('[data-testid="product-configure"]')!.click(),
    );
    expect(lastRouter!.state.location.pathname).toBe('/configure/bagley');
    expect(lastRouter!.state.location.search).toBe('?from=p1');
  } finally {
    scene.modular = null;
  }
});

it('MOD-4: the phone bar button also opens the configurator', async () => {
  scene.modular = { systemId: 's1', slug: 'bagley', name: 'Bagley' };
  try {
    const el = await mount();
    await act(async () =>
      el.querySelector<HTMLElement>('[data-testid="product-configure-bar"]')!.click(),
    );
    expect(lastRouter!.state.location.pathname + lastRouter!.state.location.search).toBe(
      '/configure/bagley?from=p1',
    );
  } finally {
    scene.modular = null;
  }
});

it('MOD-4: a product without a modular system shows no block', async () => {
  const el = await mount();
  expect(el.querySelector('[data-testid="product-modular-block"]')).toBeNull();
  expect(el.querySelector('[data-testid="product-configure-bar"]')).toBeNull();
  expect(el.textContent).not.toContain('catalog.configure');
});

it('steps the main photo with the arrows and a horizontal touchpad swipe, wrapping around', async () => {
  scene.kind = 'SURFACE';
  try {
    const el = await mount();
    const current = () => el.querySelector('[aria-current="true"]')?.getAttribute('aria-label');
    const mainPhoto = () =>
      el.querySelector<HTMLImageElement>('button[aria-label="catalog.openMedia"] img');
    expect(current()).toBe('1 / 2');
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[data-testid="product-photo-next"]')!.click(),
    );
    expect(current()).toBe('2 / 2');
    expect(mainPhoto()?.getAttribute('src')).toBe('https://cdn.test/parke-variant-512.webp');
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[data-testid="product-photo-next"]')!.click(),
    );
    expect(current()).toBe('1 / 2');
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[data-testid="product-photo-prev"]')!.click(),
    );
    expect(current()).toBe('2 / 2');

    const gallery = el.querySelector('[data-testid="product-photo-next"]')!.parentElement!;
    const wheel = (deltaX: number, deltaY = 0) => {
      const event = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true });
      gallery.dispatchEvent(event);
      return event;
    };
    vi.useFakeTimers();
    try {
      // One swipe is one step, however many wheel events (and momentum) it brings.
      let first: WheelEvent | undefined;
      act(() => {
        first = wheel(30);
        wheel(30);
        wheel(60);
      });
      expect(first?.defaultPrevented).toBe(true);
      expect(current()).toBe('1 / 2');
      // Vertical movement scrolls the page and never steps.
      act(() => vi.advanceTimersByTime(300));
      expect(wheel(5, 80).defaultPrevented).toBe(false);
      expect(current()).toBe('1 / 2');
      act(() => {
        wheel(-50);
      });
      expect(current()).toBe('2 / 2');
    } finally {
      vi.useRealTimers();
    }
  } finally {
    scene.kind = 'OBJECT';
  }
});

// The slim header repeats the primary action while hidden; these count the page's own buttons.
const askButtons = (el: HTMLElement) =>
  [...el.querySelectorAll('button')].filter((b) => !b.closest('[inert]') && b.textContent === 'catalog.askVendor');
const vendorSiteLinks = (el: HTMLElement) =>
  [...el.querySelectorAll('a')].filter((a) => a.textContent?.includes('catalog.vendorSite'));

it('S5: a display product shows the badge (not "Tahmini") and no ask-vendor button or vendor-site link', async () => {
  scene.inquiry = true;
  scene.kind = 'SURFACE'; // priceIndicative is true for a surface in this fixture
  scene.displayOnly = true;
  scene.externalUrl = 'https://vendor.example/item';
  try {
    const el = await mount();
    const price = el.querySelector('[data-testid="product-price"]')!;
    expect(price.querySelector('[data-testid="display-only"]')?.textContent).toContain('catalog.displayOnly');
    expect(price.querySelector('[data-testid="price-indicative"]')).toBeNull();
    expect(el.textContent).not.toContain('catalog.indicativeHint');
    // Neither the desktop button nor the phone sticky-bar button.
    expect(askButtons(el)).toHaveLength(0);
    expect(vendorSiteLinks(el)).toHaveLength(0);
    // Credits (the licence attribution) stay.
    expect(el.querySelector('[data-testid="product-credits"]')).not.toBeNull();
  } finally {
    scene.kind = 'OBJECT';
  }
});

it('S5: a display object keeps "place in room"', async () => {
  scene.inquiry = true;
  scene.displayOnly = true;
  const el = await mount();
  expect(el.textContent).toContain('catalog.placeInRoom');
  expect(askButtons(el)).toHaveLength(0);
});

it('S5: an ordinary product is unchanged: both ask buttons, the vendor-site link and no display-only badge', async () => {
  scene.inquiry = true;
  scene.externalUrl = 'https://vendor.example/item';
  const el = await mount();
  expect(el.querySelector('[data-testid="display-only"]')).toBeNull();
  expect(askButtons(el)).toHaveLength(2);
  expect(vendorSiteLinks(el)).toHaveLength(1);
});

it.each(['OBJECT', 'SURFACE'] as const)('PRO-V1-25: offers "Numune iste" only when the store sends samples of it (%s)', async (kind) => {
  scene.kind = kind;
  const without = await mount();
  expect(without.querySelector('[data-testid="sample-button"]')).toBeNull();
  scene.offersSamples = true;
  const el = await mount();
  expect(el.querySelector('[data-testid="sample-button"]')!.textContent).toBe('p1/-/false');
  // Phones: in the page, not in the sticky bar with its two buttons.
  expect(el.querySelector('[data-mobile-action-bar] [data-testid="sample-button"]')).toBeNull();
  scene.kind = 'OBJECT';
});

const rating = (el: HTMLElement) => el.querySelector<HTMLAnchorElement>('[data-testid="product-rating"]');

it('shows the localized average and count by the title, and pressing it moves focus to the reviews', async () => {
  scene.averageScore = 4.6;
  scene.reviewCount = 12;
  const el = await mount();
  const link = rating(el)!;
  expect(link.getAttribute('href')).toBe('#reviews-product');
  expect(link.textContent).toContain('4,6');
  expect(link.getAttribute('aria-label')).toBe('reviews.ratingLabel {"score":"4,6","count":12}');
  const heading = el.querySelector<HTMLElement>('#reviews-product')!;
  const scrollIntoView = vi.fn();
  heading.scrollIntoView = scrollIntoView;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
  await act(async () => link.click());
  expect(document.activeElement).toBe(heading);
  expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
});

it('without reviews offers a quiet link (never 0.0) to someone who can write one', async () => {
  const el = await mount();
  expect(rating(el)!.textContent).toBe('reviews.ratingNone');
  expect(rating(el)!.getAttribute('aria-label')).toBeNull();
});

it('arrives on the reviews from a /p/:slug#reviews-product link', async () => {
  const el = await mount('/p/clock#reviews-product');
  expect(document.activeElement).toBe(el.querySelector('#reviews-product'));
});

it('shows Home > category > subcategory > product as a breadcrumb with catalogue addresses', async () => {
  const el = await mount();
  const nav = el.querySelector('nav[aria-label="catalog.breadcrumb"]')!;
  expect([...nav.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
    ['catalog.home', '/'],
    ['Oturma', '/search?category=oturma'],
    ['Kanepe', '/search?category=kanepe'],
  ]);
  expect(nav.querySelector('ol [aria-current="page"]')?.textContent).toBe('Clock');
});

it('shows the slim header only once the title has left the viewport, and keeps it unreachable before', async () => {
  let report: (isIntersecting: boolean) => void = () => {};
  const watched: Element[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe(element: Element) {
        watched.push(element);
      }
      disconnect() {}
    },
  );
  scene.asset = { glbUrl: null };
  const el = await mount();
  const header = el.querySelector<HTMLElement>('[data-testid="product-mini-header"]')!;
  expect(watched.some((w) => w.querySelector('h1'))).toBe(true);
  expect(header.hasAttribute('inert')).toBe(true);
  expect(header.getAttribute('aria-hidden')).toBe('true');
  expect(header.className).toContain('invisible');
  const focused = document.activeElement;
  await act(async () => report(false));
  expect(header.hasAttribute('inert')).toBe(false);
  expect(header.getAttribute('aria-hidden')).toBe('false');
  expect(header.textContent).toContain('Clock');
  expect(header.querySelector('[data-testid="product-mini-action"]')!.textContent).toBe('catalog.placeInRoom');
  expect(document.activeElement).toBe(focused);
  await act(async () => report(true));
  expect(header.hasAttribute('inert')).toBe(true);
});
