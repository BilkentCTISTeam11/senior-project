import type { ProductDetail } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, within } from '@testing-library/react-native';
import type { ComponentProps, ReactNode } from 'react';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import MediaViewer from '../app/product/[slug]/media';
import ProductScreen from '../app/product/[slug]';
import { FAMILY, FAMILY_MEMBERS, member, setLanguage } from './helpers/familyFixtures';

jest.mock('expo-router', () => ({
  useLocalSearchParams: jest.fn(),
  router: { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));
jest.mock('../api/client', () => ({ client: {} }));
jest.mock('../catalog/queries', () => ({ useProduct: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: () => ({ data: [] }), useToggleFavorite: () => ({ mutate: jest.fn() }) }));
jest.mock('../catalog/CreditLines', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { ProductCreditsSection: () => <View testID="credits-slot" /> };
});
jest.mock('../catalog/searchState', () => ({ ...jest.requireActual('../catalog/searchState'), recordRecentlyViewed: jest.fn() }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Image: (props: ComponentProps<typeof View>) => <View {...props} /> };
});
jest.mock('react-native-gesture-handler', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Gesture: { Pinch: () => { const g = { onStart: () => g, onUpdate: () => g, onEnd: () => g }; return g; } }, GestureDetector: (props: ComponentProps<typeof View>) => <View {...props} /> };
});
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { __esModule: true, default: { View }, useSharedValue: (value: number) => ({ value }), useAnimatedStyle: () => ({}) };
});
jest.mock('../product/ProductViewer', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { ProductViewer: () => <View testID="mock-product-viewer" /> };
});

const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock; replace: jest.Mock } };
const { useProduct } = jest.requireMock('../catalog/queries') as { useProduct: jest.Mock };
const { recordRecentlyViewed } = jest.requireMock('../catalog/searchState') as { recordRecentlyViewed: jest.Mock };

const detail = (over: Partial<ProductDetail> = {}): ProductDetail => ({
  kind: 'OBJECT', surface: null, opening: null, id: 'm-gri', slug: 'sofa-gri', name: 'Mercan kanepe', price: 58900, currency: 'TRY',
  width: 1.68, height: 0.84, depth: 0.88, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], mountable: false, carriesItems: false, acceptsRecessed: false,
  resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null, currentValidatedAsset: null, fixtureType: 'NONE', averageScore: 0, reviewCount: 0,
  category: { id: 'cat', slug: 'kanepe', name: 'Kanepe', parent: null },
  images: [{ id: 'photo', url: '/gri.jpg', width: null, height: null }],
  variants: [{ id: 'tint-1', name: 'Mat', type: 'FINISH', value: 'mat', priceDelta: 0 }] as ProductDetail['variants'],
  description: '', materials: [], colours: [], styleTags: [], otherFromVendor: [], family: FAMILY, externalUrl: null,
  vendor: { id: 'vendor', contactPrefs: { inquiry: true, directions: true, website: true }, description: null, websiteUrl: null, slug: 'vendor', companyName: 'Lâl', locations: [], averageRating: 0, ratingCount: 0 },
  asset: null,
  ...over,
}) as ProductDetail;

