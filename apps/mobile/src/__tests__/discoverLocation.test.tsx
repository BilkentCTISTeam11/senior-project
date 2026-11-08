import { fireEvent, render, waitFor } from '@testing-library/react-native';
import DiscoverScreen from '../app/(tabs)/index';
import { useLocationStore } from '../location/location.store';
import i18n from '../i18n';

const mockProducts = jest.fn();

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../auth/session', () => ({
  useSession: (selector: (state: { status: string }) => unknown) =>
    selector({ status: 'authenticated' }),
}));
jest.mock('../location/LocationPicker', () => ({
  LocationPicker: () => {
    const { Text: MockText } = jest.requireActual('react-native');
    return <MockText>location-picker</MockText>;
  },
}));
jest.mock('../catalog/ProductCard', () => ({ ProductCard: () => null }));
jest.mock('../catalog/catalog', () => ({
  flattenProductPages: () => [],
  useCategories: () => ({ data: [], isError: false, refetch: jest.fn() }),
  useProductsInfinite: (filters: unknown) => {
    mockProducts(filters);
    return {
      data: { pages: [{ items: [] }] },
      isPending: false,
      isError: false,
      isRefetching: false,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      hasNextPage: false,
      refetch: jest.fn(),
      fetchNextPage: jest.fn(),
    };
  },
}));

beforeAll(async () => i18n.changeLanguage('tr'));

beforeEach(() => {
  jest.clearAllMocks();
  useLocationStore.setState({
    city: 'Ankara',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
});

it('passes the selected city to Discover products and shows the city empty state', async () => {
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: 'Ankara' });
  expect(screen.getByTestId('discover-city-filter')).toHaveTextContent(/Ankara mağazaları/);
  expect(screen.getByText('Ankara için henüz mağaza yok')).toBeTruthy();
  expect(screen.getByText('Tümünü göster')).toBeTruthy();
});

it('clears the city filter and returns the query to all products', async () => {
  const screen = await render(<DiscoverScreen />);
  fireEvent.press(screen.getByTestId('discover-city-filter'));
  await waitFor(() => expect(useLocationStore.getState().city).toBeNull());
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined });
});
