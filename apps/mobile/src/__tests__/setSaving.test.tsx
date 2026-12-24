import type { ProductCard as Product, ProductDetail } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import webEn from '../../../web/src/i18n/locales/en.json';
import webTr from '../../../web/src/i18n/locales/tr.json';
import ProductScreen from '../app/product/[slug]';
import MediaViewer from '../app/product/[slug]/media';
import { ProductCard } from '../catalog/ProductCard';
import { offerPriceFormat } from '../catalog/catalog';
import { cardFromDetail } from '../catalog/searchState';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { setLanguage } from './helpers/familyFixtures';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }, usePathname: () => '/', useLocalSearchParams: () => ({ slug: 'latte' }) }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() } }));
jest.mock('../catalog/queries', () => ({ useProduct: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: () => ({ data: [] }), useToggleFavorite: () => ({ mutate: jest.fn() }) }));
jest.mock('../catalog/CreditLines', () => ({ ProductCreditsSection: () => null }));
jest.mock('../catalog/searchState', () => ({ ...jest.requireActual('../catalog/searchState'), recordRecentlyViewed: jest.fn() }));
jest.mock('react-native-gesture-handler', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Gesture: {}, GestureDetector: (props: ComponentProps<typeof View>) => <View {...props} /> };
});
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { __esModule: true, default: { View }, useSharedValue: (value: number) => ({ value }), useAnimatedStyle: () => ({}) };
});
jest.mock('../product/ProductViewer', () => ({ ProductViewer: () => null }));

const { useProduct } = jest.requireMock('../catalog/queries') as { useProduct: jest.Mock };
type Offer = Product['setOffer'];
const latte = { partsTotal: 113640, saving: 9150, savingPercent: 8 };
const base = { kind: 'OBJECT', id: 's', slug: 'latte', name: 'Latte', price: 104490, currency: 'TRY', images: [], thumbnailUrl: null, has3d: false, family: null, modular: null };

const card = (over: { setOffer?: Offer; price?: number }) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })}>
  <ProductCard product={{ ...base, vendor: { id: 'v', slug: 'v', companyName: 'V' }, ...over } as unknown as Product} />
</QueryClientProvider>);
const detail = (over: { setOffer?: Offer; price?: number }) => ({
  ...base, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', resolvedRecessDepth: 0, currentValidatedAsset: null, surface: null, asset: null, variants: [], materials: [], colours: [],
  styleTags: [], otherFromVendor: [], externalUrl: null, description: '', vendor: { id: 'v', slug: 'v', companyName: 'V', locations: [], averageRating: 0, ratingCount: 0 },
  category: { id: 'c', slug: 'kanepe', name: 'Kanepe', parent: null }, ...over,
}) as unknown as ProductDetail;
const page = (over: { setOffer?: Offer; price?: number }, Page = ProductScreen) => {
  useProduct.mockReturnValue({ data: detail(over) });
  return render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><Page /></SafeAreaProvider>);
};

describe.each([['card', card, 'card-price-latte'], ['product page', page, 'product-price']] as const)('OC-43 saving of a set on the %s', (_name, show, priceId) => {
  it.each([
    ['tr', latte, '104.490 ₺', 'Parçalar tek tek: 113.640 ₺', '113.640 ₺', 'Takım olarak 9.150 ₺ daha uygun (%8)'],
    ['tr', { ...latte, savingPercent: null }, '104.490 ₺', 'Parçalar tek tek: 113.640 ₺', '113.640 ₺', 'Takım olarak 9.150 ₺ daha uygun'],
    ['en', latte, '₺104,490', 'Pieces bought singly: ₺113,640', '₺113,640', '₺9,150 less as a set (8%)'],
  ] as const)('says what it saves and strikes only the amount (%s, %o)', async (lng, setOffer, price, parts, struck, saving) => {
    await setLanguage(lng);
    const screen = await show({ setOffer });
    expect(screen.getByTestId(priceId)).toHaveTextContent(price);
    expect(StyleSheet.flatten(screen.getByTestId(priceId).props.style).textDecorationLine).toBeUndefined();
    expect(screen.getByTestId('set-parts-total')).toHaveTextContent(parts);
    expect(StyleSheet.flatten(screen.getByTestId('set-parts-total').props.style).textDecorationLine).toBeUndefined();
    expect(screen.getByTestId('set-struck')).toHaveTextContent(struck);
    expect(StyleSheet.flatten(screen.getByTestId('set-struck').props.style).textDecorationLine).toBe('line-through');
    expect(screen.getByTestId('set-saving')).toHaveTextContent(saving);
  });

  it('shows kuruş on all three amounts when one has it', async () => {
    await setLanguage('tr');
    const screen = await show({ price: 999.6, setOffer: { partsTotal: 1000, saving: 0.4, savingPercent: null } });
    expect(screen.getByTestId(priceId)).toHaveTextContent('999,60 ₺');
    expect(screen.getByTestId('set-parts-total')).toHaveTextContent('Parçalar tek tek: 1.000,00 ₺');
    expect(screen.getByTestId('set-saving')).toHaveTextContent('Takım olarak 0,40 ₺ daha uygun');
  });

  it.each([[null], [undefined]])('shows nothing without a saving (%s)', async (setOffer) => {
    await setLanguage('tr');
    const screen = await show({ setOffer });
    expect(screen.getByTestId(priceId)).toHaveTextContent('104.490 ₺');
    expect(screen.queryByTestId('set-offer')).toBeNull();
  });
});

it('reads the saving with the card, whose label replaces its content for a screen reader', async () => {
  await setLanguage('tr');
  expect((await card({ setOffer: latte })).getAllByLabelText('Latte, V, 104.490 ₺, Parçalar tek tek: 113.640 ₺, Takım olarak 9.150 ₺ daha uygun (%8)').length).toBeGreaterThan(0);
  expect((await card({ setOffer: null })).getAllByLabelText('Latte, V, 104.490 ₺').length).toBeGreaterThan(0);
});

it('shows the same price in the full-screen photo view', async () => {
  await setLanguage('tr');
  const screen = await page({ price: 999.6, setOffer: { partsTotal: 1000, saving: 0.4, savingPercent: null } }, MediaViewer);
  expect(screen.getByTestId('media-price')).toHaveTextContent('999,60 ₺');
});

it('does not keep a saving in the card stored on the device', () => {
  expect(cardFromDetail(detail({ setOffer: latte }))).toMatchObject({ id: 's', price: 104490, setOffer: null });
});

it('formats the three amounts alike, and a sum such as 0.1 + 0.2 keeps its kuruş', () => {
  const format = (price: number, partsTotal: number, saving: number) => {
    const f = offerPriceFormat({ price, currency: 'TRY', setOffer: { partsTotal, saving, savingPercent: null } }, 'en');
    return [price, partsTotal, saving].map(f);
  };
  expect(format(100.5, 200.4, 99.9)).toEqual(['₺100.50', '₺200.40', '₺99.90']);
  expect(format(0.2, 0.1 + 0.2, 0.1)).toEqual(['₺0.20', '₺0.30', '₺0.10']);
  expect(format(100, 150, 50)).toEqual(['₺100', '₺150', '₺50']);
});

it('uses the same sentences as the web', () => {
  expect(tr.catalog.set).toEqual(webTr.catalog.set);
  expect(en.catalog.set).toEqual(webEn.catalog.set);
});
