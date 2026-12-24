import type { ProductDetail } from '@keyif/api-client';
import { fireEvent, render } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import MediaViewer from '../app/product/[slug]/media';
import ProductScreen from '../app/product/[slug]';
import { createWebViewTrust } from '../editor/bridge';
import i18n from '../i18n';
import {
  hasProduct3d,
  productViewerUrl,
  trustedViewerFrame,
  viewerMessage,
} from '../product/viewer';

jest.mock('expo-router', () => ({
  useLocalSearchParams: jest.fn(),
  router: { push: jest.fn(), dismissTo: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));
jest.mock('../api/client', () => ({ client: {} }));
jest.mock('../catalog/queries', () => ({ useProduct: jest.fn() }));
jest.mock('../catalog/favorites', () => ({
  useFavoriteIds: () => ({ data: [] }),
  useToggleFavorite: () => ({ mutate: jest.fn() }),
}));
jest.mock('../catalog/CreditLines', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { ProductCreditsSection: () => <View testID="credits-slot" /> };
});
jest.mock('../catalog/searchState', () => ({
  recordRecentlyViewed: jest.fn(),
  cardFromDetail: jest.fn(),
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Image: (props: ComponentProps<typeof View>) => <View {...props} /> };
});
jest.mock('react-native-gesture-handler', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return {
    Gesture: {
      Pinch: () => {
        const gesture = { onStart: () => gesture, onUpdate: () => gesture, onEnd: () => gesture };
        return gesture;
      },
    },
    GestureDetector: (props: ComponentProps<typeof View>) => <View {...props} />,
  };
});
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (value: number) => ({ value }),
    useAnimatedStyle: () => ({}),
  };
});
jest.mock('../product/ProductViewer', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { ProductViewer: () => <View testID="mock-product-viewer" /> };
});

const { useLocalSearchParams, router } = jest.requireMock('expo-router') as {
  useLocalSearchParams: jest.Mock;
  router: { push: jest.Mock };
};
const { useProduct } = jest.requireMock('../catalog/queries') as { useProduct: jest.Mock };
const product: ProductDetail = {
  kind: 'OBJECT',
  modular: null,
  setOffer: null,
  isBundle: false,
  bundleItemCount: 0,
  bundleMembers: [],
  categorySlug: 'sandalye',
  surface: null,
  opening: null,
  curtain: null,
  paramSpec: null,
  lightSpec: null,
  id: 'chair',
  slug: 'chair',
  name: 'Chair',
  price: 100,
  currency: 'TRY',
  priceIndicative: false,
  displayOnly: false,
  width: 0.46,
  height: 0.82,
  depth: 0.5,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  mountable: false,
  carriesItems: false,
  acceptsRecessed: false,
  resolvedRecessDepth: 0,
  recessEligible: false,
  recessPlacementReason: null,
  currentValidatedAsset: null,
  fixtureType: 'NONE',
  averageScore: 0,
  reviewCount: 0,
  category: { id: 'cat', slug: 'chairs', name: 'Chairs', parent: null },
  images: [{ id: 'photo', url: '/chair.jpg', width: null, height: null }],
  variants: [],
  description: '',
  materials: [],
  colours: [],
  styleTags: [],
  otherFromVendor: [],
  family: null,
  externalUrl: null,
  vendor: {
    id: 'vendor',
    contactPrefs: { inquiry: true, directions: true, website: true },
    description: null,
    websiteUrl: null,
    slug: 'vendor',
    companyName: 'Vendor',
    locations: [],
    averageRating: 0,
    ratingCount: 0,
  },
  asset: {
    id: 'asset',
    version: 1,
    thumbnailUrl: null,
    tier: 'TIER1_TEAM',
    triangleCount: 100,
    usdzUrl: null,
    glbUrl: '/chair.glb',
    mobileGlbUrl: '/chair-mobile.glb',
    heightMap: null,
    boundsWidth: null,
    boundsDepth: null,
    boundsHeight: null,
    recessDepth: null,
    recessShape: null,
  },
};
function wrap(children: React.ReactNode) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      {children}
    </SafeAreaProvider>
  );
}
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  useProduct.mockReturnValue({ data: product });
  useLocalSearchParams.mockReturnValue({ slug: 'chair' });
  router.push.mockClear();
});

it('builds encoded native and iframe URLs with the app locale', () => {
  expect(productViewerUrl('https://keyif.test/', 'chair / blue', false, 'en-US')).toBe(
    'https://keyif.test/embed/product/chair%20%2F%20blue?host=app&lng=en',
  );
  expect(productViewerUrl('https://keyif.test', 'chair', true, 'tr-TR')).toBe(
    'https://keyif.test/embed/product/chair?host=app-web&lng=tr',
  );
  expect(hasProduct3d({ asset: null })).toBe(false);
  expect(hasProduct3d({ asset: { ...product.asset!, glbUrl: null } })).toBe(true);
});

