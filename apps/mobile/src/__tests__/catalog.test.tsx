import type { ProductCard as Product } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { ProductCard } from '../catalog/ProductCard';
import { flattenProductPages, formatPrice, nextProductPage } from '../catalog/catalog';
import { favoriteIdsKey, useToggleFavorite } from '../catalog/favorites';
import { requireAuth } from '../auth/requireAuth';
import { useSession } from '../auth/session';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn() }, usePathname: () => '/' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() } }));

const product = {
  id: 'product-1', slug: 'chair', name: 'Chair', price: 12400, currency: 'TRY',
  images: [{ url: 'https://example.test/one.jpg', width: 1200, height: 900 }, { url: 'https://example.test/two.jpg', width: 1200, height: 900 }],
  thumbnailUrl: null, has3d: true, vendor: { id: 'vendor-1', slug: 'vendor', companyName: 'Vendor' },
} as Product;

beforeAll(async () => { await i18n.changeLanguage('en'); });

beforeEach(() => {
  jest.clearAllMocks();
  useSession.setState({ status: 'guest', principal: null, accessToken: null, accessExpiresAt: null });
});

it('formats TRY prices in Turkish and English', () => {
  expect(formatPrice(12400, 'TRY', 'tr')).toBe('12.400 ₺');
  expect(formatPrice(12400, 'TRY', 'en')).toBe('₺12,400');
});

it('continues infinite pages only while the total is not reached', () => {
  expect(nextProductPage({ page: 1, pageSize: 24, total: 35 } as never)).toBe(2);
  expect(nextProductPage({ page: 2, pageSize: 24, total: 35 } as never)).toBeUndefined();
});

it('lists each product once when offset pages overlap (unique FlatList keys)', () => {
  const item = (id: string) => ({ id }) as never;
  const items = flattenProductPages([{ items: [item('a'), item('b')] }, { items: [item('b'), item('c')] }]);
  expect(items.map((entry: { id: string }) => entry.id)).toEqual(['a', 'b', 'c']);
  expect(flattenProductPages(undefined)).toEqual([]);
});

it('keeps a safe return path when opening the auth gate', () => {
  expect(requireAuth('favorites', '/product/chair')).toBe(false);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/gate', params: { feature: 'favorites', returnTo: '/product/chair' } });
  requireAuth('favorites', '//evil.example');
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/auth/gate', params: { feature: 'favorites', returnTo: '/' } });
});

it('changes photo index on swipe without navigating, then opens on tap', async () => {
  const now = jest.spyOn(Date, 'now');
  now.mockReturnValue(1000);
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const screen = await render(<QueryClientProvider client={queryClient}><ProductCard product={product} /></QueryClientProvider>);
  await fireEvent(screen.getByTestId('product-image-frame-chair'), 'layout', { nativeEvent: { layout: { width: 170 } } });
  const photos = screen.getByTestId('product-photos-chair');
  await fireEvent(photos, 'scrollBeginDrag');
  await fireEvent(photos, 'scrollEndDrag', { nativeEvent: { contentOffset: { x: 170 } } });
  expect(screen.getByTestId('photo-dot-chair-1').props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getAllByLabelText('Chair, Vendor, ₺12,400')[0]!);
  expect(router.push).not.toHaveBeenCalled();
  now.mockReturnValue(1400);
  await fireEvent.press(screen.getAllByLabelText('Chair, Vendor, ₺12,400')[0]!);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'chair' } });
  now.mockRestore();
});

it('optimistically toggles a favorite and rolls back on failure', async () => {
  const { client } = jest.requireMock('../api/client') as { client: { POST: jest.Mock } };
  let rejectRequest: (reason: Error) => void = () => {};
  client.POST.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectRequest = reject; }));
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: Infinity }, queries: { retry: false, gcTime: Infinity } } });
  queryClient.setQueryData(favoriteIdsKey, ['other']);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { result } = await renderHook(() => useToggleFavorite(), { wrapper });
  result.current.mutate({ productId: 'product-1', favorited: false });
  await waitFor(() => expect(queryClient.getQueryData(favoriteIdsKey)).toEqual(['other', 'product-1']));
  rejectRequest(new Error('offline'));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(queryClient.getQueryData(favoriteIdsKey)).toEqual(['other']);
});