const wrap = (children: ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{children}</SafeAreaProvider>;

beforeEach(async () => {
  await setLanguage('tr');
  jest.clearAllMocks();
  useProduct.mockReturnValue({ data: detail() });
  useLocalSearchParams.mockReturnValue({ slug: 'sofa-gri' });
});

describe('product screen with a family (CV2-05v-4)', () => {
  it('preserves the existing contact action when commerce is absent and requires a sellable variant when enabled', async () => {
    const screen = await render(wrap(<ProductScreen />));
    expect(screen.getByTestId('ask-vendor')).toBeTruthy();
    expect(screen.queryByText('Sepete ekle')).toBeNull();

    useProduct.mockReturnValue({ data: detail({ commerceAvailable: true, commerceVariantIds: ['tint-1'] }) });
    const queryClient = new QueryClient();
    await screen.rerender(wrap(<QueryClientProvider client={queryClient}><ProductScreen /></QueryClientProvider>));
    expect(screen.getByRole('button', { name: 'Sepete ekle' })).toBeDisabled();
    await fireEvent.press(screen.getByTestId('variant-tint-1'));
    expect(screen.getByRole('button', { name: 'Sepete ekle' })).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Sepete ekle' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/gate', params: { feature: 'cart', returnTo: '/product/sofa-gri' } });
  });

  it('shows the picker above the tint chips with the shown product selected and its own price', async () => {
    const screen = await render(wrap(<ProductScreen />));
    const picker = screen.getByTestId('family-picker');
    expect(within(picker).getByText('Renk · Malzeme · Boyut')).toBeTruthy();
    expect(screen.getByTestId('family-option-sofa-gri').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('product-price').props.children).toBe('58.900 ₺');
    // the tint chips ("Mat") stay a separate group below
    expect(screen.getByTestId('variant-tint-1')).toBeTruthy();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('family-picker')).toBeLessThan(tree.indexOf('variant-tint-1'));
  });

  it('replaces the screen with the chosen sibling slug (no history entry per option)', async () => {
    const screen = await render(wrap(<ProductScreen />));
    await fireEvent.press(screen.getByTestId('family-option-sofa-bej'));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'sofa-bej', swap: '1', name: 'Mercan kanepe' } });
    expect(router.push).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('family-option-sofa-gri')); // the shown option is a no-op
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it("shows the sibling's own price and picker state once it is loaded, and resets the tint choice", async () => {
    const screen = await render(wrap(<ProductScreen />));
    await fireEvent.press(screen.getByTestId('variant-tint-1'));
    expect(screen.getByTestId('variant-tint-1').props.accessibilityState).toMatchObject({ selected: true });
    const members = FAMILY_MEMBERS.map((m) => ({ ...m, selected: m.slug === 'sofa-deri' }));
    useProduct.mockReturnValue({ data: detail({ id: 'm-deri', slug: 'sofa-deri', price: 64900, images: [{ id: 'deri', url: '/deri.jpg', width: null, height: null }], family: { ...FAMILY, members } }) });
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-deri' });
    await screen.rerender(wrap(<ProductScreen />));
    expect(screen.getByTestId('product-price').props.children).toBe('64.900 ₺');
    expect(screen.getByTestId('family-option-sofa-deri').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('family-option-sofa-gri').props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByTestId('variant-tint-1').props.accessibilityState).toMatchObject({ selected: false });
  });

  it('resets the gallery position when the shown product changes', async () => {
    const two = [{ id: 'a', url: '/a.jpg', width: null, height: null }, { id: 'b', url: '/b.jpg', width: null, height: null }];
    useProduct.mockReturnValue({ data: detail({ images: two }) });
    const screen = await render(wrap(<ProductScreen />));
    await fireEvent(screen.getByTestId('product-gallery-frame'), 'layout', { nativeEvent: { layout: { width: 390 } } });
    await fireEvent(screen.getByTestId('product-gallery'), 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 390 } } });
    expect(screen.getByTestId('product-photo-dot-1').props.accessibilityState).toMatchObject({ selected: true });
    useProduct.mockReturnValue({ data: detail({ id: 'm-bej', slug: 'sofa-bej', images: two }) });
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-bej' });
    await screen.rerender(wrap(<ProductScreen />));
    expect(screen.getByTestId('product-photo-dot-0').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('product-photo-dot-1').props.accessibilityState).toMatchObject({ selected: false });
  });

  it('keeps the app bar title of the previous product while a swapped-in sibling loads, and passes busy to the picker', async () => {
    useProduct.mockReturnValue({ data: undefined, isPending: true });
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-bej', swap: '1', name: 'Mercan kanepe' });
    expect((await render(wrap(<ProductScreen />))).getByText('Mercan kanepe')).toBeTruthy();
    // without the swap marker a stray `name` param is ignored
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-bej', name: 'Spoofed' });
    expect((await render(wrap(<ProductScreen />))).queryByText('Spoofed')).toBeNull();
    useProduct.mockReturnValue({ data: detail(), isFetching: true });
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-gri' });
    expect((await render(wrap(<ProductScreen />))).getByTestId('family-picker-group').props.accessibilityState).toEqual({ busy: true });
  });

  it('shows no picker for a product without an effective family', async () => {
    useProduct.mockReturnValue({ data: detail({ family: null }) });
    const none = await render(wrap(<ProductScreen />));
    expect(none.queryByTestId('family-picker')).toBeNull();
    useProduct.mockReturnValue({ data: detail({ family: { ...FAMILY, members: [FAMILY_MEMBERS[0]!, member({ productId: 'm-mnt', slug: 'sofa-mnt', label: 'Duvar', axis: 'MOUNT' as never })] } }) });
    const lone = await render(wrap(<ProductScreen />));
    expect(lone.queryByTestId('family-picker')).toBeNull();
  });

  it('records the recently viewed card with the family summary (swatches and from-price)', async () => {
    await render(wrap(<ProductScreen />));
    const card = recordRecentlyViewed.mock.calls[0]![0] as { family: { memberCount: number; priceMin: number; priceMax: number; swatches: { slug: string }[] } };
    expect(card.family).toMatchObject({ memberCount: 5, priceMin: 58900, priceMax: 99900 });
    expect(card.family.swatches[0]!.slug).toBe('sofa-gri');
  });

  it('opens the shown sibling in the media viewer without any family wiring', async () => {
    useLocalSearchParams.mockReturnValue({ slug: 'sofa-bej' });
    useProduct.mockReturnValue({ data: detail({ id: 'm-bej', slug: 'sofa-bej' }) });
    await render(wrap(<MediaViewer />));
    expect(useProduct).toHaveBeenCalledWith('sofa-bej');
  });
});