it('offers both segments for a model and removes the photo pager during orbit mode', async () => {
  const screen = await render(wrap(<MediaViewer />));
  expect(screen.getByRole('tab', { name: 'Photos' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: '3D' })).toBeTruthy();
  expect(screen.getByTestId('media-photos')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('media-mode-3d'));
  expect(screen.queryByTestId('media-photos')).toBeNull();
  expect(screen.getByTestId('mock-product-viewer')).toBeTruthy();
  expect(screen.getByTestId('close-media')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('media-mode-photos'));
  expect(screen.queryByTestId('mock-product-viewer')).toBeNull();
});

it('opens directly in 3D when requested and has no segment without a model', async () => {
  useLocalSearchParams.mockReturnValue({ slug: 'chair', mode: '3d' });
  const screen = await render(wrap(<MediaViewer />));
  expect(screen.getByTestId('mock-product-viewer')).toBeTruthy();
  useProduct.mockReturnValue({ data: { ...product, asset: null } });
  await screen.rerender(wrap(<MediaViewer />));
  expect(screen.queryByTestId('media-mode-3d')).toBeNull();
  expect(screen.queryByTestId('mock-product-viewer')).toBeNull();
  expect(screen.getByTestId('media-photos')).toBeTruthy();
});

it('shows a gallery badge only for a model and opens media?mode=3d', async () => {
  const screen = await render(wrap(<ProductScreen />));
  await fireEvent.press(screen.getByTestId('product-3d-badge'));
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/product/[slug]/media',
    params: { slug: 'chair', mode: '3d', variant: '' },
  });
  useProduct.mockReturnValue({ data: { ...product, asset: null } });
  await screen.rerender(wrap(<ProductScreen />));
  expect(screen.queryByTestId('product-3d-badge')).toBeNull();
});

it('hides the ask-the-vendor action when the vendor switched inquiries off (F15), keeps it otherwise', async () => {
  const screen = await render(wrap(<ProductScreen />));
  expect(screen.getByTestId('ask-vendor')).toBeTruthy();
  expect(screen.getByTestId('credits-slot')).toBeTruthy();
  useProduct.mockReturnValue({
    data: { ...product, vendor: { ...product.vendor, contactPrefs: { inquiry: false, directions: true, website: true } } },
  });
  await screen.rerender(wrap(<ProductScreen />));
  expect(screen.queryByTestId('ask-vendor')).toBeNull();
});

it('accepts only ready/error from the trusted viewer and rejects sibling iframe messages', () => {
  const trust = createWebViewTrust('https://keyif.test');
  expect(trust.navigation('https://keyif.test/embed/product/chair', true)).toBe('allow');
  expect(trust.navigation('https://other.test', true)).toBe('external');
  expect(trust.navigation('javascript:alert(1)', true)).toBe('block');
  expect(trust.navigation('https://other.test', false)).toBe('block');
  expect(trust.acceptMessage('https://keyif.test.evil/embed')).toBe(false);
  expect(trust.acceptMessage('https://keyif.test/embed/product/chair')).toBe(true);
  const frame = {};
  expect(trustedViewerFrame('https://keyif.test', frame, frame, 'https://keyif.test')).toBe(true);
  expect(trustedViewerFrame('https://other.test', frame, frame, 'https://keyif.test')).toBe(false);
  expect(trustedViewerFrame('https://keyif.test', {}, frame, 'https://keyif.test')).toBe(false);
  expect(trustedViewerFrame('https://keyif.test', null, null, 'https://keyif.test')).toBe(false);
  expect(viewerMessage('{"type":"ready"}')).toBe('ready');
  expect(viewerMessage({ type: 'error', message: 'load failed' })).toBe('error');
  expect(viewerMessage({ type: 'auth/refresh', requestId: 'ignored' })).toBeNull();
  expect(viewerMessage('invalid')).toBeNull();
});

it('S5: a display product shows the display-only label (not "Tahmini") and no ask-vendor or vendor-store action', async () => {
  useProduct.mockReturnValue({
    data: { ...product, displayOnly: true, priceIndicative: true, externalUrl: 'https://vendor.example/item' },
  });
  const screen = await render(wrap(<ProductScreen />));
  expect(screen.getByTestId('display-only')).toBeTruthy();
  expect(screen.getByText('Display product · not for sale')).toBeTruthy();
  expect(screen.queryByTestId('price-indicative')).toBeNull();
  expect(screen.queryByTestId('ask-vendor')).toBeNull();
  expect(screen.queryByTestId('visit-vendor-store')).toBeNull();
});

it('S5: an ordinary product keeps the ask-vendor and vendor-store actions and shows no display-only label', async () => {
  useProduct.mockReturnValue({ data: { ...product, externalUrl: 'https://vendor.example/item' } });
  const screen = await render(wrap(<ProductScreen />));
  expect(screen.queryByTestId('display-only')).toBeNull();
  expect(screen.getByTestId('ask-vendor')).toBeTruthy();
  expect(screen.getByTestId('visit-vendor-store')).toBeTruthy();
});
