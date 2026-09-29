import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ComponentType } from 'react';
import FavoritesScreen from '../app/favorites';
import { dimensions, productShareUrl, rating, variantPrice } from '../catalog/detail';
import { useSession } from '../auth/session';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('../catalog/queries', () => ({ useFavorites: jest.fn() }));
jest.mock('../catalog/favorites', () => ({ useFavoriteIds: jest.fn() }));
jest.mock('../catalog/ProductCard', () => ({ ProductCard: ({ product }: { product: { name: string } }) => {
  const { Text } = jest.requireActual('react-native') as { Text: ComponentType<{ children: string }> };
  return <Text>{product.name}</Text>;
} }));

const { useFavorites } = jest.requireMock('../catalog/queries') as { useFavorites: jest.Mock };
const { useFavoriteIds } = jest.requireMock('../catalog/favorites') as { useFavoriteIds: jest.Mock };
const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><FavoritesScreen /></SafeAreaProvider>);

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  useSession.setState({ status: 'authenticated' });
  useFavorites.mockReturnValue({ data: [], isPending: false, isError: false });
  useFavoriteIds.mockReturnValue({ data: [] });
});

it('formats dimensions, ratings, variant prices and share links', () => {
  expect(dimensions({ width: 0.46, depth: 0.5, height: 0.82 }, 'en')).toBe('46 × 50 × 82 cm');
  expect(rating(4.6, 38, 'en')).toBe('★ 4.6 (38)');
  expect(rating(4.6, 2, 'en')).toBe('(2)');
  expect(rating(0, 0, 'en')).toBe('');
  expect(variantPrice(9800, 700)).toBe(10500);
  expect(variantPrice(9800)).toBe(9800);
  expect(productShareUrl('a b')).toMatch(/\/p\/a%20b$/);
});

it('explains an empty favorites list', async () => {
  const screen = await renderScreen();
  expect(screen.getByText(i18n.t('favorites.empty'))).toBeTruthy();
  expect(screen.getByText(i18n.t('mobile.favoritesHint'))).toBeTruthy();
});

it('shows saved cards and removes one after the optimistic id update', async () => {
  useFavorites.mockReturnValue({ data: [{ id: 'one', name: 'Chair' }, { id: 'two', name: 'Table' }], isPending: false, isError: false });
  useFavoriteIds.mockReturnValue({ data: ['one', 'two'] });
  const screen = await renderScreen();
  expect(screen.getByText('Chair')).toBeTruthy();
  expect(screen.getByText('Table')).toBeTruthy();
  useFavoriteIds.mockReturnValue({ data: ['two'] });
  await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><FavoritesScreen /></SafeAreaProvider>);
  expect(screen.queryByText('Chair')).toBeNull();
  expect(screen.getByText('Table')).toBeTruthy();
});
