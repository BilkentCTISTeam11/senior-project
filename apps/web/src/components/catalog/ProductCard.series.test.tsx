// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { formatPrice, type ProductCard, type ProductModularSeries } from '../../catalog/catalog.api';
import { cardFamily } from '../../catalog/family.fixtures';
import { testI18n } from '../../test-i18n';
import { ProductCardView } from './ProductCard';

/** MOD-8: the catalogue series card of a modular system. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./FavoriteButton', () => ({ FavoriteIconButton: () => <span data-testid="favorite-button" /> }));

const finish = (key: string, labelTr: string, labelEn: string, colourHex: string | null = '#aabbcc') => ({ key, labelTr, labelEn, colourHex });
const series = (over: Partial<ProductModularSeries> = {}): ProductModularSeries => ({
  moduleCount: 5,
  finishes: [finish('dove', 'Güvercin', 'Dove'), finish('ink', 'Mürekkep', 'Ink'), finish('linen', 'Keten', 'Linen', null)],
  finishCount: 3,
  priceMin: 12500,
  currency: 'TRY',
  ...over,
});

const card = (over: Partial<ProductCard> = {}): ProductCard => ({
  displayOnly: false,
  id: 'elvas-chair',
  slug: 'elvas-koltuk-gri',
  name: 'Elvas tekli modül',
  price: 14900,
  currency: 'TRY',
  width: 0.9,
  depth: 0.95,
  height: 0.8,
  anchorType: 'FLOOR',
  thumbnailUrl: null,
  images: [{ url: '/elvas.jpg', width: null, height: null }],
  has3d: true,
  mountable: false,
  carriesItems: false,
  isBundle: false,
  bundleItemCount: 0,
  averageScore: 0,
  reviewCount: 0,
  vendor: { id: 'v', slug: 'v', companyName: 'Lâl' },
  category: { id: 'c', slug: 'modular-kanepe', name: 'Modüler kanepe' },
  family: null,
  modular: { systemId: 'sys', slug: 'elvas', name: 'Elvas', series: series() },
  ...over,
});

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(product: ProductCard, lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  const router = createMemoryRouter([{ path: '*', element: <ProductCardView product={product} /> }], { initialEntries: ['/'] });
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

const text = (el: HTMLElement, testId: string) => el.querySelector(`[data-testid="${testId}"]`)?.textContent;

it('titles the card with the system, lists vendor · Modüler seri · modules, and the lowest module price', async () => {
  const el = await mount(card());
  expect(text(el, 'card-title')).toBe('Elvas');
  expect(el.textContent).not.toContain('Elvas tekli modül');
  expect(text(el, 'card-subtitle')).toBe('Lâl · Modüler seri · 5 modül');
  expect(text(el, 'card-price')).toBe(`Modüller ${formatPrice(12500, 'TRY')}'den`);
  expect(el.querySelector('img')!.getAttribute('alt')).toBe('Elvas');
  expect(el.querySelector('[data-testid="card-modular-badge"]')).not.toBeNull();
});

it('opens the configurator on a card tap and in a colour on a dot, with an accessible label', async () => {
  const el = await mount(card());
  expect(el.querySelector('[data-testid="card-link"]')!.getAttribute('href')).toBe('/configure/elvas');
  const dots = [...el.querySelectorAll<HTMLAnchorElement>('[data-testid="card-series-swatches"] a')];
  expect(dots.map((a) => a.getAttribute('href'))).toEqual([
    '/configure/elvas?finish=dove',
    '/configure/elvas?finish=ink',
    '/configure/elvas?finish=linen',
  ]);
  expect(dots[0]!.getAttribute('aria-label')).toBe('Elvas, Güvercin renginde yapılandır');
  expect(dots[0]!.querySelector('span')!.style.background).not.toBe('');
  // A finish without a colour is a text chip with its label.
  expect(dots[2]!.textContent).toBe('Keten');
  expect(el.querySelector('[data-testid="card-series-swatches"]')!.getAttribute('aria-label')).toBe('Renkler');
});

it('labels the colours in English with the English finish label', async () => {
  const el = await mount(card(), 'en');
  expect(text(el, 'card-subtitle')).toBe('Lâl · Modular series · 5 modules');
  expect(text(el, 'card-price')).toBe(`Modules from ${formatPrice(12500, 'TRY')}`);
  const dot = el.querySelector<HTMLAnchorElement>('[data-testid="card-series-finish-ink"]')!;
  expect(dot.getAttribute('aria-label')).toBe('Configure Elvas in Ink');
});

it('shows at most six dots and "+N" for the rest', async () => {
  const finishes = Array.from({ length: 6 }, (_, i) => finish(`f${i}`, `Renk ${i}`, `Colour ${i}`));
  const el = await mount(card({ modular: { systemId: 'sys', slug: 'elvas', name: 'Elvas', series: series({ finishes, finishCount: 9 }) } }));
  expect(el.querySelectorAll('[data-testid="card-series-swatches"] a')).toHaveLength(6);
  const more = el.querySelector<HTMLElement>('[data-testid="card-series-swatches"] li:last-child')!;
  expect(more.querySelector('[aria-hidden="true"]')!.textContent).toBe('+3');
  expect(more.querySelector('.sr-only')!.textContent).toBe('3 renk daha');
});

it('shows no family swatches on a series card, even when the representative has a family', async () => {
  const el = await mount(card({ family: cardFamily() }));
  expect(el.querySelector('[data-testid="card-swatches"]')).toBeNull();
  expect(el.querySelector('[data-testid="card-series-swatches"]')).not.toBeNull();
});

it('hides the favourite button on a series card (a favourite would save one module), keeps it on a module card', async () => {
  expect((await mount(card())).querySelector('[data-testid="favorite-button"]')).toBeNull();
  const single = await mount(card({ modular: { systemId: 'sys', slug: 'elvas', name: 'Elvas', series: null } }));
  expect(single.querySelector('[data-testid="favorite-button"]')).not.toBeNull();
});

it('a modular card without a series block stays a product card', async () => {
  const el = await mount(card({ modular: { systemId: 'sys', slug: 'elvas', name: 'Elvas', series: null } }));
  expect(text(el, 'card-title')).toBe('Elvas tekli modül');
  expect(el.querySelector('[data-testid="card-link"]')!.getAttribute('href')).toBe('/p/elvas-koltuk-gri');
  expect(el.querySelector('[data-testid="card-series-swatches"]')).toBeNull();
  expect(el.querySelector('[data-testid="card-modular-badge"]')).not.toBeNull();
});
