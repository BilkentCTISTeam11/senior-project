import type { ProductCard as Product } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import type * as ReactNative from 'react-native';
import { listingQuery, priceUnitSuffix } from '../catalog/catalog';
import { detailPriceUnit } from '../catalog/detail';
import { ProductCard } from '../catalog/ProductCard';
import { useSession } from '../auth/session';
import { colors } from '../theme';
import { setLanguage } from './helpers/familyFixtures';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  usePathname: () => '/',
}));
jest.mock('../api/client', () => ({
  client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() },
}));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Image: (props: ComponentProps<typeof View>) => <View {...props} /> };
});

const paint = {
  kind: 'SURFACE',
  id: 'p',
  slug: 'ic-cephe-boyasi-kirik-beyaz',
  name: 'İç Cephe Boyası – Kırık Beyaz',
  price: 300,
  currency: 'TRY',
  images: [],
  thumbnailUrl: null,
  has3d: false,
  vendor: { id: 'v', slug: 'renoda-studyo', companyName: 'Renoda Stüdyo' },
  family: null,
  priceUnit: 'LITRE',
  priceIndicative: true,
} as unknown as Product;
const show = (product: Product) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })}
    >
      <ProductCard product={product} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  useSession.setState({
    status: 'guest',
    principal: null,
    accessToken: null,
    accessExpiresAt: null,
  });
});

describe('CV2-16b1a price labels', () => {
  it('names the unit of a surface price', () => {
    expect(priceUnitSuffix('LITRE')).toBe('/L');
    expect(priceUnitSuffix('M2')).toBe('/m²');
    expect(priceUnitSuffix(null)).toBe('');
    expect(
      detailPriceUnit({ kind: 'SURFACE', surface: { priceUnit: 'LITRE' } } as Parameters<
        typeof detailPriceUnit
      >[0]),
    ).toBe('LITRE');
    expect(
      detailPriceUnit({ kind: 'OBJECT', surface: null } as Parameters<typeof detailPriceUnit>[0]),
    ).toBeNull();
  });

  it('shows "/L" and "Tahmini" on an importer-bound paint card, and neither on an ordinary object', async () => {
    await setLanguage('tr');
    const card = await show(paint);
    expect(card.getByTestId(`card-price-${paint.slug}`).props.children).toBe('300 ₺/L');
    expect(card.getByTestId(`price-indicative-${paint.slug}`).props.children).toBe('Tahmini');
    // WCAG AA: the darker warning text colour (7.11:1 on white), not the 3.64:1 warning accent.
    expect(card.getByTestId(`price-indicative-${paint.slug}`).props.style).toMatchObject({
      color: colors.warningText,
    });
    const object = {
      ...paint,
      kind: 'OBJECT',
      slug: 'sandalye',
      priceUnit: null,
      priceIndicative: false,
    } as unknown as Product;
    const plain = await show(object);
    expect(plain.getByTestId('card-price-sandalye').props.children).toBe('300 ₺');
    expect(plain.queryByTestId('price-indicative-sandalye')).toBeNull();
  });
});

describe('S5 display-only label', () => {
  it('shows "Gösterim ürünü · satışta değil" instead of "Tahmini" and reads it in the card label', async () => {
    await setLanguage('tr');
    const display = { ...paint, kind: 'OBJECT', slug: 'abo-sandalye', priceUnit: null, displayOnly: true } as unknown as Product;
    const card = await show(display);
    expect(card.getByTestId('display-only-abo-sandalye').props.children).toBe('Gösterim ürünü · satışta değil');
    expect(card.queryByTestId('price-indicative-abo-sandalye')).toBeNull();
    const labels = card.getAllByRole('button').map((b) => b.props.accessibilityLabel as string | undefined);
    expect(labels).toContain('İç Cephe Boyası – Kırık Beyaz, Renoda Stüdyo, 300 ₺, Gösterim ürünü · satışta değil');
    expect(labels.some((l) => l?.includes('Tahmini'))).toBe(false);
  });

  it('shows no display-only label on an ordinary card', async () => {
    await setLanguage('tr');
    const card = await show({ ...paint, displayOnly: false } as unknown as Product);
    expect(card.queryByTestId(`display-only-${paint.slug}`)).toBeNull();
    expect(card.getByTestId(`price-indicative-${paint.slug}`)).toBeTruthy();
  });
});

describe('CV2-16b1a default catalogue listing', () => {
  it('asks for objects only without a category and without search text', () => {
    expect(listingQuery({}, 1)).toEqual({ kind: 'OBJECT', page: 1, pageSize: 24 });
    expect(listingQuery({ q: '  ', sort: 'newest' }, 2)).toMatchObject({ kind: 'OBJECT', page: 2 });
  });
  it('leaves category and search listings with both kinds', () => {
    expect(listingQuery({ category: 'boya' }, 1)).not.toHaveProperty('kind');
    expect(listingQuery({ q: 'boya' }, 1)).not.toHaveProperty('kind');
  });
  it("leaves a vendor's listing with both kinds", () => {
    expect(listingQuery({ vendor: 'renoda-studyo' }, 1)).not.toHaveProperty('kind');
  });
  it("lets the caller's kind win", () => {
    expect(listingQuery({ kind: 'SURFACE' }, 1)).toMatchObject({ kind: 'SURFACE' });
    expect(listingQuery({ kind: 'OBJECT', category: 'boya' }, 1)).toMatchObject({ kind: 'OBJECT' });
    expect(listingQuery({ city: 'Ankara' }, 1)).toMatchObject({ city: 'Ankara' });
  });
});
