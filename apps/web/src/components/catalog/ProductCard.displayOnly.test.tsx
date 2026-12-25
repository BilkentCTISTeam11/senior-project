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

it('OC-43: a set card shows its own price first, then the struck parts total with its label, then the saving', async () => {
  const offer = { partsTotal: 113640, saving: 9150, savingPercent: 8 };
  const el = await mount(card({ isBundle: true, bundleItemCount: 11, price: 104490, setOffer: offer }));
  const price = el.querySelector('[data-testid="card-price"]')!;
  const block = el.querySelector('[data-testid="set-offer"]')!;
  expect(price.textContent).toBe('₺104.490');
  expect(price.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...block.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Parçalar tek tek: ₺113.640', 'Takım olarak ₺9.150 daha uygun (%8)']);
  expect([...el.querySelectorAll('.line-through')].map((s) => s.textContent)).toEqual(['₺113.640']);
  const en = await mount(card({ isBundle: true, setOffer: offer }), 'en');
  expect(en.querySelector('[data-testid="set-offer"]')?.textContent).toBe('Pieces bought singly: ₺113.640₺9.150 less as a set (8%)');
});

it.each([
  [999.6, 1000, 0.4, null, ['₺999,60', 'Parçalar tek tek: ₺1.000,00', 'Takım olarak ₺0,40 daha uygun']],
  [100.5, 200.4, 99.9, 49, ['₺100,50', 'Parçalar tek tek: ₺200,40', 'Takım olarak ₺99,90 daha uygun (%49)']],
  [100.5, 200.5, 100, 49, ['₺100,50', 'Parçalar tek tek: ₺200,50', 'Takım olarak ₺100,00 daha uygun (%49)']],
] as const)('OC-43: with kuruş in one amount all three show it (%s of %s)', async (price, partsTotal, saving, savingPercent, texts) => {
  const el = await mount(card({ isBundle: true, price, setOffer: { partsTotal, saving, savingPercent } }));
  expect([...el.querySelectorAll('[data-testid="card-price"], [data-testid="set-offer"] p')].map((p) => p.textContent)).toEqual(texts);
});

it('OC-43: a card without an offer, or from an older API, says nothing about a saving', async () => {
  for (const over of [{ setOffer: null }, {}])
    expect((await mount(card({ isBundle: true, ...over }))).querySelector('[data-testid="set-offer"]')).toBeNull();
});

it('shows no mounting wording on a catalogue card (the editor keeps its own badges)', async () => {
  const el = await mount(card({ anchorType: 'SURFACE', mountable: true }));
  expect(el.textContent).toContain('Sandalye');
  expect(el.textContent).not.toMatch(/Duvara monte|Yüzey üstü|catalog\.(mountable|surface)Badge/);
});
