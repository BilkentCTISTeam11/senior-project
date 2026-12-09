// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { type ProductCard } from '../../catalog/catalog.api';
import { cardFamily, FAMILY_MEMBERS } from '../../catalog/family.fixtures';
import { testI18n } from '../../test-i18n';
import { ProductCardView } from './ProductCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./FavoriteButton', () => ({ FavoriteIconButton: () => null }));

const card = (over: Partial<ProductCard> = {}): ProductCard => ({
  displayOnly: false,
  id: 'm-gri',
  slug: 'sofa-gri',
  name: 'Mercan kanepe',
  price: 58900,
  currency: 'TRY',
  width: 1.68,
  depth: 0.88,
  height: 0.84,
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
  vendor: { id: 'v', slug: 'v', companyName: 'Lâl' },
  category: { id: 'c', slug: 'kanepe', name: 'Kanepe' },
  family: cardFamily(),
  modular: null,
  ...over,
});

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(product: ProductCard, lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  const router = createMemoryRouter(
    [{ path: '*', element: <ProductCardView product={product} /> }],
    {
      initialEntries: ['/'],
    },
  );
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

it('shows one card with the family swatches, each linking to its own member, and "₺min\'den"', async () => {
  const el = await mount(card());
  const swatches = Array.from(
    el.querySelectorAll<HTMLAnchorElement>('[data-testid="card-swatches"] a'),
  );
  expect(swatches.map((a) => a.getAttribute('href'))).toEqual(
    FAMILY_MEMBERS.map((m) => `/p/${m.slug}`),
  );
  // the card's own product is the current one
  expect(swatches[0]!.getAttribute('aria-current')).toBe('true');
  expect(swatches[1]!.getAttribute('aria-current')).toBeNull();
  // the card link itself keeps opening the card's product
  expect(el.querySelector<HTMLAnchorElement>('a.contents')!.getAttribute('href')).toBe(
    '/p/sofa-gri',
  );
  // price range
  expect(el.querySelector('a.contents')!.textContent).toContain("₺58.900'den");
});

it('renders the chip kinds the API names: colour dot, text pill, photo thumbnail', async () => {
  const el = await mount(card());
  const get = (slug: string) =>
    el.querySelector<HTMLElement>(`[data-testid="card-swatch-${slug}"]`)!;
  expect((get('sofa-gri').firstElementChild as HTMLElement).style.background).not.toBe('');
  expect(get('sofa-deri').textContent).toBe('Deri');
  expect(get('sofa-foto').querySelector('img')?.getAttribute('src')).toBe(
    'https://img.test/sofa-foto.jpg',
  );
  // 44 px hit area around a 24 px visual
  expect(get('sofa-gri').className).toContain('h-11');
  expect(get('sofa-gri').firstElementChild!.className).toContain('size-6');
});

it('shows +N for members beyond the swatches and keeps the swatch row out of the card link', async () => {
  const el = await mount(card({ family: cardFamily({ memberCount: 9 }) }));
  expect(el.querySelector('[data-testid="card-swatches"]')!.textContent).toContain('+4');
  expect(el.querySelector('a.contents')!.querySelector('[data-testid="card-swatches"]')).toBeNull();
});

it('dims a swatch that does not match the current filters and makes it non-actionable', async () => {
  const swatches = cardFamily().swatches.map((s) =>
    s.slug === 'sofa-bej' ? { ...s, matches: false } : s,
  );
  const el = await mount(card({ family: cardFamily({ swatches }) }));
  expect(el.querySelector('[data-testid="card-swatch-sofa-bej"]')).toBeNull();
  const dimmed = el.querySelector<HTMLElement>('[data-matches="false"]')!;
  expect(dimmed.tagName).toBe('SPAN');
  expect(dimmed.getAttribute('aria-label')).toContain('Bej');
  expect(dimmed.className).toContain('opacity-35');
});

it('does not show a price range when all members cost the same, and nothing for a card without a family', async () => {
  const same = await mount(card({ family: cardFamily({ priceMin: 58900, priceMax: 58900 }) }));
  expect(same.querySelector('a.contents')!.textContent).toContain('₺58.900');
  expect(same.querySelector('a.contents')!.textContent).not.toContain("'den");
  const none = await mount(card({ family: null }));
  expect(none.querySelector('[data-testid="card-swatches"]')).toBeNull();
  const absent = await mount(card({ family: undefined }));
  expect(absent.querySelector('[data-testid="card-swatches"]')).toBeNull();
});

it('uses "from" in English and never offers a non-picker axis', async () => {
  const swatches = [
    ...cardFamily().swatches,
    {
      ...cardFamily().swatches[0]!,
      productId: 'mount',
      slug: 'sofa-mount',
      axis: 'MOUNT' as never,
    },
  ];
  const en = await mount(card({ family: cardFamily({ swatches }) }), 'en');
  expect(en.querySelector('a.contents')!.textContent).toContain('from ₺58.900');
  expect(en.querySelector('[data-testid="card-swatch-sofa-mount"]')).toBeNull();
});

it('says "1 more option" in the singular in English', async () => {
  const el = await mount(card({ family: cardFamily({ memberCount: 6 }) }), 'en');
  expect(
    el.querySelector('[data-testid="card-swatches"] li[aria-label]')!.getAttribute('aria-label'),
  ).toBe('1 more option');
  const many = await mount(card({ family: cardFamily({ memberCount: 8 }) }), 'en');
  expect(
    many.querySelector('[data-testid="card-swatches"] li[aria-label]')!.getAttribute('aria-label'),
  ).toBe('3 more options');
});

it('shows the litre unit and "Tahmini" on an importer-bound paint card (CV2-16b1a)', async () => {
  const paint = await mount(
    card({
      kind: 'SURFACE',
      family: null,
      price: 300,
      priceUnit: 'LITRE',
      priceIndicative: true,
      has3d: false,
    }),
  );
  const price = paint.querySelector('[data-testid="card-price"]');
  expect(price?.textContent).toContain('/L');
  expect(price?.querySelector('[data-testid="price-indicative"]')?.textContent).toContain(
    'Tahmini',
  );
  // WCAG AA text colour (warning-700, 7.11:1 on white), not the 3.64:1 warning-600 accent.
  expect(price?.querySelector('[data-testid="price-indicative"]')?.className).toContain(
    'text-warning-700',
  );
  const plain = await mount(card({ family: null, priceUnit: null, priceIndicative: false }));
  const plainPrice = plain.querySelector('[data-testid="card-price"]');
  expect(plainPrice?.textContent).not.toContain('/');
  expect(plainPrice?.querySelector('[data-testid="price-indicative"]')).toBeNull();
});

it('MOD-4: the shop card shows the Modüler badge only for a modular product', async () => {
  const modular = { systemId: 's1', slug: 'bagley', name: 'Bagley' };
  const on = await mount(card({ family: null, modular }));
  expect(on.querySelector('[data-testid="card-modular-badge"]')!.textContent).toContain('Modüler');
  const off = await mount(card({ family: null, modular: null }));
  expect(off.querySelector('[data-testid="card-modular-badge"]')).toBeNull();
});

it('CV2-04g S4: pickerScope EDITOR hides the swatches but keeps the family "from" price', async () => {
  const el = await mount(card({ family: cardFamily({ pickerScope: 'EDITOR' }) }));
  expect(el.querySelector('[data-testid="card-swatches"]')).toBeNull();
  expect(el.querySelector('[data-testid="card-price"]')!.textContent).toBe("₺58.900'den");
});

it('CV2-04g S4: pickerScope ALL, or none at all (older API), keeps the swatches', async () => {
  const all = await mount(card({ family: cardFamily({ pickerScope: 'ALL' }) }));
  expect(all.querySelector('[data-testid="card-swatches"]')).not.toBeNull();
  const none = await mount(card());
  expect(none.querySelector('[data-testid="card-swatches"]')).not.toBeNull();
});

it('steps through the card photos with the arrows, wrapping, without opening the product', async () => {
  const images = ['a', 'b', 'c'].map((n) => ({ url: `/${n}.jpg`, width: 1200, height: 900 }));
  const host = await mount(card({ images, family: null }));
  const photo = () => host.querySelector('img')!.getAttribute('src');
  const prev = host.querySelector<HTMLButtonElement>('[data-testid="card-photo-prev"]')!;
  const next = host.querySelector<HTMLButtonElement>('[data-testid="card-photo-next"]')!;
  expect(prev.getAttribute('aria-label')).toBe('Önceki');
  expect(next.getAttribute('aria-label')).toBe('Sonraki');
  expect(photo()).toBe('/a.jpg');
  const click = (button: HTMLButtonElement) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => button.dispatchEvent(event));
    return event;
  };
  expect(click(next).defaultPrevented).toBe(true);
  expect(photo()).toBe('/b.jpg');
  click(next);
  click(next);
  expect(photo()).toBe('/a.jpg');
  click(prev);
  expect(photo()).toBe('/c.jpg');
});

it('shows no arrows for a card with a single photo', async () => {
  const host = await mount(card({ images: [{ url: '/a.jpg', width: 1, height: 1 }], family: null }));
  expect(host.querySelector('[data-testid="card-photo-next"]')).toBeNull();
  expect(host.querySelector('[data-testid="card-photo-prev"]')).toBeNull();
});
