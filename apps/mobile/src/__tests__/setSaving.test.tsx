import type { ProductCard as Product, ProductDetail } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, within } from '@testing-library/react-native';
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
import { setContents } from '../catalog/SetContents';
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
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
type Offer = Product['setOffer'];
type Over = { setOffer?: Offer; price?: number } & Partial<Pick<ProductDetail, 'isBundle' | 'bundleItemCount' | 'bundleMembers'>>;
const piece = (id: string, name: string) => ({ offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: { id, slug: `${id}-slug`, name, width: 0.4, depth: 0.2, height: 0.4, price: 1, thumbnailUrl: null } });
const latte = { partsTotal: 113640, saving: 9150, savingPercent: 8 };
const base = { kind: 'OBJECT', id: 's', slug: 'latte', name: 'Latte', price: 104490, currency: 'TRY', images: [], thumbnailUrl: null, has3d: false, family: null, modular: null };

const card = (over: { setOffer?: Offer; price?: number }) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })}>
  <ProductCard product={{ ...base, vendor: { id: 'v', slug: 'v', companyName: 'V' }, ...over } as unknown as Product} />
</QueryClientProvider>);
const detail = (over: Over) => ({
  ...base, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', resolvedRecessDepth: 0, currentValidatedAsset: null, surface: null, asset: null, variants: [], materials: [], colours: [],
  styleTags: [], otherFromVendor: [], externalUrl: null, description: '', vendor: { id: 'v', slug: 'v', companyName: 'V', locations: [], averageRating: 0, ratingCount: 0 },
  category: { id: 'c', slug: 'kanepe', name: 'Kanepe', parent: null }, ...over,
}) as unknown as ProductDetail;
const page = (over: Over, Page = ProductScreen) => {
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

describe('OC-43 3b: the pieces of a set on the product page', () => {
  const members = [piece('module', 'Orta modül'), piece('cushion', 'Kırlent'), piece('arm', 'Kollu modül'), piece('cushion', 'Kırlent')];

  it('lists equal pieces once with their number, in the order of the set, and a tap opens the piece', async () => {
    await setLanguage('tr');
    const screen = await page({ setOffer: latte, isBundle: true, bundleItemCount: 4, bundleMembers: members });
    const list = within(screen.getByTestId('set-contents'));
    expect(list.getByText('Bu takımda 4 parça var')).toBeTruthy();
    expect(list.getAllByRole('button').map((row) => row.props.accessibilityLabel)).toEqual(['Orta modül, 40 × 20 × 40 cm', '2 × Kırlent, 40 × 20 × 40 cm', 'Kollu modül, 40 × 20 × 40 cm']);
    expect(list.getByText('2 × Kırlent')).toBeTruthy();
    expect(list.queryByTestId('set-hidden-pieces')).toBeNull();
    await fireEvent.press(list.getByTestId('set-piece-cushion-slug'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'cushion-slug' } });
  });

  it.each([
    ['tr', 6, 'Bu takımda 6 parça var', '2 parça şu anda yayında değil.'],
    ['en', 5, 'This set includes 5 pieces', '1 piece is not published at the moment.'],
  ] as const)('counts the pieces that are not public without describing them (%s)', async (lng, bundleItemCount, all, hidden) => {
    await setLanguage(lng);
    const screen = await page({ isBundle: true, bundleItemCount, bundleMembers: members });
    expect(screen.getByText(all)).toBeTruthy();
    expect(screen.getByTestId('set-hidden-pieces')).toHaveTextContent(hidden);
    expect(within(screen.getByTestId('set-contents')).getAllByRole('button')).toHaveLength(3);
  });

  it('counts the listed pieces when the API does not send the number yet', async () => {
    await setLanguage('tr');
    const screen = await page({ isBundle: true, bundleItemCount: undefined, bundleMembers: members });
    expect(screen.getByText('Bu takımda 4 parça var')).toBeTruthy();
    expect(screen.queryByTestId('set-hidden-pieces')).toBeNull();
  });

  it('shows no list for a product that is not a set', async () => {
    const screen = await page({ isBundle: false, bundleItemCount: 0, bundleMembers: [] });
    expect(screen.queryByTestId('set-contents')).toBeNull();
    expect(setContents([])).toEqual([]);
  });
});

it('uses the same sentences as the web', () => {
  for (const key of ['bundleContents', 'bundleHidden_one', 'bundleHidden_other'] as const) expect([tr.catalog[key], en.catalog[key]]).toEqual([webTr.catalog[key], webEn.catalog[key]]);
  expect(tr.catalog.set).toEqual(webTr.catalog.set);
  expect(en.catalog.set).toEqual(webEn.catalog.set);
});
