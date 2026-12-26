import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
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
const mockCities: { data: string[]; isSuccess: boolean; isError: boolean } = { data: ['Ankara'], isSuccess: true, isError: false };
jest.mock('../location/location.api', () => ({ useAvailableCities: () => mockCities }));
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
  Object.assign(mockCities, { data: ['Ankara'], isSuccess: true, isError: false });
  useLocationStore.setState({
    city: 'Ankara',
    district: null,
    source: 'manual',
    autoAttempted: true,
  });
});

it('opens the store map from the header button; the category row has no map chip', async () => {
  const screen = await render(<DiscoverScreen />);
  const button = screen.getByRole('button', { name: 'Mağaza haritası' });
  expect(button.props.testID).toBe('discover-map');
  expect(screen.queryByText('Harita')).toBeNull();
  fireEvent.press(button);
  expect(router.push).toHaveBeenCalledWith('/map');
});

it('passes the selected city to Discover products and shows the city empty state, without a city chip', async () => {
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: 'Ankara' });
  expect(screen.queryByTestId('discover-city-filter')).toBeNull();
  expect(screen.queryByText(/Ankara mağazaları/)).toBeNull();
  expect(screen.getByText('Ankara için henüz mağaza yok')).toBeTruthy();
  expect(screen.getByText('Tümünü göster')).toBeTruthy();
});

it('"show all" in the empty-city state returns the query to all products', async () => {
  const screen = await render(<DiscoverScreen />);
  fireEvent.press(screen.getByText('Tümünü göster'));
  await waitFor(() => expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined }));
});

it('shows all products again when the location is cleared in the store (the picker)', async () => {
  await render(<DiscoverScreen />);
  await act(async () => useLocationStore.getState().clear());
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined });
});

it('shows the whole catalogue with a note when the chosen city has no store (LOC-05)', async () => {
  useLocationStore.setState({ city: 'İzmir', source: 'auto' });
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: undefined });
  expect(screen.getByTestId('discover-no-stores-in-city')).toHaveTextContent(/İzmir için henüz mağaza yok; tüm ürünler gösteriliyor/);
});

it('filters by the chosen city while the city list is still loading', async () => {
  Object.assign(mockCities, { data: [], isSuccess: false, isError: false });
  const screen = await render(<DiscoverScreen />);
  expect(mockProducts).toHaveBeenLastCalledWith({ category: undefined, city: 'Ankara' });
  expect(screen.queryByTestId('discover-no-stores-in-city')).toBeNull();
});