describe('product screen pickerScope (CV2-04g S4)', () => {
  it('hides the picker for an EDITOR family and shows the editor note and the opened product', async () => {
    useProduct.mockReturnValue({ data: detail({ family: { ...FAMILY, pickerScope: 'EDITOR' } as ProductDetail['family'] }) });
    const screen = await render(wrap(<ProductScreen />));
    expect(screen.queryByTestId('family-picker')).toBeNull();
    expect(screen.getByTestId('family-size-in-editor')).toBeTruthy();
    expect(screen.getByText('Boyut, yerleştirdikten sonra editörde seçilir.')).toBeTruthy();
    expect(screen.getByTestId('product-price').props.children).toBe('58.900 ₺');
  });

  it('keeps the picker for ALL and for a family without pickerScope', async () => {
    useProduct.mockReturnValue({ data: detail({ family: { ...FAMILY, pickerScope: 'ALL' } as ProductDetail['family'] }) });
    expect((await render(wrap(<ProductScreen />))).queryByTestId('family-picker')).not.toBeNull();
    useProduct.mockReturnValue({ data: detail() });
    const older = await render(wrap(<ProductScreen />));
    expect(older.queryByTestId('family-picker')).not.toBeNull();
    expect(older.queryByTestId('family-size-in-editor')).toBeNull();
  });

  it.each(['kapi', 'pencere', 'perde'])(
    'CV2-16g1a: a %s family (EDITOR) hides the picker, shows the editor note and no ceiling note',
    async (slug) => {
      useProduct.mockReturnValue({
        data: detail({
          category: { id: 'cat', slug, name: slug, parent: null },
          categorySlug: slug,
          family: { ...FAMILY, pickerScope: 'EDITOR' } as ProductDetail['family'],
        }),
      });
      const screen = await render(wrap(<ProductScreen />));
      expect(screen.queryByTestId('family-picker')).toBeNull();
      expect(screen.getByText('Boyut, yerleştirdikten sonra editörde seçilir.')).toBeTruthy();
      expect(JSON.stringify(screen.toJSON())).not.toContain('asma tavan gerektirir');
    },
  );

  it('says "asma tavan gerektirir" for a deep recessed spot', async () => {
    useProduct.mockReturnValue({
      data: detail({
        category: { id: 'cat', slug: 'spot', name: 'Spot', parent: null },
        categorySlug: 'spot',
        currentValidatedAsset: { recessShape: 'CIRCLE' } as ProductDetail['currentValidatedAsset'],
        resolvedRecessDepth: 0.095,
        family: { ...FAMILY, pickerScope: 'EDITOR' } as ProductDetail['family'],
      }),
    });
    const screen = await render(wrap(<ProductScreen />));
    expect(JSON.stringify(screen.toJSON())).toContain('asma tavan gerektirir');
  });
});


it('the product screen carries the rating and the category line', async () => {
  useProduct.mockReturnValue({ data: detail({ averageScore: 4, reviewCount: 3 }) });
  const screen = await render(wrap(<ProductScreen />));
  expect(screen.getByRole('link', { name: '4,0 / 5, 3 değerlendirme' })).toBeTruthy();
  expect(screen.getByTestId('product-category')).toBeTruthy();
});
