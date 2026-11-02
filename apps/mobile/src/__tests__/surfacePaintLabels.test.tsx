import type { ProductCard as Product } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import type * as ReactNative from 'react-native';
import { listingQuery, priceUnitSuffix } from '../catalog/catalog';
import { detailPriceUnit } from '../catalog/detail';
import { ProductCard } from '../catalog/ProductCard';
import { useSession } from '../auth/session';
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

describe('CV2-16b1a default catalogue listing', () => {
  it('asks for objects only without a category and without search text', () => {
    expect(listingQuery({}, 1)).toEqual({ kind: 'OBJECT', page: 1, pageSize: 24 });
    expect(listingQuery({ q: '  ', sort: 'newest' }, 2)).toMatchObject({ kind: 'OBJECT', page: 2 });
  });
  it('leaves category and search listings with both kinds', () => {
    expect(listingQuery({ category: 'boya' }, 1)).not.toHaveProperty('kind');
    expect(listingQuery({ q: 'boya' }, 1)).not.toHaveProperty('kind');
  });
});
